"""Tests for the AEVORA Council specialist router engine."""

from __future__ import annotations

import asyncio
import importlib
from dataclasses import dataclass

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
    assert len(models) == 13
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
