"""AEVORA Council: a parent-planned router over small local models.

``aevora-council`` combines the shipped general ``aevora-mini`` model with
nineteen tiny topic specialists for twenty local baby nodes. A configured LLM
acts as the parent planner and dispatches one or more child calls for each
request; when that parent is unavailable, a deterministic exact-question and
keyword router selects a child locally.

Supermemory is optional. When enabled, relevant memories can influence the
router, and completed exchanges can be ingested back into Supermemory. That is
retrieval and memory, not gradient descent: the model weights do not change.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from collections.abc import AsyncIterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message, Role
from openjarvis.engine._base import EngineConnectionError, InferenceEngine
from openjarvis.engine.aevora_mini import AevoraMiniEngine

logger = logging.getLogger(__name__)

COUNCIL_MODEL_ID = "aevora-council"
COUNCIL_ALIASES = {
    "aevora-council",
    "council",
    "aevora-specialists",
    "aevora-mini-council",
}
DEFAULT_COUNCIL_DIR = Path(__file__).with_name("aevora_council")
DEFAULT_GENERAL_WEIGHTS = Path(__file__).with_name("aevora_mini_weights.npz")
GENERAL_NAME = "general"
PARENT_ENV = "AEVORA_COUNCIL_PARENT"
PARENT_ENGINE_ENV = "AEVORA_COUNCIL_PARENT_ENGINE"
PARENT_MODEL_ENV = "AEVORA_COUNCIL_PARENT_MODEL"
PARENT_MAX_CALLS_ENV = "AEVORA_COUNCIL_MAX_CALLS"
PARENT_COOLDOWN_SECONDS = 60.0
DEFAULT_MAX_CHILD_CALLS = 3
MAX_CHILD_CALLS_LIMIT = 5
_EXCLUDED_PARENT_ENGINES = {COUNCIL_MODEL_ID, "aevora-mini"}
_TRUE_FLAGS = {"1", "true", "yes", "on", "local"}
_FALSE_FLAGS = {"0", "false", "no", "off"}
_PARENT_FALSE_FLAGS = _FALSE_FLAGS | {"disable", "disabled", "none", "local"}


@dataclass(slots=True)
class _Specialist:
    name: str
    engine: AevoraMiniEngine
    title: str = ""
    description: str = ""
    keywords: list[tuple[re.Pattern[str], float]] = field(default_factory=list)
    keyword_terms: list[str] = field(default_factory=list)
    questions: frozenset[str] = frozenset()


@dataclass(slots=True)
class _ChildAnswer:
    name: str
    request: str
    content: str = ""
    error: str = ""


def _normalize_question(text: str) -> str:
    return re.sub(r"[^a-z0-9_./+-]+", " ", (text or "").lower()).strip()


def _qa_questions(raw: Any) -> frozenset[str]:
    if not isinstance(raw, list):
        return frozenset()
    return frozenset(
        normalized
        for normalized in (_normalize_question(str(item)) for item in raw)
        if normalized
    )


def _keyword_terms(raw: Any) -> list[str]:
    terms: list[str] = []
    if not isinstance(raw, list):
        return terms
    for item in raw:
        if isinstance(item, (list, tuple)) and item:
            term = str(item[0]).strip().lower()
        elif isinstance(item, str):
            term = item.strip().lower()
        else:
            continue
        if term:
            terms.append(term)
    return terms


def _compile_keywords(raw: Any) -> list[tuple[re.Pattern[str], float]]:
    compiled: list[tuple[re.Pattern[str], float]] = []
    if not isinstance(raw, list):
        return compiled
    for item in raw:
        if isinstance(item, (list, tuple)) and len(item) == 2:
            term, weight = str(item[0]).strip().lower(), float(item[1])
        elif isinstance(item, str):
            term, weight = item.strip().lower(), 1.0
        else:
            continue
        if not term:
            continue
        try:
            pattern = re.compile(r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])")
        except re.error:
            continue
        compiled.append((pattern, weight))
    return compiled


def _role_of(message: Message) -> str:
    return str(getattr(message.role, "value", message.role))


def _latest_user_text(messages: Sequence[Message]) -> str:
    for message in reversed(messages):
        if _role_of(message) == "user":
            return (getattr(message, "text", "") or "").strip()
    for message in reversed(messages):
        if _role_of(message) != "system":
            text = (getattr(message, "text", "") or "").strip()
            if text:
                return text
    return ""


def _truncate(text: str, limit: int) -> str:
    cleaned = str(text or "").strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: max(0, limit - 3)].rstrip() + "..."


def _decode_json(content: str) -> Any:
    text = (content or "").strip()
    if not text:
        return None
    candidates: list[str] = []
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL | re.IGNORECASE)
    if fenced:
        candidates.append(fenced.group(1).strip())
    candidates.append(text)
    decoder = json.JSONDecoder()
    for candidate in candidates:
        try:
            return decoder.raw_decode(candidate)[0]
        except (ValueError, TypeError):
            pass
        index = candidate.find("{")
        while index != -1:
            try:
                return decoder.raw_decode(candidate[index:])[0]
            except (ValueError, TypeError):
                index = candidate.find("{", index + 1)
    return None


def _chunk_text(text: str, size: int = 64) -> list[str]:
    if not text:
        return []
    return [text[index : index + size] for index in range(0, len(text), size)]


def _env_value(name: str) -> str:
    return os.environ.get(name, "").strip()


@EngineRegistry.register("aevora-council")
class AevoraCouncilEngine(InferenceEngine):
    """Route questions across small specialist AEVORA Mini checkpoints."""

    engine_id = "aevora-council"
    is_cloud = False

    def __init__(
        self,
        weights_dir: str | Path | None = None,
        general_weights: str | Path | None = None,
        memory_store: Any | None = None,
        parent_engine: Any | None = None,
        parent_model: str | None = None,
    ) -> None:
        configured_dir = (
            str(weights_dir)
            if weights_dir is not None
            else os.environ.get("AEVORA_COUNCIL_WEIGHTS", "").strip()
        )
        self._weights_dir = (
            Path(configured_dir).expanduser() if configured_dir else DEFAULT_COUNCIL_DIR
        )
        configured_general = (
            str(general_weights)
            if general_weights is not None
            else os.environ.get("AEVORA_MINI_WEIGHTS", "").strip()
        )
        self._general_weights = (
            Path(configured_general).expanduser()
            if configured_general
            else DEFAULT_GENERAL_WEIGHTS
        )
        self._memory_store = memory_store
        self._memory_loaded = memory_store is not None
        self._specs: dict[str, _Specialist] | None = None
        self._injected_parent = parent_engine
        self._parent_model_override = (parent_model or "").strip()
        self._parent_ready = False
        self._parent: InferenceEngine | None = None
        self._parent_key = ""
        self._parent_model = ""
        self._parent_cooldown_until = 0.0

    # -- loading ------------------------------------------------------------

    def _ensure_specs(self) -> dict[str, _Specialist]:
        if self._specs is not None:
            return self._specs
        if not self._weights_dir.is_dir():
            raise EngineConnectionError(
                f"AEVORA Council weights directory not found: {self._weights_dir}"
            )
        files = sorted(self._weights_dir.glob("*.npz"))
        if not files:
            raise EngineConnectionError(
                f"No AEVORA Council specialist weights found in {self._weights_dir}"
            )

        general_engine = AevoraMiniEngine(self._general_weights)
        try:
            general_mini = general_engine._ensure_model()
        except EngineConnectionError as exc:
            raise EngineConnectionError(
                f"AEVORA Council general weights unavailable: {exc}"
            ) from exc
        specs: dict[str, _Specialist] = {
            GENERAL_NAME: _Specialist(
                name=GENERAL_NAME,
                engine=general_engine,
                title="General AEVORA Mini model",
                description="General AEVORA questions, identity, and greetings.",
                questions=_qa_questions(general_mini.meta.get("qa_questions")),
            )
        }

        for path in files:
            engine = AevoraMiniEngine(path)
            try:
                mini = engine._ensure_model()
            except EngineConnectionError as exc:
                raise EngineConnectionError(
                    f"AEVORA Council specialist failed to load ({path.name}): {exc}"
                ) from exc
            meta = mini.meta
            name = str(meta.get("specialist") or path.stem).strip().lower()
            if not name or name == GENERAL_NAME:
                continue
            raw_keywords = meta.get("keywords")
            specs[name] = _Specialist(
                name=name,
                engine=engine,
                title=str(meta.get("title") or meta.get("name") or name),
                description=str(meta.get("description") or meta.get("title") or ""),
                keywords=_compile_keywords(raw_keywords),
                keyword_terms=_keyword_terms(raw_keywords),
                questions=_qa_questions(meta.get("qa_questions")),
            )
        self._specs = specs
        return specs

    def health(self) -> bool:
        try:
            specs = self._ensure_specs()
        except EngineConnectionError:
            return False
        return len(specs) > 1

    def list_models(self) -> List[str]:
        models = [COUNCIL_MODEL_ID]
        try:
            specs = self._ensure_specs()
        except EngineConnectionError:
            return models
        models.extend(f"{COUNCIL_MODEL_ID}/{name}" for name in specs)
        return models

    def can_serve(self, model: str) -> bool:
        name = (model or "").strip().lower()
        if not name or name in COUNCIL_ALIASES:
            return True
        prefix = f"{COUNCIL_MODEL_ID}/"
        if not name.startswith(prefix):
            return False
        suffix = name[len(prefix) :].strip()
        if not suffix:
            return False
        if self._specs is not None:
            return suffix in self._specs
        if suffix == GENERAL_NAME:
            return True
        return (self._weights_dir / f"{suffix}.npz").is_file()

    # -- local routing ------------------------------------------------------

    def _select_specialist(
        self, text: str, memory_texts: Sequence[str] = ()
    ) -> tuple[str, float]:
        specs = self._ensure_specs()
        normalized = _normalize_question(text)
        if normalized:
            for name, spec in specs.items():
                if normalized in spec.questions:
                    return name, 100.0
        haystack = (text or "").lower()
        if memory_texts:
            haystack += " " + " ".join(memory_texts).lower()
        best_name = GENERAL_NAME
        best_score = 0.0
        for name, spec in specs.items():
            if name == GENERAL_NAME or not spec.keywords:
                continue
            score = sum(
                weight for pattern, weight in spec.keywords if pattern.search(haystack)
            )
            if score > best_score:
                best_name = name
                best_score = score
        return best_name, best_score

    def _requested_specialist(self, model: str) -> str | None:
        name = (model or "").strip().lower()
        prefix = f"{COUNCIL_MODEL_ID}/"
        if not name.startswith(prefix):
            return None
        specs = self._ensure_specs()
        suffix = name[len(prefix) :].strip()
        if suffix not in specs:
            raise EngineConnectionError(
                f"Unknown AEVORA Council specialist: {suffix or '(empty)'}"
            )
        return suffix

    # -- optional Supermemory integration -----------------------------------

    def _memory_enabled(self) -> bool:
        flag = os.environ.get("AEVORA_COUNCIL_MEMORY", "").strip().lower()
        if flag in _FALSE_FLAGS:
            return False
        if self._memory_store is not None:
            return True
        if flag in _TRUE_FLAGS:
            return True
        return bool(
            os.environ.get("SUPERMEMORY_API_KEY", "").strip()
            or os.environ.get("SUPERMEMORY_KEY", "").strip()
        )

    def _get_memory_store(self) -> Any | None:
        if self._memory_loaded:
            return self._memory_store
        self._memory_loaded = True
        try:
            from openjarvis.memory.supermemory import SupermemoryFactStore

            self._memory_store = SupermemoryFactStore()
        except Exception as exc:  # noqa: BLE001 - memory is optional
            logger.debug("AEVORA Council memory unavailable: %s", exc)
            self._memory_store = None
        return self._memory_store

    def _recall_memory(self, query: str, limit: int = 3) -> list[str]:
        if not query or not self._memory_enabled():
            return []
        store = self._get_memory_store()
        recall = getattr(store, "recall", None)
        if not callable(recall):
            return []
        try:
            facts = recall(query, limit=limit) or []
        except Exception as exc:  # noqa: BLE001 - memory is best-effort
            logger.debug("AEVORA Council memory recall failed: %s", exc)
            return []
        texts: list[str] = []
        for fact in facts:
            if isinstance(fact, str):
                text = fact
            else:
                text = getattr(fact, "text", "")
            cleaned = " ".join(str(text).split())
            if cleaned:
                texts.append(cleaned[:400])
        return texts[:limit]

    def _remember_exchange(self, user_text: str, assistant_text: str) -> None:
        if not user_text or not assistant_text or not self._memory_enabled():
            return
        store = self._get_memory_store()
        ingest = getattr(store, "ingest_exchange", None)
        if not callable(ingest):
            return
        try:
            ingest(user_text, assistant_text)
        except Exception as exc:  # noqa: BLE001 - memory is best-effort
            logger.debug("AEVORA Council memory ingest failed: %s", exc)

    # -- parent planner -----------------------------------------------------

    def _parent_enabled(self) -> bool:
        flag = _env_value(PARENT_ENV).lower()
        if flag in _PARENT_FALSE_FLAGS:
            return False
        return True

    def _max_child_calls(self) -> int:
        raw = _env_value(PARENT_MAX_CALLS_ENV)
        if not raw:
            return DEFAULT_MAX_CHILD_CALLS
        try:
            parsed = int(raw)
        except ValueError:
            return DEFAULT_MAX_CHILD_CALLS
        return max(1, min(parsed, MAX_CHILD_CALLS_LIMIT))

    def _parent_model_candidates(
        self, engine: Any, config_model: str = ""
    ) -> list[str]:
        candidates = [
            self._parent_model_override,
            _env_value(PARENT_MODEL_ENV),
            config_model,
            str(getattr(engine, "default_model", "") or ""),
            str(getattr(engine, "_default_model", "") or ""),
            str(getattr(engine, "_model", "") or ""),
        ]
        try:
            listed = engine.list_models()
        except Exception as exc:  # noqa: BLE001 - discovery is best-effort
            logger.debug("AEVORA Council parent list_models failed: %s", exc)
            listed = []
        candidates.extend(str(item) for item in listed or [])
        seen: set[str] = set()
        ordered: list[str] = []
        for item in candidates:
            candidate = item.strip()
            if candidate and candidate not in seen:
                seen.add(candidate)
                ordered.append(candidate)
        return ordered

    def _pick_parent_model(self, engine: Any, config_model: str = "") -> str:
        candidates = self._parent_model_candidates(engine, config_model)
        for candidate in candidates:
            try:
                if engine.can_serve(candidate):
                    return candidate
            except Exception as exc:  # noqa: BLE001 - discovery is best-effort
                logger.debug("AEVORA Council parent can_serve failed: %s", exc)
        return candidates[0] if candidates else ""

    def _resolve_parent(self) -> tuple[InferenceEngine, str] | None:
        if not self._parent_enabled():
            return None
        if self._parent_ready:
            if self._parent is None:
                return None
            return self._parent, self._parent_model
        self._parent_ready = True

        if self._injected_parent is not None:
            self._parent = self._injected_parent
            self._parent_key = "injected"
            self._parent_model = (
                self._pick_parent_model(self._injected_parent) or "parent"
            )
            return self._parent, self._parent_model

        try:
            from openjarvis.core.config import load_config
            from openjarvis.engine._discovery import discover_engines, get_engine

            config = load_config()
        except Exception as exc:  # noqa: BLE001 - parent is optional
            logger.debug("AEVORA Council parent config unavailable: %s", exc)
            return None

        requested_engine = _env_value(PARENT_ENGINE_ENV)
        requested_model = (
            self._parent_model_override or _env_value(PARENT_MODEL_ENV)
        )
        selected: tuple[str, InferenceEngine] | None = None
        try:
            if requested_engine:
                if requested_engine in _EXCLUDED_PARENT_ENGINES:
                    return None
                selected = get_engine(
                    config,
                    engine_key=requested_engine,
                    model=requested_model or None,
                )
            else:
                default_key = str(config.engine.default or "").strip()
                if requested_model:
                    selected = get_engine(config, model=requested_model)
                elif default_key and default_key not in _EXCLUDED_PARENT_ENGINES:
                    selected = get_engine(config)
                if selected and selected[0] in _EXCLUDED_PARENT_ENGINES:
                    selected = None
                if selected is None:
                    for key, engine in discover_engines(config):
                        if key in _EXCLUDED_PARENT_ENGINES:
                            continue
                        if requested_model:
                            try:
                                if not engine.can_serve(requested_model):
                                    continue
                            except Exception:  # noqa: BLE001
                                continue
                        selected = (key, engine)
                        break
        except Exception as exc:  # noqa: BLE001 - parent is optional
            logger.debug("AEVORA Council parent resolution failed: %s", exc)
            selected = None

        if selected is None:
            return None
        key, engine = selected
        if key in _EXCLUDED_PARENT_ENGINES:
            return None
        config_model = str(getattr(config.intelligence, "default_model", "") or "")
        model = self._pick_parent_model(engine, config_model)
        if not model:
            return None
        self._parent = engine
        self._parent_key = key
        self._parent_model = model
        return self._parent, self._parent_model

    def _invoke_parent(
        self,
        messages: Sequence[Message],
        *,
        temperature: float,
        max_tokens: int,
    ) -> str | None:
        pair = self._resolve_parent()
        if pair is None:
            return None
        if time.monotonic() < self._parent_cooldown_until:
            return None
        engine, model = pair
        try:
            result = engine.generate(
                messages,
                model=model,
                temperature=temperature,
                max_tokens=max_tokens,
            )
        except Exception as exc:  # noqa: BLE001 - parent degrades to local
            self._parent_cooldown_until = (
                time.monotonic() + PARENT_COOLDOWN_SECONDS
            )
            logger.debug("AEVORA Council parent call failed: %s", exc)
            return None
        content = result.get("content") if isinstance(result, dict) else ""
        cleaned = str(content or "").strip()
        return cleaned or None

    def _catalog_prompt(self) -> str:
        specs = self._ensure_specs()
        lines = [
            "You are the AEVORA Council parent planner.",
            "Choose the smallest set of child nodes that can answer the latest "
            "user request.",
            f"Available child nodes ({len(specs)}):",
        ]
        for name, spec in specs.items():
            label = f"- {name}"
            title = spec.title.strip()
            if title and title.lower() != name:
                label += f": {title}"
            lines.append(label)
            if spec.description:
                lines.append(f"  {_truncate(spec.description, 140)}")
            if spec.keyword_terms:
                terms = ", ".join(spec.keyword_terms[:8])
                lines.append(f"  keywords: {terms}")
            if spec.questions:
                examples = sorted(spec.questions)[:4]
                lines.append(f"  examples: {' | '.join(examples)}")
        max_calls = self._max_child_calls()
        lines.extend(
            [
                "Return strict JSON only, with no markdown or explanation:",
                '{"calls":[{"node":"<node>","request":"<specific child task>"}]}',
                f"Use one call when possible and never more than {max_calls} calls.",
                "Use 'general' for greetings, identity, or general AEVORA questions.",
                "Each child request must be a direct question for a tiny model.",
                "Do not answer the user and do not invent node names.",
            ]
        )
        return "\n".join(lines)

    def _planner_messages(
        self,
        messages: Sequence[Message],
        user_text: str,
        memory_texts: Sequence[str],
    ) -> list[Message]:
        lines: list[str] = []
        if memory_texts:
            lines.append("Relevant memory:")
            lines.extend(f"- {_truncate(item, 400)}" for item in memory_texts)
        recent: list[str] = []
        for message in messages:
            role = _role_of(message)
            if role not in {"user", "assistant"}:
                continue
            text = _truncate(getattr(message, "text", ""), 1400)
            if text:
                recent.append(f"{role.upper()}: {text}")
        recent = recent[-8:]
        if recent:
            lines.append("Recent conversation:")
            lines.extend(recent)
        lines.append(f"Latest user request:\n{_truncate(user_text, 2000)}")
        return [
            Message(role=Role.SYSTEM, content=self._catalog_prompt()),
            Message(role=Role.USER, content="\n".join(lines)),
        ]

    def _parse_parent_plan(
        self, content: str, *, default_request: str
    ) -> list[tuple[str, str]] | None:
        specs = self._ensure_specs()
        data = _decode_json(content)
        if data is None:
            return None
        if isinstance(data, dict):
            if "calls" in data:
                raw_calls = data["calls"]
            elif "nodes" in data:
                raw_calls = data["nodes"]
            elif "plan" in data:
                raw_calls = data["plan"]
            elif any(key in data for key in ("node", "specialist", "name")):
                raw_calls = [data]
            else:
                raw_calls = []
        else:
            raw_calls = data
        if isinstance(raw_calls, dict):
            raw_calls = [raw_calls]
        if not isinstance(raw_calls, list):
            return None
        calls: list[tuple[str, str]] = []
        seen: set[str] = set()
        for item in raw_calls:
            if isinstance(item, str):
                raw_node, raw_request = item, default_request
            elif isinstance(item, dict):
                raw_node = (
                    item.get("node")
                    or item.get("specialist")
                    or item.get("name")
                    or ""
                )
                raw_request = (
                    item.get("request")
                    or item.get("task")
                    or item.get("query")
                    or item.get("question")
                    or default_request
                )
            else:
                continue
            name = _normalize_question(str(raw_node))
            if name.startswith(f"{COUNCIL_MODEL_ID}/"):
                name = name.split("/", 1)[1]
            if name not in specs or name in seen:
                continue
            request = _truncate(str(raw_request or ""), 600) or default_request
            calls.append((name, request))
            seen.add(name)
            if len(calls) >= self._max_child_calls():
                break
        return calls or None

    def _plan_with_parent(
        self,
        messages: Sequence[Message],
        user_text: str,
        memory_texts: Sequence[str],
    ) -> list[tuple[str, str]] | None:
        if not user_text or not self._parent_enabled():
            return None
        if self._resolve_parent() is None:
            return None
        planner_messages = self._planner_messages(
            messages, user_text, memory_texts
        )
        content = self._invoke_parent(
            planner_messages, temperature=0.0, max_tokens=450
        )
        if content is None:
            return None
        plan = self._parse_parent_plan(content, default_request=user_text)
        if plan is None:
            self._parent_cooldown_until = (
                time.monotonic() + PARENT_COOLDOWN_SECONDS
            )
            logger.debug("AEVORA Council parent returned an invalid plan")
            return None
        return plan

    # -- child execution ----------------------------------------------------

    def _child_messages(
        self, messages: Sequence[Message], request: str
    ) -> list[Message]:
        request = (request or "").strip()
        items = list(messages)
        if not request:
            return items
        for index in range(len(items) - 1, -1, -1):
            if _role_of(items[index]) != "user":
                continue
            if (items[index].text or "").strip() == request:
                return items
            replacement = list(items)
            replacement[index] = Message(role=Role.USER, content=request)
            return replacement
        return [*items, Message(role=Role.USER, content=request)]

    def _run_child(
        self,
        spec: _Specialist,
        messages: Sequence[Message],
        request: str,
        *,
        temperature: float,
        max_tokens: int,
        kwargs: Dict[str, Any],
    ) -> _ChildAnswer:
        try:
            result = spec.engine.generate(
                self._child_messages(messages, request),
                model=COUNCIL_MODEL_ID,
                temperature=temperature,
                max_tokens=max_tokens,
                **kwargs,
            )
            content = str(result.get("content") or "")
            return _ChildAnswer(
                name=spec.name, request=request, content=content
            )
        except Exception as exc:  # noqa: BLE001 - one child may fail
            logger.debug(
                "AEVORA Council child %s failed: %s", spec.name, exc
            )
            return _ChildAnswer(
                name=spec.name, request=request, error=type(exc).__name__
            )

    def _call_record(self, answer: _ChildAnswer) -> dict[str, Any]:
        record: dict[str, Any] = {
            "node": answer.name,
            "request": _truncate(answer.request, 300),
            "status": (
                "ok"
                if answer.content.strip()
                else ("error" if answer.error else "empty")
            ),
        }
        if answer.content.strip():
            record["chars"] = len(answer.content)
        if answer.error:
            record["error"] = answer.error
        return record

    def _synthesis_messages(
        self,
        user_text: str,
        answers: Sequence[_ChildAnswer],
        memory_texts: Sequence[str],
    ) -> list[Message]:
        lines = [f"User request:\n{_truncate(user_text, 2000)}"]
        if memory_texts:
            lines.append("Relevant memory:")
            lines.extend(f"- {_truncate(item, 400)}" for item in memory_texts)
        lines.append("Child answers:")
        for answer in answers:
            lines.append(
                f"[{answer.name}] {_truncate(answer.content, 2000)}"
            )
        system = (
            "You are the AEVORA Council parent node. Synthesize the child "
            "answers into one concise answer to the user. Keep facts and "
            "caveats from the child answers and do not mention internal routing."
        )
        return [
            Message(role=Role.SYSTEM, content=system),
            Message(role=Role.USER, content="\n".join(lines)),
        ]

    def _combine_child_answers(
        self, answers: Sequence[_ChildAnswer]
    ) -> str:
        parts = [
            f"[{answer.name}] {answer.content.strip()}"
            for answer in answers
            if answer.content.strip()
        ]
        return "\n\n".join(parts)

    def _synthesize(
        self,
        user_text: str,
        answers: Sequence[_ChildAnswer],
        memory_texts: Sequence[str],
        *,
        max_tokens: int,
    ) -> str:
        if len(answers) == 1:
            return answers[0].content.strip()
        content = self._invoke_parent(
            self._synthesis_messages(user_text, answers, memory_texts),
            temperature=0.2,
            max_tokens=max(64, min(max_tokens, 1024)),
        )
        if content:
            return content
        return self._combine_child_answers(answers)

    def _route_result(
        self,
        specs: dict[str, _Specialist],
        messages: Sequence[Message],
        user_text: str,
        *,
        name: str,
        child_request: str | None,
        score: float,
        requested_model: str,
        routed_by: str,
        memory_texts: Sequence[str],
        temperature: float,
        max_tokens: int,
        kwargs: Dict[str, Any],
        child_messages: Sequence[Message] | None = None,
    ) -> Dict[str, Any]:
        spec = specs[name]
        request = user_text if child_request is None else child_request
        result = spec.engine.generate(
            child_messages
            if child_messages is not None
            else self._child_messages(messages, request),
            model=COUNCIL_MODEL_ID,
            temperature=temperature,
            max_tokens=max_tokens,
            **kwargs,
        )
        answer = _ChildAnswer(
            name=name,
            request=request,
            content=str(result.get("content") or ""),
        )
        result["specialist"] = name
        result["specialists"] = [name]
        result["routing_score"] = score
        result["memory_recalled"] = len(memory_texts)
        result["routed_by"] = routed_by
        result["child_calls"] = [self._call_record(answer)]
        result["model"] = (
            requested_model if routed_by == "forced" else COUNCIL_MODEL_ID
        )
        if user_text and result.get("content"):
            self._remember_exchange(user_text, result["content"])
        return result

    # -- inference ----------------------------------------------------------

    def generate(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        specs = self._ensure_specs()
        requested_model = (model or "").strip()
        user_text = _latest_user_text(messages)
        forced = self._requested_specialist(requested_model)
        if forced is not None:
            return self._route_result(
                specs,
                messages,
                user_text,
                name=forced,
                child_request=None,
                score=0.0,
                requested_model=requested_model,
                routed_by="forced",
                memory_texts=[],
                temperature=temperature,
                max_tokens=max_tokens,
                kwargs=kwargs,
            )

        memory_texts = self._recall_memory(user_text) if user_text else []
        plan = self._plan_with_parent(messages, user_text, memory_texts)
        if plan:
            if len(plan) == 1:
                name, request = plan[0]
                try:
                    return self._route_result(
                        specs,
                        messages,
                        user_text,
                        name=name,
                        child_request=request,
                        score=0.0,
                        requested_model=requested_model,
                        routed_by="parent",
                        memory_texts=memory_texts,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        kwargs=kwargs,
                    )
                except Exception as exc:  # noqa: BLE001 - parent degrades
                    logger.debug(
                        "AEVORA Council single child failed, using local: %s",
                        exc,
                    )
            else:
                def run_planned(name: str, request: str) -> _ChildAnswer:
                    return self._run_child(
                        specs[name],
                        messages,
                        request,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        kwargs=dict(kwargs),
                    )

                with ThreadPoolExecutor(max_workers=len(plan)) as pool:
                    answers = list(pool.map(lambda pair: run_planned(*pair), plan))
                successful = [item for item in answers if item.content.strip()]
                if successful:
                    content = self._synthesize(
                        user_text,
                        successful,
                        memory_texts,
                        max_tokens=max_tokens,
                    )
                    result: Dict[str, Any] = {
                        "content": content,
                        "usage": {},
                        "model": COUNCIL_MODEL_ID,
                        "specialist": "council",
                        "specialists": [item.name for item in successful],
                        "routing_score": 0.0,
                        "memory_recalled": len(memory_texts),
                        "routed_by": "parent",
                        "child_calls": [
                            self._call_record(item) for item in answers
                        ],
                    }
                    if user_text and content:
                        self._remember_exchange(user_text, content)
                    return result

        name, score = self._select_specialist(user_text, memory_texts)
        return self._route_result(
            specs,
            messages,
            user_text,
            name=name,
            child_request=None,
            score=score,
            requested_model=requested_model,
            routed_by="local",
            memory_texts=memory_texts,
            temperature=temperature,
            max_tokens=max_tokens,
            kwargs=kwargs,
        )

    async def stream(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> AsyncIterator[str]:
        specs = self._ensure_specs()
        requested_model = (model or "").strip()
        user_text = _latest_user_text(messages)
        forced = self._requested_specialist(requested_model)
        memory_texts: list[str] = []

        if forced is not None:
            chunks: list[str] = []
            async for chunk in specs[forced].engine.stream(
                self._child_messages(messages, user_text),
                model=COUNCIL_MODEL_ID,
                temperature=temperature,
                max_tokens=max_tokens,
                **kwargs,
            ):
                if chunk:
                    chunks.append(chunk)
                    yield chunk
            if user_text and chunks:
                await asyncio.to_thread(
                    self._remember_exchange, user_text, "".join(chunks)
                )
            return

        memory_texts = (
            await asyncio.to_thread(self._recall_memory, user_text)
            if user_text
            else []
        )
        plan = await asyncio.to_thread(
            self._plan_with_parent, messages, user_text, memory_texts
        )
        if plan:
            if len(plan) == 1:
                name, request = plan[0]
                chunks = []
                async for chunk in specs[name].engine.stream(
                    self._child_messages(messages, request),
                    model=COUNCIL_MODEL_ID,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    **kwargs,
                ):
                    if chunk:
                        chunks.append(chunk)
                        yield chunk
                if user_text and chunks:
                    await asyncio.to_thread(
                        self._remember_exchange, user_text, "".join(chunks)
                    )
                return
            answers = await asyncio.gather(
                *(
                    asyncio.to_thread(
                        self._run_child,
                        specs[name],
                        messages,
                        request,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        kwargs=dict(kwargs),
                    )
                    for name, request in plan
                )
            )
            successful = [item for item in answers if item.content.strip()]
            if successful:
                content = await asyncio.to_thread(
                    self._synthesize,
                    user_text,
                    successful,
                    memory_texts,
                    max_tokens=max_tokens,
                )
                for piece in _chunk_text(content):
                    yield piece
                if user_text and content:
                    await asyncio.to_thread(
                        self._remember_exchange, user_text, content
                    )
                return

        name, _score = self._select_specialist(user_text, memory_texts)
        chunks = []
        async for chunk in specs[name].engine.stream(
            self._child_messages(messages, user_text),
            model=COUNCIL_MODEL_ID,
            temperature=temperature,
            max_tokens=max_tokens,
            **kwargs,
        ):
            if chunk:
                chunks.append(chunk)
                yield chunk
        if user_text and chunks:
            await asyncio.to_thread(
                self._remember_exchange, user_text, "".join(chunks)
            )


__all__ = ["AevoraCouncilEngine"]
