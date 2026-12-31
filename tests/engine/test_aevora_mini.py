"""Tests for the local AEVORA Mini character-level transformer engine."""

from __future__ import annotations

import asyncio
import importlib

import pytest

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message, Role
from openjarvis.engine import aevora_mini
from openjarvis.engine._base import EngineConnectionError
from openjarvis.engine.aevora_mini import AevoraMiniEngine

AEVORA_ANSWER = (
    "AEVORA is a local-first personal AI harness with agents, memory, and speech."
)
IDENTITY_ANSWER = (
    "I am AEVORA Mini, a tiny character-level model trained on AEVORA docs."
)


def _user(text: str) -> list[Message]:
    return [Message(role=Role.USER, content=text)]


def _collect_stream(engine, messages, **kwargs) -> str:
    async def collect() -> str:
        chunks = []
        async for chunk in engine.stream(messages, **kwargs):
            chunks.append(chunk)
        return "".join(chunks)

    return asyncio.run(collect())


def test_registered_in_engine_registry():
    importlib.reload(aevora_mini)
    assert EngineRegistry.contains("aevora-mini")
    assert EngineRegistry.get("aevora-mini") is aevora_mini.AevoraMiniEngine


def test_shipped_weights_health_and_identity():
    engine = AevoraMiniEngine()
    assert engine.health() is True
    assert engine.list_models() == ["aevora-mini"]
    assert engine.engine_id == "aevora-mini"
    assert engine.is_cloud is False


def test_can_serve_only_aevora_aliases():
    engine = AevoraMiniEngine()
    assert engine.can_serve("aevora-mini")
    assert engine.can_serve("aevora")
    assert engine.can_serve("")
    assert not engine.can_serve("grok-4.7")
    assert not engine.can_serve("gpt-4o")


def test_generate_memorized_project_answer():
    engine = AevoraMiniEngine()
    result = engine.generate(
        _user("What is AEVORA?"),
        model="aevora-mini",
        temperature=0,
        max_tokens=120,
    )
    assert result["content"] == AEVORA_ANSWER
    assert result["finish_reason"] == "stop"
    assert result["model"] == "aevora-mini"
    usage = result["usage"]
    assert usage["completion_tokens"] == len(AEVORA_ANSWER)
    assert usage["total_tokens"] == usage["prompt_tokens"] + usage["completion_tokens"]


def test_generate_uses_latest_user_turn_only():
    engine = AevoraMiniEngine()
    messages = [
        Message(role=Role.SYSTEM, content="You are helpful."),
        Message(role=Role.USER, content="What is AEVORA?"),
        Message(role=Role.ASSISTANT, content=AEVORA_ANSWER),
        Message(role=Role.USER, content="Who are you?"),
    ]
    result = engine.generate(
        messages, model="aevora-mini", temperature=0, max_tokens=120
    )
    assert result["content"] == IDENTITY_ANSWER


def test_generate_respects_max_tokens():
    engine = AevoraMiniEngine()
    result = engine.generate(
        _user("What is AEVORA?"),
        model="aevora-mini",
        temperature=0,
        max_tokens=5,
    )
    assert result["content"] == AEVORA_ANSWER[:5]
    assert result["finish_reason"] == "length"


def test_sampling_is_reproducible_with_seed():
    engine = AevoraMiniEngine()
    kwargs = {
        "model": "aevora-mini",
        "temperature": 0.8,
        "max_tokens": 40,
        "seed": 123,
    }
    first = engine.generate(_user("What is AEVORA?"), **kwargs)
    second = engine.generate(_user("What is AEVORA?"), **kwargs)
    assert first["content"] == second["content"]
    assert first["content"]


def test_stream_matches_generate_greedy():
    engine = AevoraMiniEngine()
    expected = engine.generate(
        _user("Who are you?"),
        model="aevora-mini",
        temperature=0,
        max_tokens=120,
    )["content"]
    streamed = _collect_stream(
        engine,
        _user("Who are you?"),
        model="aevora-mini",
        temperature=0,
        max_tokens=120,
    )
    assert streamed == expected
    assert streamed == IDENTITY_ANSWER


def test_stream_full_emits_finish_reason():
    engine = AevoraMiniEngine()

    async def collect():
        return [
            chunk
            async for chunk in engine.stream_full(
                _user("Thanks"),
                model="aevora-mini",
                temperature=0,
                max_tokens=40,
            )
        ]

    chunks = asyncio.run(collect())
    assert "".join(chunk.content or "" for chunk in chunks) == "You are welcome."
    assert chunks[-1].finish_reason == "stop"


def test_openai_compatible_chat_route_serves_model():
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from openjarvis.server.app import create_app

    engine = AevoraMiniEngine()
    client = TestClient(create_app(engine, "aevora-mini", engine_name="aevora-mini"))
    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "aevora-mini",
            "messages": [{"role": "user", "content": "What is AEVORA?"}],
            "temperature": 0,
            "max_tokens": 120,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["model"] == "aevora-mini"
    assert payload["choices"][0]["message"]["content"] == AEVORA_ANSWER


def test_missing_weights_report_unhealthy(tmp_path):
    engine = AevoraMiniEngine(tmp_path / "missing.npz")
    assert engine.health() is False
    assert engine.list_models() == ["aevora-mini"]
    with pytest.raises(EngineConnectionError, match="weights not found"):
        engine.generate(_user("Hi"), model="aevora-mini")


def test_corrupt_weights_raise_engine_connection_error(tmp_path):
    bad = tmp_path / "bad.npz"
    bad.write_bytes(b"not a numpy archive")
    engine = AevoraMiniEngine(bad)
    assert engine.health() is False
    with pytest.raises(EngineConnectionError, match="Failed to load"):
        engine.generate(_user("Hi"), model="aevora-mini")


def test_weights_path_can_be_overridden_by_env(tmp_path, monkeypatch):
    missing = tmp_path / "env-missing.npz"
    monkeypatch.setenv("AEVORA_MINI_WEIGHTS", str(missing))
    engine = AevoraMiniEngine()
    assert engine.health() is False
