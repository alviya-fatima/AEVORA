"""AEVORA Council: a router over small, local specialist models.

``aevora-council`` combines the shipped general ``aevora-mini`` model with
separate topic specialists (CLI, engines, memory, voice, agents, server, GUI,
configuration, safety, codebase, channels). Each specialist is its own tiny
character-level transformer; a deterministic keyword router selects one per
question.

Supermemory is optional. When enabled, relevant memories can influence the
router, and completed exchanges can be ingested back into Supermemory. That is
retrieval and memory, not gradient descent: the model weights do not change.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message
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
_TRUE_FLAGS = {"1", "true", "yes", "on", "local"}
_FALSE_FLAGS = {"0", "false", "no", "off"}


@dataclass(slots=True)
class _Specialist:
    name: str
    engine: AevoraMiniEngine
    keywords: list[tuple[re.Pattern[str], float]] = field(default_factory=list)
    questions: frozenset[str] = frozenset()
    description: str = ""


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


def _latest_user_text(messages: Sequence[Message]) -> str:
    for message in reversed(messages):
        role = getattr(message.role, "value", message.role)
        if role == "user":
            return (getattr(message, "text", "") or "").strip()
    for message in reversed(messages):
        role = getattr(message.role, "value", message.role)
        if role != "system":
            text = (getattr(message, "text", "") or "").strip()
            if text:
                return text
    return ""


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
                questions=_qa_questions(general_mini.meta.get("qa_questions")),
                description="General AEVORA Mini model",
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
            specs[name] = _Specialist(
                name=name,
                engine=engine,
                keywords=_compile_keywords(meta.get("keywords")),
                questions=_qa_questions(meta.get("qa_questions")),
                description=str(meta.get("description") or meta.get("title") or ""),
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

    # -- routing ------------------------------------------------------------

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

    # -- inference ----------------------------------------------------------

    def _choose(self, model: str, user_text: str) -> tuple[str, float, list[str]]:
        forced = self._requested_specialist(model)
        memory_texts = (
            self._recall_memory(user_text) if user_text and forced is None else []
        )
        if forced is not None:
            return forced, 0.0, memory_texts
        name, score = self._select_specialist(user_text, memory_texts)
        return name, score, memory_texts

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
        name, score, memory_texts = self._choose(requested_model, user_text)
        spec = specs[name]
        result = spec.engine.generate(
            messages,
            model=COUNCIL_MODEL_ID,
            temperature=temperature,
            max_tokens=max_tokens,
            **kwargs,
        )
        result["specialist"] = name
        result["routing_score"] = score
        result["memory_recalled"] = len(memory_texts)
        forced = self._requested_specialist(requested_model) is not None
        result["model"] = requested_model if forced else COUNCIL_MODEL_ID
        if user_text and result.get("content"):
            self._remember_exchange(user_text, result["content"])
        return result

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
        name, _score, _memory_texts = self._choose(requested_model, user_text)
        spec = specs[name]
        chunks: list[str] = []
        async for chunk in spec.engine.stream(
            messages,
            model=COUNCIL_MODEL_ID,
            temperature=temperature,
            max_tokens=max_tokens,
            **kwargs,
        ):
            if chunk:
                chunks.append(chunk)
                yield chunk
        if user_text and chunks:
            await asyncio.to_thread(self._remember_exchange, user_text, "".join(chunks))


__all__ = ["AevoraCouncilEngine"]
