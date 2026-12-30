"""Tests for the Grok CLI inference engine."""

from __future__ import annotations

import asyncio
import importlib
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message, Role
from openjarvis.engine import grok_cli
from openjarvis.engine._base import EngineConnectionError
from openjarvis.engine.grok_cli import (
    DEFAULT_GROK_MODEL,
    GrokCliEngine,
    _build_prompt,
    _extract_error_message,
    find_grok_cli,
)


def _user(text="hello"):
    return [Message(role=Role.USER, content=text)]


def _event(obj):
    return json.dumps(obj) + "\n"


def _assistant(text, *, partial=False):
    event = {
        "type": "assistant",
        "message": {"role": "assistant", "content": [{"type": "text", "text": text}]},
    }
    if partial:
        event["timestamp_ms"] = 123
    return _event(event)


class _LineReader:
    def __init__(self, lines=(), *, eof=True):
        self._lines = [
            line.encode("utf-8") if isinstance(line, str) else line for line in lines
        ]
        self._eof = eof

    async def readline(self):
        if self._lines:
            return self._lines.pop(0)
        if self._eof:
            return b""
        await asyncio.Event().wait()


class _FakeProcess:
    def __init__(
        self,
        stdout_lines=(),
        *,
        stderr_text="",
        returncode=0,
        eof=True,
    ):
        self.stdout = _LineReader(stdout_lines, eof=eof)
        stderr = [stderr_text] if stderr_text else []
        self.stderr = _LineReader(stderr, eof=True)
        self._exit_code = returncode
        self.returncode = None
        self.killed = False

    async def wait(self):
        self.returncode = -9 if self.killed else self._exit_code
        return self.returncode

    def kill(self):
        self.killed = True


def _mock_stream_process(monkeypatch, proc):
    calls = {}

    async def fake_exec(*args, **kwargs):
        calls["args"] = args
        calls["kwargs"] = kwargs
        return proc

    monkeypatch.setattr(grok_cli.asyncio, "create_subprocess_exec", fake_exec)
    return calls


def _collect_stream(engine, messages, model=DEFAULT_GROK_MODEL):
    async def collect():
        return [token async for token in engine.stream(messages, model=model)]

    return asyncio.run(collect())


def test_registered_in_engine_registry():
    importlib.reload(grok_cli)
    assert EngineRegistry.contains("grok")
    assert EngineRegistry.get("grok") is grok_cli.GrokCliEngine


def test_find_grok_cli_prefers_env_path(tmp_path, monkeypatch):
    fake = tmp_path / "grok.exe"
    fake.write_text("", encoding="utf-8")
    monkeypatch.setenv("GROK_CLI_PATH", str(fake))
    assert find_grok_cli() == str(fake)


def test_build_prompt_includes_system_and_roles():
    messages = [
        Message(role=Role.SYSTEM, content="Be truthful."),
        Message(role=Role.USER, content="Hi"),
        Message(role=Role.ASSISTANT, content="Hello!"),
        Message(role=Role.TOOL, content="result", name="search"),
        Message(role=Role.USER, content="How are you?"),
    ]

    prompt = _build_prompt(messages)

    assert "System instructions:\nBe truthful." in prompt
    assert "User:\nHi" in prompt
    assert "Assistant:\nHello!" in prompt
    assert "Tool result (search):\nresult" in prompt
    assert "User:\nHow are you?" in prompt
    assert prompt.endswith("Reply to the latest user message as the assistant.")


def test_build_prompt_handles_empty_messages():
    assert _build_prompt([]) == "Reply with a short greeting."


def test_command_args_grok_defaults():
    engine = GrokCliEngine(binary=sys.executable)
    args = engine._command_args(
        "prompt.txt",
        model="grok-4.7",
        output_format="json",
        streaming=False,
    )

    assert args[0] == sys.executable
    assert args[1:3] == ["--prompt-file", "prompt.txt"]
    assert args[args.index("--output-format") + 1] == "json"
    assert args[args.index("--model") + 1] == "grok-4.7"
    for flag in (
        "--no-memory",
        "--no-plan",
        "--no-subagents",
        "--disable-web-search",
    ):
        assert flag in args
    assert args[args.index("--permission-mode") + 1] == "dontAsk"
    assert "--include-partial-messages" not in args


def test_command_args_streaming_and_model_sanitization():
    engine = GrokCliEngine(binary=sys.executable)

    streaming = engine._command_args(
        "p", model="grok-4.7", output_format="stream-json", streaming=True
    )
    assert streaming[streaming.index("--output-format") + 1] == "stream-json"
    assert "--include-partial-messages" in streaming

    generic = engine._command_args(
        "p", model="grok", output_format="json", streaming=False
    )
    assert "--model" not in generic

    unsafe = engine._command_args(
        "p", model="grok;rm -rf /", output_format="json", streaming=False
    )
    assert "--model" not in unsafe


def test_missing_binary_raises_connection_error(tmp_path):
    engine = GrokCliEngine(binary=str(tmp_path / "missing-grok"))
    with pytest.raises(EngineConnectionError, match="not installed"):
        engine._command_args(
            "p", model="grok-4.7", output_format="json", streaming=False
        )


def test_health_uses_version_command(monkeypatch):
    calls = []

    def fake_run(args, **kwargs):
        calls.append((args, kwargs))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(grok_cli.subprocess, "run", fake_run)
    engine = GrokCliEngine(binary=sys.executable)

    assert engine.health() is True
    assert calls[0][0] == [sys.executable, "--version"]
    assert calls[0][1]["timeout"] == 8


def test_health_returns_false_on_failure(monkeypatch):
    monkeypatch.setattr(
        grok_cli.subprocess,
        "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=1),
    )
    assert GrokCliEngine(binary=sys.executable).health() is False


def test_generate_parses_json_usage_and_cleans_temp_dir(monkeypatch):
    recorded = {}

    def fake_run(args, **kwargs):
        prompt_file = args[args.index("--prompt-file") + 1]
        with open(prompt_file, encoding="utf-8") as handle:
            recorded["prompt"] = handle.read()
        recorded["prompt_file"] = prompt_file
        recorded["args"] = args
        recorded["kwargs"] = kwargs
        return subprocess.CompletedProcess(
            args,
            0,
            stdout=json.dumps(
                {
                    "result": "Hello there",
                    "model": "grok-4.7",
                    "usage": {
                        "inputTokens": 10,
                        "outputTokens": 5,
                        "cacheReadTokens": 2,
                        "reasoningTokens": 1,
                    },
                }
            ),
            stderr="",
        )

    monkeypatch.setattr(grok_cli.subprocess, "run", fake_run)
    engine = GrokCliEngine(binary=sys.executable, timeout=12)

    result = engine.generate(_user("hi"), model="grok-4.7")

    assert result["content"] == "Hello there"
    assert result["model"] == "grok-4.7"
    assert result["finish_reason"] == "stop"
    assert result["usage"] == {
        "prompt_tokens": 10,
        "completion_tokens": 5,
        "cache_read_tokens": 2,
        "reasoning_tokens": 1,
        "total_tokens": 15,
    }
    assert "User:\nhi" in recorded["prompt"]
    assert recorded["kwargs"]["timeout"] == 12
    prompt_path = Path(recorded["prompt_file"])
    assert recorded["kwargs"]["cwd"] == str(prompt_path.parent)
    assert not prompt_path.exists()
    assert not prompt_path.parent.exists()


def test_generate_plain_text_fallback(monkeypatch):
    monkeypatch.setattr(
        grok_cli.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(
            args, 0, stdout="plain answer\n", stderr=""
        ),
    )
    engine = GrokCliEngine(binary=sys.executable)

    result = engine.generate(_user(), model="grok-4.7")

    assert result["content"] == "plain answer"
    assert result["usage"] == {
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
    }


def test_generate_nonzero_exit_redacts_secrets(monkeypatch):
    secret = "xai-supersecretvalue123456"
    monkeypatch.setattr(
        grok_cli.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(
            args,
            2,
            stdout="",
            stderr=f"failed with {secret} and Bearer abcdefghijklmnop",
        ),
    )
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError) as excinfo:
        engine.generate(_user(), model="grok-4.7")

    message = str(excinfo.value)
    assert "exit 2" in message
    assert secret not in message
    assert "abcdefghijklmnop" not in message
    assert "[redacted]" in message


def test_extract_error_message_unwraps_nested_cli_error():
    inner = json.dumps(
        {
            "message": "API error (status 402 Payment Required): out of credits",
            "http_status": 402,
        }
    )
    raw = json.dumps(
        {
            "type": "error",
            "message": f"Internal error: {inner}",
            "cwd": "C:\\tmp",
        }
    )

    assert "402 Payment Required" in _extract_error_message(raw)
    assert _extract_error_message(raw).endswith("out of credits")


def test_generate_error_event_reports_credit_error(monkeypatch):
    inner = json.dumps(
        {
            "message": "API error (status 402 Payment Required): out of credits",
            "http_status": 402,
        }
    )
    error_event = json.dumps({"type": "error", "message": f"Internal error: {inner}"})
    stderr = f"Error: Internal error: {inner}\n"
    monkeypatch.setattr(
        grok_cli.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(
            args, 1, stdout=error_event, stderr=stderr
        ),
    )
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError) as excinfo:
        engine.generate(_user(), model="grok-4.7")

    message = str(excinfo.value)
    assert "exit 1" in message
    assert "402 Payment Required" in message
    assert "out of credits" in message
    assert not message.endswith("}")


def test_generate_timeout_raises_connection_error(monkeypatch):
    def fake_run(args, **kwargs):
        raise subprocess.TimeoutExpired(args, kwargs.get("timeout", 1))

    monkeypatch.setattr(grok_cli.subprocess, "run", fake_run)
    engine = GrokCliEngine(binary=sys.executable, timeout=3)

    with pytest.raises(EngineConnectionError, match="timed out after 3s"):
        engine.generate(_user(), model="grok-4.7")


def test_generate_empty_response_raises(monkeypatch):
    monkeypatch.setattr(
        grok_cli.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(
            args, 0, stdout="", stderr=""
        ),
    )
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError, match="empty response"):
        engine.generate(_user(), model="grok-4.7")


def test_stream_yields_partial_deltas_ignores_duplicate_final(monkeypatch):
    lines = [
        _event({"type": "system", "model": "grok-4.7"}),
        _event({"type": "thinking", "text": "not output", "timestamp_ms": 1}),
        _assistant("Hel", partial=True),
        _assistant("lo", partial=True),
        _assistant("Hello"),
        _event(
            {
                "type": "result",
                "is_error": False,
                "result": "Hello",
                "usage": {"inputTokens": 10, "outputTokens": 2},
            }
        ),
    ]
    proc = _FakeProcess(lines)
    calls = _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    tokens = _collect_stream(engine, _user())

    assert tokens == ["Hel", "lo"]
    assert engine._last_model == "grok-4.7"
    assert engine._last_stream_usage == {
        "prompt_tokens": 10,
        "completion_tokens": 2,
        "total_tokens": 12,
    }
    assert "--include-partial-messages" in calls["args"]
    assert "stream-json" in calls["args"]
    assert not proc.killed


def test_stream_falls_back_to_final_assistant_without_partials(monkeypatch):
    proc = _FakeProcess(
        [
            _assistant("Full answer"),
            _event({"type": "result", "result": "Full answer", "is_error": False}),
        ]
    )
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    assert _collect_stream(engine, _user()) == ["Full answer"]


def test_stream_falls_back_to_result_event(monkeypatch):
    proc = _FakeProcess(
        [_event({"type": "result", "result": "Only result", "is_error": False})]
    )
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    assert _collect_stream(engine, _user()) == ["Only result"]


def test_stream_error_event_reports_meaningful_message(monkeypatch):
    inner = json.dumps(
        {
            "message": "API error (status 402 Payment Required): out of credits",
            "http_status": 402,
        }
    )
    event = json.dumps({"type": "error", "message": f"Internal error: {inner}"})
    proc = _FakeProcess(
        [_event(json.loads(event))],
        stderr_text=f"Error: Internal error: {inner}\n",
        returncode=1,
    )
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError) as excinfo:
        _collect_stream(engine, _user())

    message = str(excinfo.value)
    assert "402 Payment Required" in message
    assert "out of credits" in message
    assert not message.endswith("}")


def test_stream_nonzero_exit_raises_redacted_error(monkeypatch):
    proc = _FakeProcess(
        [],
        stderr_text="boom with Bearer abcdefghijklmnop\n",
        returncode=1,
    )
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError) as excinfo:
        _collect_stream(engine, _user())

    message = str(excinfo.value)
    assert "exit 1" in message
    assert "abcdefghijklmnop" not in message
    assert "[redacted]" in message


def test_stream_result_error_flag_raises(monkeypatch):
    proc = _FakeProcess(
        [
            _event(
                {
                    "type": "result",
                    "is_error": True,
                    "result": "quota exceeded for sk-secretvalue123456",
                }
            )
        ]
    )
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError) as excinfo:
        _collect_stream(engine, _user())

    message = str(excinfo.value)
    assert "quota exceeded" in message
    assert "sk-secretvalue123456" not in message


def test_stream_timeout_kills_process(monkeypatch):
    proc = _FakeProcess([], eof=False)
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable, timeout=0.05)

    with pytest.raises(EngineConnectionError, match="timed out after 0s"):
        _collect_stream(engine, _user())

    assert proc.killed is True
    assert proc.returncode == -9


def test_stream_empty_response_raises(monkeypatch):
    proc = _FakeProcess([])
    _mock_stream_process(monkeypatch, proc)
    engine = GrokCliEngine(binary=sys.executable)

    with pytest.raises(EngineConnectionError, match="empty response"):
        _collect_stream(engine, _user())
