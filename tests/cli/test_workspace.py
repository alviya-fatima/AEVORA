"""Tests for the AEVORA full-screen terminal workspace."""

from __future__ import annotations

import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from click.testing import CliRunner

from openjarvis.cli.workspace import (
    WORKSPACE_HELP_TEXT,
    WorkspaceController,
    WorkspaceState,
    _format_conversation,
    _sanitize_display,
    _wrap_line,
    run_shell_command,
    workspace,
)


def _wait_for(predicate, timeout: float = 10.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def test_sanitize_display_strips_ansi_and_controls() -> None:
    raw = "\x1b[31mred\x1b[0m\x07 text\r\nline\tend"
    cleaned = _sanitize_display(raw)
    assert cleaned == "red text\nline\tend"


def test_wrap_line_respects_width_and_words() -> None:
    assert _wrap_line("", 10) == [""]
    assert _wrap_line("short", 10) == ["short"]
    wrapped = _wrap_line("one two three four", 8)
    assert wrapped == ["one two", "three", "four"]
    assert all(len(chunk) <= 8 for chunk in wrapped)


def test_format_conversation_adds_role_labels() -> None:
    lines = _format_conversation(
        [("user", "hello", True), ("assistant", "hi there", True)], 40
    )
    assert lines[0] == [("class:label.user", "You")]
    assert lines[1] == [("class:indent", "  "), ("class:text.user", "hello")]
    assert any("AEVORA" in text for line in lines for _style, text in line)
    assert any("hi there" in text for line in lines for _style, text in line)


def test_state_entries_and_tool_lifecycle() -> None:
    state = WorkspaceState()
    state.add_entry("user", "question", follow=True)
    state.add_tool_start("shell_exec({'command': 'ls'})")
    assert state.entries[-1].role == "tool"
    assert state.entries[-1].done is False
    state.finish_tool("ok 0.10s")
    assert state.entries[-1].done is True
    assert state.entries[-1].content.endswith("[ok 0.10s]")


def test_state_confirmation_roundtrip() -> None:
    state = WorkspaceState()
    results: list[bool] = []
    worker = threading.Thread(
        target=lambda: results.append(state.request_confirmation("Run tool?"))
    )
    worker.start()
    assert _wait_for(state.has_pending_confirmation)
    assert state.pending_confirmation == "Run tool?"
    assert state.resolve_confirmation(True)
    worker.join(timeout=2)
    assert results == [True]
    assert not state.has_pending_confirmation()


def test_state_scroll_and_reset() -> None:
    state = WorkspaceState()
    state.add_entry("user", "hello")
    state.scroll_by_page(-1, total_lines=100, height=20)
    assert state.scroll_follow is False
    assert state.scroll_offset == 62
    state.scroll_by_page(1, total_lines=100, height=20)
    assert state.scroll_follow is True
    assert state.scroll_offset == 0
    state.system_prompt = "system"
    state.reset_session("system")
    assert [m.role.value for m in state.history] == ["system"]
    assert state.entries == []


def test_run_shell_command_empty_and_echo() -> None:
    code, text = run_shell_command("   ")
    assert code == 2
    assert "No command" in text
    code, text = run_shell_command("echo workspace-ok")
    assert code == 0
    assert "workspace-ok" in text


def test_workspace_command_requires_terminal() -> None:
    result = CliRunner().invoke(workspace, [])
    assert result.exit_code == 1
    assert "interactive terminal" in result.output


def test_slash_commands_and_cd(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    sub = tmp_path / "sub"
    sub.mkdir()
    ctrl = WorkspaceController()
    ctrl.state.finish_initializing()
    ctrl.state.cwd = str(tmp_path)

    ctrl._handle_submitted("/help")
    assert ctrl.state.entries[-1].content == WORKSPACE_HELP_TEXT

    ctrl._handle_submitted("/runtime")
    assert "Engine: no-engine" in ctrl.state.entries[-1].content

    ctrl._handle_submitted("/model fake-model-1")
    assert ctrl.state.model == "fake-model-1"
    ctrl._handle_submitted("/model")
    assert "Model: fake-model-1" in ctrl.state.entries[-1].content

    ctrl._handle_submitted("/agent")
    assert "Agent: none" in ctrl.state.entries[-1].content
    ctrl._handle_submitted("/tools shell_exec,think")
    assert ctrl.state.tool_names == ["shell_exec", "think"]

    ctrl._handle_submitted("/cd sub")
    assert ctrl.state.cwd == str(sub.resolve())
    ctrl._handle_submitted("/cd does-not-exist")
    assert ctrl.state.entries[-1].role == "error"

    ctrl._handle_submitted("/new")
    assert ctrl.state.entries[-1].role == "system"
    assert "New session started" in ctrl.state.entries[-1].content

    ctrl._handle_submitted("/definitely-unknown")
    assert ctrl.state.entries[-1].role == "error"

    ctrl._app = MagicMock()
    ctrl._handle_submitted("/quit")
    ctrl._app.exit.assert_called_once()


def test_generate_job_without_engine_reports_error() -> None:
    ctrl = WorkspaceController()
    ctrl.state.finish_initializing()
    ctrl.state.model = "fake-model"
    ctrl._engine = None
    ctrl._agent = None
    ctrl.state.history = []
    ctrl._generate_job("hello")
    assert ctrl.state.entries[-1].role == "error"
    assert "No inference engine" in ctrl.state.entries[-1].content
    assert ctrl.state.busy is False


def test_generate_job_direct_engine_and_agent() -> None:
    from openjarvis.core.types import Message, Role

    class FakeEngine:
        def __init__(self) -> None:
            self.calls = []

        def generate(self, messages, model="", **kwargs):
            self.calls.append((list(messages), model, kwargs))
            return {"content": "engine reply"}

    class FakeAgent:
        def __init__(self) -> None:
            self.calls = []

        def run(self, text, context=None):
            self.calls.append((text, context))
            return SimpleNamespace(content="agent reply")

    engine = FakeEngine()
    ctrl = WorkspaceController()
    ctrl.state.finish_initializing()
    ctrl.state.model = "fake-model"
    ctrl.state.history = [Message(role=Role.USER, content="hello")]
    ctrl._engine = engine
    ctrl._agent = None

    ctrl._generate_job("hello")
    assert engine.calls[0][1] == "fake-model"
    assert ctrl.state.entries[-1].role == "assistant"
    assert ctrl.state.entries[-1].content == "engine reply"
    assert ctrl.state.history[-1].role == Role.ASSISTANT
    assert ctrl.state.history[-1].content == "engine reply"

    agent = FakeAgent()
    ctrl._agent = agent
    ctrl.state.history.append(Message(role=Role.USER, content="again"))
    ctrl._generate_job("again")
    assert agent.calls[0][0] == "again"
    assert agent.calls[0][1] is not None
    assert ctrl.state.entries[-1].content == "agent reply"


def test_tool_event_handlers_update_state() -> None:
    ctrl = WorkspaceController()
    ctrl.state.finish_initializing()
    ctrl._on_tool_start(
        SimpleNamespace(
            data={"tool": "shell_exec", "arguments": {"command": "echo hi"}}
        )
    )
    assert ctrl.state.entries[-1].role == "tool"
    assert "shell_exec(" in ctrl.state.entries[-1].content
    ctrl._on_tool_end(
        SimpleNamespace(data={"tool": "shell_exec", "success": True, "latency": 0.5})
    )
    assert ctrl.state.entries[-1].done is True
    assert ctrl.state.entries[-1].content.endswith("[ok 0.50s]")


def test_workspace_ui_smoke_with_pipe_input(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from prompt_toolkit.application import create_app_session
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.output import DummyOutput

    ctrl = WorkspaceController(agent_name="none")

    def fake_initialize() -> None:
        ctrl.state.engine_name = "fake"
        ctrl.state.model = "fake-model"
        ctrl.state.agent_key = "none"
        ctrl.state.add_entry("system", "AEVORA workspace ready.")
        ctrl.state.finish_initializing()
        ctrl.state.set_status("No engine")

    monkeypatch.setattr(ctrl, "_initialize", fake_initialize)
    monkeypatch.setattr(
        "openjarvis.cli.workspace.run_shell_command",
        lambda command, cwd=None, timeout=120.0: (0, "workspace-ok\n"),
    )

    def feed(pipe) -> None:
        try:
            assert _wait_for(lambda: not ctrl.state.initializing)
            pipe.send_text("/help\r")
            assert _wait_for(
                lambda: any(
                    "Workspace commands" in entry.content
                    for entry in ctrl.state.entries
                )
            )
            pipe.send_text("!echo workspace-ok\r")
            assert _wait_for(
                lambda: any(
                    entry.role == "output" and "workspace-ok" in entry.content
                    for entry in ctrl.state.entries
                )
            )
        finally:
            pipe.send_text("/quit\r")

    with create_pipe_input() as pipe:
        with create_app_session(input=pipe, output=DummyOutput()):
            watchdog = threading.Timer(15.0, ctrl._exit_app)
            watchdog.daemon = True
            watchdog.start()
            thread = threading.Thread(target=feed, args=(pipe,), daemon=True)
            thread.start()
            try:
                ctrl.run()
            finally:
                watchdog.cancel()
                thread.join(timeout=2)

    roles = [entry.role for entry in ctrl.state.entries]
    assert "output" in roles
    assert any(
        entry.role == "output" and "workspace-ok" in entry.content
        for entry in ctrl.state.entries
    )
