"""Tests for the AEVORA Council specialist router engine."""

from __future__ import annotations

import asyncio
import importlib
import json
from dataclasses import dataclass
from types import SimpleNamespace

import pytest

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message, Role
from openjarvis.engine import aevora_council
from openjarvis.engine._base import EngineConnectionError
from openjarvis.engine.aevora_council import AevoraCouncilEngine

IDENTITY_ANSWER = (
    "I am AEVORA Mini, a tiny character-level model trained on AEVORA docs."
)
AEVORA_ANSWER = (
    "AEVORA is a local-first personal AI harness with agents, memory, and speech."
)

SPECIALIST_ROUTES = [
    (
        "cli",
        "How do I pick a model?",
        "Run aevora --pick-model or aevora chat --pick-model.",
    ),
    (
        "engines",
        "Which engines does AEVORA support?",
        "Grok, Ollama, llama.cpp, vLLM, SGLang, MLX, and more.",
    ),
    (
        "memory",
        "How do I enable Supermemory?",
        "Set SUPERMEMORY_API_KEY to enable it.",
    ),
    (
        "voice",
        "How do I enable speech-to-text?",
        "Set WISPR_FLOW_API_KEY to use Wispr Flow.",
    ),
    (
        "agents",
        "What is the orchestrator agent?",
        "It plans work and coordinates tools and sub-agents.",
    ),
    (
        "server",
        "Which chat endpoint exists?",
        "POST /v1/chat/completions serves chat completions.",
    ),
    (
        "gui",
        "What is the GUI built with?",
        "React, TypeScript, and Vite, with an optional Tauri shell.",
    ),
    (
        "config",
        "Where is the config file?",
        "AEVORA uses ~/.aevora/config.toml by default.",
    ),
    (
        "safety",
        "Does AEVORA send analytics?",
        "No. Analytics are off by default in AEVORA.",
    ),
    (
        "codebase",
        "How do I run tests?",
        "Run uv run pytest from the repository root.",
    ),
    (
        "channels",
        "Can AEVORA use Discord?",
        "Yes, AEVORA includes a Discord channel.",
    ),
    (
        "docs",
        "Where are the user guides?",
        "User guides live in the docs/user-guide directory.",
    ),
    (
        "deploy",
        "How do I start Docker Compose?",
        "Run docker compose up -d in the deploy/docker directory.",
    ),
    (
        "testing",
        "How do I run frontend tests?",
        "Run npm test in the frontend directory.",
    ),
    (
        "security",
        "What is GuardrailsEngine?",
        "A wrapper that scans inputs and outputs around any engine.",
    ),
    (
        "frontend",
        "What wakes AEVORA voice mode?",
        "Say AEVORA or Hey AEVORA to activate voice mode.",
    ),
    (
        "research",
        "What does Deep Research return?",
        "An answer with inline citations and a list of sources.",
    ),
    (
        "workflows",
        "What is n8n-style routing?",
        "A request-triggered parent dispatches work to child nodes.",
    ),
    (
        "troubleshooting",
        "Why does the voice wake word not work?",
        "Use Chrome or Edge and allow microphone permission.",
    ),
]


@dataclass
class _Fact:
    text: str


class _FakeMemoryStore:
    def __init__(self, facts: list[_Fact] | None = None) -> None:
        self.facts = facts or []
        self.recalled: list[tuple[str, int]] = []
        self.ingested: list[tuple[str, str]] = []

    def recall(self, query: str, limit: int = 5) -> list[_Fact]:
        self.recalled.append((query, limit))
        return self.facts[:limit]

    def ingest_exchange(self, user_text: str, assistant_text: str) -> None:
        self.ingested.append((user_text, assistant_text))


class _BrokenMemoryStore:
    def recall(self, query: str, limit: int = 5) -> list[_Fact]:
        raise RuntimeError("recall unavailable")

    def ingest_exchange(self, user_text: str, assistant_text: str) -> None:
        raise RuntimeError("ingest unavailable")


class _FakeParent:
    def __init__(self, replies: list[object] | None = None) -> None:
        self.replies = list(replies or [])
        self.calls: list[dict] = []

    def generate(
        self,
        messages,
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs,
    ) -> dict:
        self.calls.append(
            {
                "messages": list(messages),
                "model": model,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "kwargs": kwargs,
            }
        )
        if not self.replies:
            raise AssertionError("unexpected parent call")
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return {"content": str(reply), "usage": {}}

    def list_models(self) -> list[str]:
        return ["fake-parent"]

    def can_serve(self, model: str) -> bool:
        return bool(model)

    def health(self) -> bool:
        return True


def _parent_engine(
    monkeypatch, *replies: object
) -> tuple[AevoraCouncilEngine, _FakeParent]:
    monkeypatch.setenv("AEVORA_COUNCIL_PARENT", "1")
    parent = _FakeParent(list(replies))
    engine = AevoraCouncilEngine(
        parent_engine=parent, parent_model="fake-parent"
    )
    return engine, parent


def _user(text: str) -> list[Message]:
    return [Message(role=Role.USER, content=text)]


def _ask(
    engine: AevoraCouncilEngine,
    text: str,
    *,
    model: str = "aevora-council",
    max_tokens: int = 150,
) -> dict:
    return engine.generate(
        _user(text),
        model=model,
        temperature=0,
        max_tokens=max_tokens,
    )


def _collect_stream(engine, messages, **kwargs) -> list[str]:
    async def collect() -> list[str]:
        return [chunk async for chunk in engine.stream(messages, **kwargs)]

    return asyncio.run(collect())


@pytest.fixture(autouse=True)
def _isolate_memory_env(monkeypatch):
    monkeypatch.delenv("AEVORA_COUNCIL_MEMORY", raising=False)
    monkeypatch.delenv("SUPERMEMORY_API_KEY", raising=False)
    monkeypatch.delenv("SUPERMEMORY_KEY", raising=False)
    monkeypatch.setenv("AEVORA_COUNCIL_PARENT", "0")
    monkeypatch.delenv("AEVORA_COUNCIL_PARENT_ENGINE", raising=False)
    monkeypatch.delenv("AEVORA_COUNCIL_PARENT_MODEL", raising=False)
    monkeypatch.delenv("AEVORA_COUNCIL_MAX_CALLS", raising=False)


def test_registered_in_engine_registry():
    importlib.reload(aevora_council)
    assert EngineRegistry.contains("aevora-council")
    assert EngineRegistry.get("aevora-council") is aevora_council.AevoraCouncilEngine


def test_shipped_weights_health_and_models():
    engine = AevoraCouncilEngine()
    assert engine.health() is True
    assert engine.engine_id == "aevora-council"
    assert engine.is_cloud is False
    models = engine.list_models()
    assert models[0] == "aevora-council"
    assert len(models) == 21
    assert set(models) == {
        "aevora-council",
        "aevora-council/general",
        *(f"aevora-council/{name}" for name, _, _ in SPECIALIST_ROUTES),
    }


def test_can_serve_aliases_and_forced_specialists():
    engine = AevoraCouncilEngine()
    for alias in ("", "aevora-council", "council", "aevora-specialists"):
        assert engine.can_serve(alias)
    for name, _, _ in SPECIALIST_ROUTES:
        assert engine.can_serve(f"aevora-council/{name}")
    assert engine.can_serve("aevora-council/general")
    assert not engine.can_serve("aevora-council/unknown")
    assert not engine.can_serve("aevora-council/")
    assert not engine.can_serve("aevora-mini")
    assert not engine.can_serve("grok-4.7")


@pytest.mark.parametrize(("specialist", "question", "answer"), SPECIALIST_ROUTES)
def test_trained_specialist_questions_route_and_answer(specialist, question, answer):
    engine = AevoraCouncilEngine()
    result = _ask(engine, question)
    assert result["specialist"] == specialist
    assert result["routing_score"] == 100.0
    assert result["content"] == answer
    assert result["model"] == "aevora-council"


def test_general_questions_stay_on_general_model():
    engine = AevoraCouncilEngine()
    assert _ask(engine, "Who are you?")["content"] == IDENTITY_ANSWER
    assert _ask(engine, "Who are you?")["specialist"] == "general"
    assert _ask(engine, "What is AEVORA?")["content"] == AEVORA_ANSWER
    assert _ask(engine, "What is AEVORA?")["specialist"] == "general"


def test_keyword_fallback_routes_without_exact_question():
    engine = AevoraCouncilEngine()
    result = _ask(engine, "Tell me about the Tauri GUI", max_tokens=10)
    assert result["specialist"] == "gui"
    assert result["routing_score"] > 0


def test_forced_specialist_overrides_router():
    engine = AevoraCouncilEngine()
    result = _ask(
        engine,
        "What is AEVORA?",
        model="aevora-council/channels",
        max_tokens=20,
    )
    assert result["specialist"] == "channels"
    assert result["model"] == "aevora-council/channels"
    assert result["routing_score"] == 0.0

    exact = _ask(
        engine,
        "Which chat endpoint exists?",
        model="aevora-council/server",
    )
    assert exact["specialist"] == "server"
    assert exact["content"] == "POST /v1/chat/completions serves chat completions."


def test_unknown_forced_specialist_raises():
    engine = AevoraCouncilEngine()
    with pytest.raises(EngineConnectionError, match="Unknown AEVORA Council"):
        _ask(engine, "Who are you?", model="aevora-council/missing")


def test_stream_matches_generate_for_routed_question(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_MEMORY", "0")
    engine = AevoraCouncilEngine()
    question = "What is the orchestrator agent?"
    expected = _ask(engine, question)["content"]
    chunks = _collect_stream(
        engine,
        _user(question),
        model="aevora-council",
        temperature=0,
        max_tokens=150,
    )
    assert "".join(chunks) == expected
    assert expected == "It plans work and coordinates tools and sub-agents."


def test_supermemory_recall_influences_routing_and_ingests_exchange():
    store = _FakeMemoryStore([_Fact("Supermemory recall memory facts")])
    engine = AevoraCouncilEngine(memory_store=store)
    result = _ask(engine, "Tell me about the thing.", max_tokens=20)
    assert result["specialist"] == "memory"
    assert result["memory_recalled"] == 1
    assert store.recalled == [("Tell me about the thing.", 3)]
    assert store.ingested == [("Tell me about the thing.", result["content"])]


def test_supermemory_stream_ingests_completed_exchange():
    store = _FakeMemoryStore()
    engine = AevoraCouncilEngine(memory_store=store)
    chunks = _collect_stream(
        engine,
        _user("Who are you?"),
        model="aevora-council",
        temperature=0,
        max_tokens=150,
    )
    assert "".join(chunks) == IDENTITY_ANSWER
    assert store.ingested == [("Who are you?", IDENTITY_ANSWER)]


def test_memory_disabled_flag_skips_recall_and_ingest(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_MEMORY", "0")
    store = _FakeMemoryStore([_Fact("Supermemory recall memory facts")])
    engine = AevoraCouncilEngine(memory_store=store)
    result = _ask(engine, "Tell me about the thing.", max_tokens=20)
    assert result["specialist"] == "general"
    assert result["memory_recalled"] == 0
    assert store.recalled == []
    assert store.ingested == []


def test_memory_errors_are_best_effort(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_MEMORY", "1")
    engine = AevoraCouncilEngine(memory_store=_BrokenMemoryStore())
    result = _ask(engine, "Who are you?")
    assert result["content"] == IDENTITY_ANSWER
    assert result["memory_recalled"] == 0


def test_missing_weights_report_unhealthy(tmp_path):
    engine = AevoraCouncilEngine(weights_dir=tmp_path / "missing")
    assert engine.health() is False
    assert engine.list_models() == ["aevora-council"]
    assert engine.can_serve("aevora-council/voice") is False
    with pytest.raises(EngineConnectionError, match="weights directory not found"):
        _ask(engine, "Who are you?")


def test_missing_general_weights_report_unhealthy(tmp_path):
    engine = AevoraCouncilEngine(general_weights=tmp_path / "missing.npz")
    assert engine.health() is False
    with pytest.raises(EngineConnectionError, match="general weights unavailable"):
        _ask(engine, "Who are you?")


def test_corrupt_specialist_weights_raise(tmp_path):
    bad = tmp_path / "bad.npz"
    bad.write_bytes(b"not a numpy archive")
    engine = AevoraCouncilEngine(weights_dir=tmp_path)
    assert engine.health() is False
    assert engine.list_models() == ["aevora-council"]
    with pytest.raises(EngineConnectionError, match="specialist failed to load"):
        _ask(engine, "Who are you?")


def test_weights_dir_can_be_overridden_by_env(tmp_path, monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_WEIGHTS", str(tmp_path / "missing"))
    engine = AevoraCouncilEngine()
    assert engine.health() is False


def test_parent_planner_dispatches_single_child(monkeypatch):
    plan = {"calls": [{"node": "docs", "request": "Where are the user guides?"}]}
    engine, parent = _parent_engine(monkeypatch, json.dumps(plan))
    result = _ask(engine, "Where can I read the documentation?")
    assert result["routed_by"] == "parent"
    assert result["specialist"] == "docs"
    assert result["content"] == "User guides live in the docs/user-guide directory."
    assert result["model"] == "aevora-council"
    assert result["child_calls"][0]["node"] == "docs"
    assert result["child_calls"][0]["status"] == "ok"
    assert len(parent.calls) == 1
    assert parent.calls[0]["model"] == "fake-parent"
    system_prompt = parent.calls[0]["messages"][0].text
    assert "Available child nodes (20)" in system_prompt
    assert "troubleshooting" in system_prompt


def test_parent_planner_fans_out_and_synthesizes(monkeypatch):
    plan = {
        "calls": [
            {"node": "docs", "request": "Where are the user guides?"},
            {"node": "deploy", "request": "How do I start Docker Compose?"},
        ]
    }
    synthesis = "Read the docs and start Docker Compose in deploy/docker."
    engine, parent = _parent_engine(
        monkeypatch, json.dumps(plan), synthesis
    )
    result = _ask(engine, "How do I read docs and start Docker?")
    assert result["routed_by"] == "parent"
    assert result["specialist"] == "council"
    assert result["specialists"] == ["docs", "deploy"]
    assert result["content"] == synthesis
    assert result["model"] == "aevora-council"
    assert [call["node"] for call in result["child_calls"]] == [
        "docs",
        "deploy",
    ]
    assert [call["status"] for call in result["child_calls"]] == ["ok", "ok"]
    assert len(parent.calls) == 2
    synthesis_prompt = parent.calls[1]["messages"][1].text
    assert "[docs] User guides live in the docs/user-guide directory." in (
        synthesis_prompt
    )
    assert "[deploy] Run docker compose up -d in the deploy/docker directory." in (
        synthesis_prompt
    )


def test_parent_plan_caps_child_calls_and_ignores_invalid_nodes(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_MAX_CALLS", "2")
    monkeypatch.setenv("AEVORA_COUNCIL_PARENT", "1")
    plan = {
        "calls": [
            {"node": "unknown", "request": "ignored"},
            {"node": "docs", "request": "Where are the user guides?"},
            {"node": "deploy", "request": "How do I start Docker Compose?"},
            {"node": "testing", "request": "How do I run frontend tests?"},
        ]
    }
    parent = _FakeParent([json.dumps(plan), "Combined answer."])
    engine = AevoraCouncilEngine(
        parent_engine=parent, parent_model="fake-parent"
    )
    result = _ask(engine, "Explain docs, deploy, and testing.")
    assert result["specialists"] == ["docs", "deploy"]
    assert len(result["child_calls"]) == 2
    assert result["content"] == "Combined answer."


def test_parent_plan_with_one_call_limit_returns_child_directly(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_MAX_CALLS", "1")
    plan = {
        "calls": [
            {"node": "docs", "request": "Where are the user guides?"},
            {"node": "deploy", "request": "How do I start Docker Compose?"},
        ]
    }
    engine, parent = _parent_engine(monkeypatch, json.dumps(plan))
    result = _ask(engine, "Explain docs and deploy.")
    assert result["routed_by"] == "parent"
    assert result["specialist"] == "docs"
    assert result["content"] == "User guides live in the docs/user-guide directory."
    assert len(parent.calls) == 1


def test_invalid_parent_plan_falls_back_to_local_and_cools_down(monkeypatch):
    engine, parent = _parent_engine(monkeypatch, "not valid json")
    result = _ask(engine, "Who are you?")
    assert result["routed_by"] == "local"
    assert result["specialist"] == "general"
    assert result["content"] == IDENTITY_ANSWER
    again = _ask(engine, "What is AEVORA?")
    assert again["routed_by"] == "local"
    assert again["content"] == AEVORA_ANSWER
    assert len(parent.calls) == 1


def test_parent_plan_with_only_unknown_nodes_falls_back(monkeypatch):
    plan = {"calls": [{"node": "unknown", "request": "anything"}]}
    engine, parent = _parent_engine(monkeypatch, json.dumps(plan))
    result = _ask(engine, "Who are you?")
    assert result["routed_by"] == "local"
    assert result["specialist"] == "general"
    assert result["content"] == IDENTITY_ANSWER
    assert len(parent.calls) == 1


def test_parent_call_error_falls_back_to_local(monkeypatch):
    engine, parent = _parent_engine(
        monkeypatch, RuntimeError("Grok CLI failed: 402")
    )
    result = _ask(engine, "What wakes AEVORA voice mode?")
    assert result["routed_by"] == "local"
    assert result["specialist"] == "frontend"
    assert result["content"] == "Say AEVORA or Hey AEVORA to activate voice mode."
    again = _ask(engine, "Who are you?")
    assert again["routed_by"] == "local"
    assert len(parent.calls) == 1


def test_synthesis_failure_concatenates_child_answers(monkeypatch):
    plan = {
        "calls": [
            {"node": "docs", "request": "Where are the user guides?"},
            {"node": "deploy", "request": "How do I start Docker Compose?"},
        ]
    }
    engine, parent = _parent_engine(
        monkeypatch, json.dumps(plan), RuntimeError("synthesis unavailable")
    )
    result = _ask(engine, "Tell me about docs and Docker.")
    assert result["routed_by"] == "parent"
    assert result["specialist"] == "council"
    assert "[docs] User guides live in the docs/user-guide directory." in (
        result["content"]
    )
    assert "[deploy] Run docker compose up -d in the deploy/docker directory." in (
        result["content"]
    )
    assert len(parent.calls) == 2


def test_forced_specialist_bypasses_parent(monkeypatch):
    engine, parent = _parent_engine(monkeypatch)
    result = _ask(
        engine,
        "What is AEVORA?",
        model="aevora-council/channels",
        max_tokens=20,
    )
    assert parent.calls == []
    assert result["routed_by"] == "forced"
    assert result["specialist"] == "channels"
    assert result["model"] == "aevora-council/channels"


def test_parent_stream_single_and_multi(monkeypatch):
    plan_single = {"calls": [{"node": "docs", "request": "Where are the user guides?"}]}
    engine, parent = _parent_engine(monkeypatch, json.dumps(plan_single))
    chunks = _collect_stream(
        engine,
        _user("Where can I read the documentation?"),
        model="aevora-council",
        temperature=0,
        max_tokens=150,
    )
    assert "".join(chunks) == "User guides live in the docs/user-guide directory."
    assert len(parent.calls) == 1

    plan_multi = {
        "calls": [
            {"node": "docs", "request": "Where are the user guides?"},
            {"node": "deploy", "request": "How do I start Docker Compose?"},
        ]
    }
    engine, parent = _parent_engine(
        monkeypatch, json.dumps(plan_multi), "Combined stream answer."
    )
    chunks = _collect_stream(
        engine,
        _user("Explain docs and Docker."),
        model="aevora-council",
        temperature=0,
        max_tokens=150,
    )
    assert "".join(chunks) == "Combined stream answer."
    assert len(parent.calls) == 2


def test_parent_auto_resolution_uses_configured_engine(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_PARENT", "1")
    cfg = SimpleNamespace(
        engine=SimpleNamespace(default="grok"),
        intelligence=SimpleNamespace(default_model="grok-4.7"),
    )
    parent = _FakeParent(
        [json.dumps({"calls": [{"node": "general", "request": "Who are you?"}]})]
    )
    monkeypatch.setattr(
        "openjarvis.core.config.load_config", lambda: cfg
    )
    monkeypatch.setattr(
        "openjarvis.engine._discovery.get_engine",
        lambda config, engine_key=None, model=None: ("grok", parent),
    )
    engine = AevoraCouncilEngine()
    result = _ask(engine, "Who are you?")
    assert result["routed_by"] == "parent"
    assert result["content"] == IDENTITY_ANSWER
    assert parent.calls[0]["model"] == "grok-4.7"


def test_parent_auto_resolution_skips_council_engines(monkeypatch):
    monkeypatch.setenv("AEVORA_COUNCIL_PARENT", "1")
    cfg = SimpleNamespace(
        engine=SimpleNamespace(default="aevora-council"),
        intelligence=SimpleNamespace(default_model=""),
    )
    council = _FakeParent()
    ollama = _FakeParent(
        [json.dumps({"calls": [{"node": "general", "request": "Who are you?"}]})]
    )
    ollama.list_models = lambda: ["llama3"]  # type: ignore[method-assign]

    def fail_get_engine(*args, **kwargs):
        raise AssertionError("get_engine should not run for a council default")

    monkeypatch.setattr(
        "openjarvis.core.config.load_config", lambda: cfg
    )
    monkeypatch.setattr(
        "openjarvis.engine._discovery.get_engine", fail_get_engine
    )
    monkeypatch.setattr(
        "openjarvis.engine._discovery.discover_engines",
        lambda config: [("aevora-council", council), ("ollama", ollama)],
    )
    engine = AevoraCouncilEngine()
    result = _ask(engine, "Who are you?")
    assert result["routed_by"] == "parent"
    assert result["content"] == IDENTITY_ANSWER
    assert ollama.calls[0]["model"] == "llama3"


def test_openai_compatible_chat_route_serves_council():
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from openjarvis.server.app import create_app

    engine = AevoraCouncilEngine()
    client = TestClient(
        create_app(engine, "aevora-council", engine_name="aevora-council")
    )
    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "aevora-council",
            "messages": [{"role": "user", "content": "Who are you?"}],
            "temperature": 0,
            "max_tokens": 150,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["model"] == "aevora-council"
    assert payload["choices"][0]["message"]["content"] == IDENTITY_ANSWER
