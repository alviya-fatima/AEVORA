"""OpenCode-style full-screen terminal workspace for AEVORA.

``aevora`` on an interactive terminal opens this workspace directly: a header,
scrollable conversation, a single input line, and a status bar.  Session setup
(engine discovery, model resolution, agent/tool construction) runs in a
background thread after the UI appears, so the workspace is usable immediately.

Inside the workspace:

* plain text is sent to the active agent (tools enabled by default);
* ``!command`` runs a shell command and shows its output;
* ``/help`` lists slash commands (``/model``, ``/agent``, ``/tools``, ``/cd``,
  ``/new``, ``/runtime``, ``/quit``, ...);
* tool confirmations are answered with ``y`` / ``n``.

The classic streaming chat remains available as ``aevora chat``.
"""

from __future__ import annotations

import locale
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

import click

logger = logging.getLogger(__name__)

DEFAULT_WORKSPACE_AGENT = "native_react"

# Tools enabled by default in the workspace.  Missing optional tools are
# skipped silently (their modules fail to import or fail to instantiate).
WORKSPACE_TOOLS: tuple[str, ...] = (
    "shell_exec",
    "file_read",
    "file_write",
    "apply_patch",
    "git_tool",
    "http_request",
    "web_search",
    "calculator",
    "think",
    "code_interpreter",
    "repl",
    "retrieval",
    "memory_manage",
    "skill_manage",
    "user_profile_manage",
    "browser",
)

WORKSPACE_HELP_TEXT = """Workspace commands
  /help                 Show this help
  /new, /clear          Start a new conversation
  /model [id]           Show or switch the active model
  /agent [name]         Show or switch agent (native_react, simple, none)
  /tools [a,b,...]      Show or replace the active tool list
  /cd [path]            Show or change the working directory
  /runtime              Show engine, model, agent, cwd, and tools
  /history              Show conversation size
  /shell <command>      Run a shell command (same as !command)
  /voice                Where to find voice mode
  /gui                  How to launch the desktop GUI
  /init                 How to reconfigure AEVORA
  /quit, /exit, /q      Leave the workspace

Keys
  Enter                 Send the current input
  !command              Run a shell command without sending it to the model
  PgUp / PgDn           Scroll the conversation
  Up / Down             Input history
  Tab                   Complete slash commands and paths
  y / n                 Answer a tool confirmation
  Ctrl+C                Cancel confirmation, clear input, or leave
  Ctrl+Q                Leave the workspace immediately

Workspace is currently in classic single-line input mode. Use 'aevora chat'
for voice mode, the runtime panel, and the classic streaming REPL."""

_ROLE_LABELS = {
    "user": "You",
    "assistant": "AEVORA",
    "system": "system",
    "error": "error",
    "tool": "tool",
    "shell": "shell",
    "output": "output",
}

_ANSI_RE = re.compile(
    r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[@-Z\\-_])"
)
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MAX_ENTRY_CHARS = 60_000
_MAX_ENTRIES = 500
_MAX_SHELL_OUTPUT = 24_000


def _sanitize_display(text: object) -> str:
    """Make arbitrary tool/model/shell text safe for the terminal UI."""
    value = str(text).replace("\r\n", "\n").replace("\r", "\n")
    value = _ANSI_RE.sub("", value)
    value = _CTRL_RE.sub("", value)
    return value


def _one_line(text: object, limit: int = 240) -> str:
    value = " ".join(str(text).split())
    if len(value) > limit:
        return value[: limit - 3] + "..."
    return value


def _wrap_line(line: str, width: int) -> list[str]:
    """Wrap a single logical line to *width* characters."""
    width = max(1, int(width))
    if not line:
        return [""]
    if len(line) <= width:
        return [line]
    chunks: list[str] = []
    remaining = line
    while len(remaining) > width:
        cut = width
        space = remaining.rfind(" ", 0, width + 1)
        if space > 0:
            cut = space
        chunks.append(remaining[:cut])
        remaining = remaining[cut:]
        if space > 0 and remaining.startswith(" "):
            remaining = remaining[1:]
    chunks.append(remaining)
    return chunks or [""]


def _format_tool_arguments(arguments: object) -> str:
    if not arguments:
        return ""
    try:
        import json

        rendered = json.dumps(arguments, ensure_ascii=False, default=str)
    except Exception:
        rendered = str(arguments)
    rendered = " ".join(rendered.split())
    if len(rendered) > 160:
        rendered = rendered[:157] + "..."
    return rendered


def _format_conversation(
    entries: list[tuple[str, str, bool]], width: int
) -> list[list[tuple[str, str]]]:
    """Turn conversation entries into styled, pre-wrapped display lines."""
    lines: list[list[tuple[str, str]]] = []
    usable = max(10, width - 2)
    for role, content, _done in entries:
        label = _ROLE_LABELS.get(role, role)
        lines.append([(f"class:label.{role}", label)])
        raw = _sanitize_display(content)
        raw_lines = raw.split("\n") if raw else [""]
        for raw_line in raw_lines:
            expanded = raw_line.expandtabs(4)
            for chunk in _wrap_line(expanded, usable):
                lines.append(
                    [("class:indent", "  "), (f"class:text.{role}", chunk)]
                )
        lines.append([("", "")])
    return lines


def _decode_subprocess_output(raw: bytes) -> str:
    if not raw:
        return ""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16")
        except UnicodeDecodeError:
            pass
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        encoding = locale.getpreferredencoding(False) or "utf-8"
        return raw.decode(encoding, errors="replace")


def run_shell_command(
    command: str,
    *,
    cwd: str | os.PathLike[str] | None = None,
    timeout: float = 120.0,
) -> tuple[int, str]:
    """Run *command* through the user's shell and return ``(exit_code, text)``."""
    command = (command or "").strip()
    if not command:
        return 2, "No command provided."
    argv: list[str] | str
    shell = False
    executable: str | None = None
    if os.name == "nt":
        shell_exe = (
            os.environ.get("AEVORA_SHELL")
            or shutil.which("pwsh")
            or shutil.which("powershell")
            or shutil.which("powershell.exe")
        )
        if shell_exe:
            argv = [shell_exe, "-NoLogo", "-NoProfile", "-Command", command]
        else:
            argv = command
            shell = True
    else:
        argv = command
        shell = True
        shell_env = os.environ.get("AEVORA_SHELL") or os.environ.get("SHELL")
        if shell_env and Path(shell_env).exists():
            executable = shell_env
    try:
        completed = subprocess.run(
            argv,
            shell=shell,
            executable=executable,
            cwd=str(cwd) if cwd is not None else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return 124, f"Command timed out after {timeout:g}s."
    except Exception as exc:
        return 1, f"Failed to run command: {exc}"
    output = _decode_subprocess_output(completed.stdout or b"")
    stderr = _decode_subprocess_output(completed.stderr or b"")
    if stderr:
        if output and not output.endswith("\n"):
            output += "\n"
        output += stderr
    return int(completed.returncode), output


@dataclass
class WorkspaceEntry:
    role: str
    content: str
    done: bool = True


@dataclass
class WorkspaceState:
    """Thread-safe state shared between the UI thread and worker threads."""

    lock: threading.RLock = field(default_factory=threading.RLock)
    entries: list[WorkspaceEntry] = field(default_factory=list)
    history: list[Any] = field(default_factory=list)
    system_prompt: str = ""
    engine_name: str = ""
    model: str = ""
    agent_key: str = "none"
    tool_names: list[str] = field(default_factory=list)
    cwd: str = field(default_factory=os.getcwd)
    status_text: str = "Starting workspace..."
    busy: bool = False
    initializing: bool = True
    version: int = 0
    scroll_follow: bool = True
    scroll_offset: int = 0
    pending_confirmation: Optional[str] = None
    confirmation_answer: bool = False
    _confirmation_event: Optional[threading.Event] = None
    _on_change: Optional[Callable[[], None]] = None

    def set_on_change(self, callback: Optional[Callable[[], None]]) -> None:
        with self.lock:
            self._on_change = callback

    def _notify(self) -> None:
        callback = self._on_change
        if callback is not None:
            try:
                callback()
            except Exception:
                pass

    def _touch(self) -> None:
        self.version += 1

    def add_entry(self, role: str, content: str, *, follow: bool = False) -> int:
        text = str(content)
        if len(text) > _MAX_ENTRY_CHARS:
            text = text[:_MAX_ENTRY_CHARS] + "\n... (truncated)"
        with self.lock:
            self.entries.append(WorkspaceEntry(role=role, content=text))
            if len(self.entries) > _MAX_ENTRIES:
                self.entries = self.entries[-_MAX_ENTRIES:]
            if follow:
                self.scroll_follow = True
                self.scroll_offset = 0
            self._touch()
        self._notify()
        return len(self.entries) - 1

    def add_tool_start(self, summary: str) -> int:
        with self.lock:
            self.entries.append(
                WorkspaceEntry(role="tool", content=summary, done=False)
            )
            if len(self.entries) > _MAX_ENTRIES:
                self.entries = self.entries[-_MAX_ENTRIES:]
            self._touch()
        self._notify()
        return len(self.entries) - 1

    def finish_tool(self, suffix: str) -> None:
        with self.lock:
            for entry in reversed(self.entries):
                if entry.role == "tool" and not entry.done:
                    entry.content = f"{entry.content}  [{suffix}]"
                    entry.done = True
                    break
            self._touch()
        self._notify()

    def set_status(self, text: str) -> None:
        with self.lock:
            self.status_text = text
            self._touch()
        self._notify()

    def set_busy(self, busy: bool) -> None:
        with self.lock:
            self.busy = bool(busy)
            self._touch()
        self._notify()

    def finish_initializing(self) -> None:
        with self.lock:
            self.initializing = False
            self._touch()
        self._notify()

    def snapshot_entries(self) -> tuple[int, list[tuple[str, str, bool]]]:
        with self.lock:
            return self.version, [
                (entry.role, entry.content, entry.done) for entry in self.entries
            ]

    def scroll_by_page(self, direction: int, total_lines: int, height: int) -> None:
        """Scroll the conversation by one page (-1 up, +1 down)."""
        max_start = max(0, int(total_lines) - max(1, int(height)))
        page = max(1, int(height) - 2)
        with self.lock:
            current = max_start if self.scroll_follow else self.scroll_offset
            current = min(max(0, current), max_start)
            if direction < 0:
                new_start = max(0, current - page)
                if new_start >= max_start:
                    self.scroll_follow = True
                    self.scroll_offset = 0
                else:
                    self.scroll_follow = False
                    self.scroll_offset = new_start
            else:
                new_start = min(max_start, current + page)
                if new_start >= max_start:
                    self.scroll_follow = True
                    self.scroll_offset = 0
                else:
                    self.scroll_follow = False
                    self.scroll_offset = new_start
            self._touch()
        self._notify()

    def scroll_to_bottom(self) -> None:
        with self.lock:
            self.scroll_follow = True
            self.scroll_offset = 0
        self._notify()

    def has_pending_confirmation(self) -> bool:
        with self.lock:
            return self._confirmation_event is not None

    def request_confirmation(self, prompt: str, timeout: float = 600.0) -> bool:
        event = threading.Event()
        with self.lock:
            self.pending_confirmation = prompt
            self.confirmation_answer = False
            self._confirmation_event = event
            self.status_text = "Confirmation required: press y to allow or n to deny"
            self._touch()
        self._notify()
        try:
            answered = event.wait(timeout=timeout)
        finally:
            with self.lock:
                self.pending_confirmation = None
                self._confirmation_event = None
                self._touch()
            self._notify()
        return bool(answered and self.confirmation_answer)

    def resolve_confirmation(self, accept: bool) -> bool:
        with self.lock:
            event = self._confirmation_event
            if event is None:
                return False
            self.confirmation_answer = bool(accept)
            event.set()
            return True

    def reset_session(self, system_prompt: str) -> None:
        from openjarvis.core.types import Message, Role

        with self.lock:
            self.history = (
                [Message(role=Role.SYSTEM, content=system_prompt)]
                if system_prompt
                else []
            )
            self.entries = []
            self.scroll_follow = True
            self.scroll_offset = 0
            self._touch()
        self._notify()


class WorkspaceController:
    """Owns the prompt_toolkit UI and the workspace worker threads."""

    def __init__(
        self,
        *,
        engine_key: Optional[str] = None,
        model_name: Optional[str] = None,
        agent_name: Optional[str] = None,
        tools: Optional[str] = None,
        system_prompt: Optional[str] = None,
    ) -> None:
        self.state = WorkspaceState()
        self._engine_key = engine_key
        self._model_name = model_name
        self._agent_name = agent_name
        self._tools_option = tools
        self._custom_system_prompt = system_prompt

        self._config: Any = None
        self._bus: Any = None
        self._engine: Any = None
        self._engine_name: str = ""
        self._security: Any = None
        self._agent: Any = None
        self._mcp_clients: list[Any] = []

        self._app: Any = None
        self._input_buffer: Any = None
        self._conversation_window: Any = None
        self._format_cache_key: Optional[tuple[int, int]] = None
        self._format_cache_lines: list[list[tuple[str, str]]] = []
        self._conv_total = 0
        self._conv_height = 1

    # -- lifecycle ---------------------------------------------------------

    def run(self) -> None:
        """Build and run the full-screen prompt_toolkit application."""
        self._build_ui()
        self.state.set_on_change(self._notify)

        def _pre_run() -> None:
            thread = threading.Thread(
                target=self._initialize,
                name="aevora-workspace-init",
                daemon=True,
            )
            thread.start()

        try:
            self._app.run(pre_run=_pre_run)
        finally:
            self.state.resolve_confirmation(False)
            self._close_mcp_clients()

    def _notify(self) -> None:
        app = self._app
        if app is None:
            return
        try:
            loop = app.loop
            if loop is not None and loop.is_running():
                loop.call_soon_threadsafe(app.invalidate)
            else:
                app.invalidate()
        except Exception:
            pass

    def _exit_app(self) -> None:
        self.state.resolve_confirmation(False)
        app = self._app
        if app is not None:
            try:
                app.exit()
            except Exception:
                pass

    def _close_mcp_clients(self) -> None:
        while self._mcp_clients:
            client = self._mcp_clients.pop()
            try:
                client.close()
            except Exception:
                pass

    # -- UI construction ---------------------------------------------------

    def _build_ui(self) -> None:
        from prompt_toolkit.application import Application
        from prompt_toolkit.buffer import Buffer
        from prompt_toolkit.completion import (
            Completer,
            PathCompleter,
            WordCompleter,
        )
        from prompt_toolkit.filters import Condition
        from prompt_toolkit.history import InMemoryHistory
        from prompt_toolkit.key_binding import KeyBindings
        from prompt_toolkit.layout import (
            BufferControl,
            FloatContainer,
            FormattedTextControl,
            HSplit,
            Layout,
            Window,
        )
        from prompt_toolkit.layout.containers import Float
        from prompt_toolkit.layout.menus import CompletionsMenu
        from prompt_toolkit.styles import Style

        class _MergedCompleter(Completer):
            def __init__(self) -> None:
                self._word = WordCompleter(
                    self._words(),
                    ignore_case=True,
                    match_middle=False,
                )
                self._path = PathCompleter(expanduser=True)

            @staticmethod
            def _words() -> list[str]:
                return [
                    "/help",
                    "/new",
                    "/clear",
                    "/model",
                    "/agent",
                    "/tools",
                    "/cd",
                    "/runtime",
                    "/history",
                    "/shell",
                    "/voice",
                    "/gui",
                    "/init",
                    "/quit",
                    "/exit",
                ]

            def get_completions(self, document: Any, complete_event: Any) -> Any:
                text = document.text_before_cursor
                if text.startswith("/"):
                    yield from self._word.get_completions(document, complete_event)
                else:
                    yield from self._path.get_completions(
                        document, complete_event
                    )

        self._completer = _MergedCompleter()

        style = Style.from_dict(
            {
                "header": "bg:#0b1220 #cbd5e1",
                "header.brand": "bg:#0b1220 #2dd4bf bold",
                "header.dim": "bg:#0b1220 #64748b",
                "conversation": "bg:#020617 #e2e8f0",
                "indent": "bg:#020617",
                "label.user": "bold #38bdf8",
                "label.assistant": "bold #2dd4bf",
                "label.system": "#64748b italic",
                "label.error": "bold #f87171",
                "label.tool": "#fbbf24",
                "label.shell": "bold #38bdf8",
                "label.output": "#94a3b8",
                "text.user": "#e2e8f0",
                "text.assistant": "#e2e8f0",
                "text.system": "#94a3b8 italic",
                "text.error": "#f87171",
                "text.tool": "#fbbf24",
                "text.shell": "#e2e8f0",
                "text.output": "#94a3b8",
                "input": "bg:#0f172a #f8fafc",
                "prompt": "bg:#0f172a #2dd4bf bold",
                "status": "bg:#1e293b #94a3b8",
                "status.ready": "bg:#1e293b #34d399 bold",
                "status.busy": "bg:#1e293b #fbbf24 bold",
                "status.confirm": "bg:#1e293b #f87171 bold",
            }
        )

        kb = KeyBindings()
        confirm_active = Condition(
            lambda: self.state.has_pending_confirmation()
        )

        @kb.add("y", filter=confirm_active, eager=True)
        def _confirm_yes(event: Any) -> None:
            self.state.resolve_confirmation(True)

        @kb.add("n", filter=confirm_active, eager=True)
        def _confirm_no(event: Any) -> None:
            self.state.resolve_confirmation(False)

        @kb.add("escape", filter=confirm_active, eager=True)
        def _confirm_escape(event: Any) -> None:
            self.state.resolve_confirmation(False)

        @kb.add("c-q")
        def _quit(event: Any) -> None:
            self._exit_app()

        @kb.add("c-c")
        def _interrupt(event: Any) -> None:
            if self.state.has_pending_confirmation():
                self.state.resolve_confirmation(False)
                return
            buffer = event.current_buffer
            if self.state.initializing or self.state.busy:
                self.state.add_entry(
                    "system",
                    "Request still running. Wait for it, or press Ctrl+Q to quit.",
                )
                return
            if buffer is not None and buffer.text:
                buffer.reset()
                self.state.set_status("Input cleared")
                return
            self._exit_app()

        @kb.add("c-d")
        def _eof(event: Any) -> None:
            buffer = event.current_buffer
            if buffer is not None and buffer.text:
                return
            if self.state.has_pending_confirmation():
                self.state.resolve_confirmation(False)
                return
            if self.state.initializing or self.state.busy:
                self.state.add_entry(
                    "system",
                    "Request still running. Wait for it, or press Ctrl+Q to quit.",
                )
                return
            self._exit_app()

        @kb.add("pageup", filter=~confirm_active)
        def _page_up(event: Any) -> None:
            self.state.scroll_by_page(
                -1, self._conv_total, self._conv_height
            )

        @kb.add("pagedown", filter=~confirm_active)
        def _page_down(event: Any) -> None:
            self.state.scroll_by_page(
                1, self._conv_total, self._conv_height
            )

        self._input_buffer = Buffer(
            name="workspace-input",
            multiline=False,
            history=InMemoryHistory(),
            completer=self._completer,
            complete_while_typing=False,
            accept_handler=self._accept_input,
        )

        header = Window(
            content=FormattedTextControl(self._render_header, show_cursor=False),
            height=2,
            style="class:header",
            dont_extend_height=True,
        )
        self._conversation_window = Window(
            content=FormattedTextControl(
                self._render_conversation, show_cursor=False
            ),
            style="class:conversation",
            wrap_lines=False,
            always_hide_cursor=True,
        )
        input_window = Window(
            content=BufferControl(
                buffer=self._input_buffer,
                input_processors=[],
                focusable=True,
            ),
            height=1,
            style="class:input",
            get_line_prefix=self._input_prefix,
        )
        status_bar = Window(
            content=FormattedTextControl(self._render_status, show_cursor=False),
            height=1,
            style="class:status",
            dont_extend_height=True,
        )
        root = FloatContainer(
            content=HSplit(
                [header, self._conversation_window, input_window, status_bar]
            ),
            floats=[
                Float(
                    xcursor=True,
                    ycursor=True,
                    content=CompletionsMenu(max_height=8),
                )
            ],
        )
        layout = Layout(root, focused_element=input_window)
        self._app = Application(
            layout=layout,
            key_bindings=kb,
            style=style,
            full_screen=True,
            mouse_support=False,
        )

    # -- rendering ---------------------------------------------------------

    def _render_header(self) -> list[tuple[str, str]]:
        with self.state.lock:
            engine = self.state.engine_name or "no-engine"
            model = self.state.model or "(no model)"
            agent = self.state.agent_key or "direct"
            cwd = self.state.cwd
            initializing = self.state.initializing
        line2 = f" cwd: {cwd}"
        if initializing:
            line2 += "   [starting...]"
        return [
            ("class:header.brand", " AEVORA"),
            ("class:header", " // workspace   "),
            ("class:header.dim", "engine="),
            ("class:header", f"{engine}  "),
            ("class:header.dim", "model="),
            ("class:header", f"{model}  "),
            ("class:header.dim", "agent="),
            ("class:header", f"{agent}"),
            ("", "\n"),
            ("class:header.dim", line2),
        ]

    def _render_status(self) -> list[tuple[str, str]]:
        with self.state.lock:
            status = self.state.status_text
            busy = self.state.busy or self.state.initializing
            confirming = self.state._confirmation_event is not None
        if confirming:
            style = "class:status.confirm"
            hint = "  y allow / n deny"
        elif busy:
            style = "class:status.busy"
            hint = "  Ctrl+Q quit"
        else:
            style = "class:status.ready"
            hint = "  /help  !cmd  PgUp/PgDn  Ctrl+Q quit"
        return [(style, f" {status} "), ("class:status", hint)]

    def _render_conversation(self) -> list[tuple[str, str]]:
        try:
            from prompt_toolkit.application.current import get_app

            size = get_app().output.get_size()
            rows, columns = int(size.rows), int(size.columns)
        except Exception:
            size = shutil.get_terminal_size((100, 30))
            rows, columns = int(size.lines), int(size.columns)
        view_height = max(1, rows - 4)
        width = max(20, columns - 1)

        version, entries = self.state.snapshot_entries()
        cache_key = (version, width)
        if self._format_cache_key != cache_key:
            self._format_cache_lines = _format_conversation(entries, width)
            self._format_cache_key = cache_key
        lines = self._format_cache_lines
        total = len(lines)
        self._conv_total = total
        self._conv_height = view_height
        max_start = max(0, total - view_height)
        with self.state.lock:
            follow = self.state.scroll_follow
            offset = self.state.scroll_offset
        start = max_start if follow else min(max(0, offset), max_start)
        visible = lines[start : start + view_height]
        if not visible:
            visible = [
                [("class:text.system", "Starting AEVORA workspace...")]
            ]
        fragments: list[tuple[str, str]] = []
        for index, line in enumerate(visible):
            fragments.extend(line)
            if index < len(visible) - 1:
                fragments.append(("", "\n"))
        return fragments

    # -- input handling ----------------------------------------------------

    def _input_prefix(self, line_number: int, wrap_count: int) -> list[tuple[str, str]]:
        return [("class:prompt", "> ")]

    def _accept_input(self, buffer: Any) -> bool:
        text = buffer.text.strip()
        if not text:
            return False
        first = text.split(maxsplit=1)[0].lower() if text.startswith("/") else ""
        quick = {"/help", "/quit", "/exit", "/q", "/runtime", "/history"}
        if self.state.initializing:
            if first in {"/help", "/quit", "/exit", "/q"} or text.startswith("!"):
                self._handle_submitted(text)
                return False
            self.state.add_entry(
                "system",
                "Workspace is still starting. Try again in a moment.",
            )
            return True
        if self.state.has_pending_confirmation():
            self.state.add_entry(
                "system",
                "Answer the confirmation first: press y to allow or n to deny.",
            )
            return True
        if self.state.busy:
            if first in quick:
                self._handle_submitted(text)
                return False
            self.state.add_entry(
                "system",
                "Still working on the previous request. Wait for it to finish, "
                "or press Ctrl+Q to quit.",
            )
            return True
        self._handle_submitted(text)
        return False

    def _handle_submitted(self, text: str) -> None:
        if text.startswith("!") and len(text) > 1:
            command = text[1:].strip()
            if command:
                self._start_shell_job(command)
            return
        if text == "!":
            self.state.add_entry("system", "Usage: !command")
            return
        if text.startswith("/"):
            self._handle_slash(text)
            return
        self._start_chat_job(text)

    def _handle_slash(self, text: str) -> None:
        parts = text.split(maxsplit=1)
        cmd = parts[0].lower()
        arg = parts[1].strip() if len(parts) > 1 else ""

        if cmd in ("/quit", "/exit", "/q"):
            self._exit_app()
            return
        if cmd == "/help":
            self.state.add_entry("system", WORKSPACE_HELP_TEXT)
            return
        if cmd in ("/new", "/clear"):
            if self.state.busy or self.state.initializing:
                self.state.add_entry(
                    "system", "Wait for the current request to finish first."
                )
                return
            with self.state.lock:
                system_prompt = self.state.system_prompt
            self.state.reset_session(system_prompt)
            self.state.add_entry(
                "system",
                "New session started. Ask anything, or type /help.",
            )
            self.state.set_status(
                "Ready" if self._engine is not None else "No engine"
            )
            return
        if cmd == "/model":
            self._slash_model(arg)
            return
        if cmd == "/agent":
            self._slash_agent(arg)
            return
        if cmd == "/tools":
            self._slash_tools(arg)
            return
        if cmd == "/cd":
            self._slash_cd(arg)
            return
        if cmd == "/runtime":
            self._slash_runtime()
            return
        if cmd == "/history":
            self._slash_history()
            return
        if cmd == "/shell":
            if not arg:
                self.state.add_entry("system", "Usage: /shell <command>")
                return
            if self.state.busy or self.state.initializing:
                self.state.add_entry(
                    "system", "Wait for the current request to finish first."
                )
                return
            self._start_shell_job(arg)
            return
        if cmd == "/voice":
            self.state.add_entry(
                "system",
                "Voice mode is available in the classic chat: "
                "`aevora chat --voice`.",
            )
            return
        if cmd == "/gui":
            self.state.add_entry(
                "system",
                "Run `aevora gui` in another terminal to launch the desktop GUI.",
            )
            return
        if cmd == "/init":
            self.state.add_entry(
                "system",
                "Exit with /quit, then run `aevora init` to reconfigure.",
            )
            return
        self.state.add_entry(
            "error", f"Unknown command: {cmd}. Type /help for available commands."
        )

    def _slash_model(self, arg: str) -> None:
        if self.state.busy or self.state.initializing:
            self.state.add_entry(
                "system", "Wait for the current request to finish first."
            )
            return
        if not arg:
            with self.state.lock:
                model = self.state.model or "(none)"
                engine = self.state.engine_name or "no-engine"
            self.state.add_entry(
                "system",
                f"Model: {model}\nEngine: {engine}\n"
                "Use /model <id> to switch.",
            )
            return
        try:
            from openjarvis.cli._model_switch import sanitize_model_id

            new_model = sanitize_model_id(arg)
        except Exception:
            new_model = arg.strip()
        if not new_model:
            self.state.add_entry("error", "Invalid model id.")
            return
        with self.state.lock:
            self.state.model = new_model
            self.state._touch()
            agent = self._agent
        if agent is not None:
            try:
                agent._model = new_model
            except Exception:
                pass
        self.state.add_entry("system", f"Model set to {new_model}.")
        self.state.set_status("Ready" if self._engine is not None else "No engine")

    def _slash_agent(self, arg: str) -> None:
        if self.state.busy or self.state.initializing:
            self.state.add_entry(
                "system", "Wait for the current request to finish first."
            )
            return
        with self.state.lock:
            current = self.state.agent_key or "none"
            tool_names = list(self.state.tool_names)
        if not arg:
            self.state.add_entry(
                "system",
                f"Agent: {current}\nTools: {', '.join(tool_names) or '(none)'}\n"
                "Use /agent <name> (e.g. native_react, simple, none).",
            )
            return
        target = arg.split()[0].strip()
        if target.lower() in ("none", "off", "direct"):
            with self.state.lock:
                self._agent = None
                self.state.agent_key = "none"
                self.state._touch()
            self.state.add_entry(
                "system",
                "Switched to direct engine mode (tools disabled).",
            )
            self.state.set_status(
                "Ready" if self._engine is not None else "No engine"
            )
            return
        if self._engine is None:
            self.state.add_entry(
                "error", "No inference engine is available to run an agent."
            )
            return
        self.state.set_busy(True)
        self.state.set_status(f"Switching to agent '{target}'...")
        thread = threading.Thread(
            target=self._switch_agent_job,
            args=(target,),
            name="aevora-workspace-agent",
            daemon=True,
        )
        thread.start()

    def _switch_agent_job(self, target: str) -> None:
        try:
            with self.state.lock:
                model = self.state.model
            agent = self._build_agent(target, model)
            with self.state.lock:
                old_agent = self._agent
                self._agent = agent
                self.state.agent_key = target
                self.state._touch()
            _ = old_agent
            with self.state.lock:
                tools = list(self.state.tool_names)
            self.state.add_entry(
                "system",
                f"Agent set to {target} (tools: {', '.join(tools) or 'none'}).",
            )
        except Exception as exc:
            logger.debug("Failed to switch agent", exc_info=True)
            self.state.add_entry(
                "error",
                f"Could not switch agent to '{target}': {exc}",
            )
        finally:
            self.state.set_busy(False)
            self.state.set_status(
                "Ready" if self._engine is not None else "No engine"
            )

    def _slash_tools(self, arg: str) -> None:
        if self.state.busy or self.state.initializing:
            self.state.add_entry(
                "system", "Wait for the current request to finish first."
            )
            return
        with self.state.lock:
            current = list(self.state.tool_names)
            agent_key = self.state.agent_key or "none"
        if not arg:
            self.state.add_entry(
                "system",
                "Tools: " + (", ".join(current) or "(none)") + "\n"
                "Use /tools name1,name2,... to replace the list.",
            )
            return
        new_names = [part.strip() for part in arg.split(",") if part.strip()]
        if not new_names:
            self.state.add_entry("error", "No tool names provided.")
            return
        if agent_key.lower() in ("none", "off", "direct"):
            with self.state.lock:
                self.state.tool_names = new_names
                self.state._touch()
            self.state.add_entry(
                "system",
                "Tools updated. Switch to a tool-capable agent with "
                "/agent native_react to use them.",
            )
            return
        if self._engine is None:
            self.state.add_entry(
                "error", "No inference engine is available to run an agent."
            )
            return
        self.state.set_busy(True)
        self.state.set_status("Updating tools...")
        thread = threading.Thread(
            target=self._switch_tools_job,
            args=(agent_key, new_names),
            name="aevora-workspace-tools",
            daemon=True,
        )
        thread.start()

    def _switch_tools_job(self, agent_key: str, new_names: list[str]) -> None:
        with self.state.lock:
            old_names = list(self.state.tool_names)
            model = self.state.model
            self.state.tool_names = list(new_names)
        try:
            agent = self._build_agent(agent_key, model)
            with self.state.lock:
                self._agent = agent
                self.state._touch()
            self.state.add_entry(
                "system",
                "Tools set to: " + ", ".join(new_names) + ".",
            )
        except Exception as exc:
            logger.debug("Failed to update tools", exc_info=True)
            with self.state.lock:
                self.state.tool_names = old_names
                self.state._touch()
            self.state.add_entry(
                "error", f"Could not update tools: {exc}"
            )
        finally:
            self.state.set_busy(False)
            self.state.set_status(
                "Ready" if self._engine is not None else "No engine"
            )

    def _slash_cd(self, arg: str) -> None:
        if self.state.busy or self.state.initializing:
            self.state.add_entry(
                "system", "Wait for the current request to finish first."
            )
            return
        if not arg:
            with self.state.lock:
                cwd = self.state.cwd
            self.state.add_entry("system", f"Working directory: {cwd}")
            return
        raw = arg.strip().strip('"').strip("'")
        target = Path(raw).expanduser()
        if not target.is_absolute():
            with self.state.lock:
                target = Path(self.state.cwd) / target
        try:
            resolved = target.resolve()
            if not resolved.is_dir():
                self.state.add_entry(
                    "error", f"Not a directory: {resolved}"
                )
                return
            os.chdir(resolved)
        except OSError as exc:
            self.state.add_entry("error", f"Could not change directory: {exc}")
            return
        with self.state.lock:
            self.state.cwd = str(resolved)
            self.state._touch()
        self.state.add_entry("system", f"Working directory: {resolved}")

    def _slash_runtime(self) -> None:
        with self.state.lock:
            engine = self.state.engine_name or "no-engine"
            model = self.state.model or "(none)"
            agent = self.state.agent_key or "direct"
            cwd = self.state.cwd
            tools = list(self.state.tool_names)
        self.state.add_entry(
            "system",
            f"Engine: {engine}\nModel: {model}\nAgent: {agent}\n"
            f"CWD: {cwd}\nTools: {', '.join(tools) or '(none)'}",
        )

    def _slash_history(self) -> None:
        with self.state.lock:
            entries = len(self.state.entries)
            messages = len(self.state.history)
        self.state.add_entry(
            "system",
            f"Conversation: {entries} transcript entries, {messages} messages. "
            "Use PgUp/PgDn to scroll, /new to clear.",
        )

    # -- jobs --------------------------------------------------------------

    def _start_chat_job(self, text: str) -> None:
        from openjarvis.core.types import Message, Role

        with self.state.lock:
            self.state.history.append(Message(role=Role.USER, content=text))
            self.state._touch()
        self.state.add_entry("user", text, follow=True)
        self.state.set_busy(True)
        self.state.set_status("Thinking...")
        thread = threading.Thread(
            target=self._generate_job,
            args=(text,),
            name="aevora-workspace-generate",
            daemon=True,
        )
        thread.start()

    def _generate_job(self, user_text: str) -> None:
        try:
            with self.state.lock:
                engine = self._engine
                agent = self._agent
                model = self.state.model
                history = list(self.state.history)
                system_prompt = self.state.system_prompt
            if engine is None:
                self.state.add_entry(
                    "error",
                    "No inference engine is available. Run `aevora init` or "
                    "start your engine, then reopen the workspace. "
                    "!command and /help still work.",
                )
                return
            if not model:
                self.state.add_entry(
                    "error",
                    "No model is selected. Use /model <id> to choose one "
                    "or exit and run `aevora init`.",
                )
                return
            from openjarvis.core.types import Message, Role

            content = ""
            if agent is not None:
                from openjarvis.agents._stubs import AgentContext

                agent_context = AgentContext()
                for msg in history[:-1]:
                    if msg.role != Role.SYSTEM:
                        agent_context.conversation.add(msg)
                response = agent.run(user_text, context=agent_context)
                content = (
                    response.content
                    if hasattr(response, "content")
                    else str(response)
                )
            else:
                result = engine.generate(history, model=model)
                content = (
                    result.get("content", "")
                    if isinstance(result, dict)
                    else str(result)
                )
            content = str(content or "").strip() or "(empty response)"
            with self.state.lock:
                self.state.history.append(
                    Message(role=Role.ASSISTANT, content=content)
                )
                self.state._touch()
            self.state.add_entry("assistant", content)
            _ = system_prompt
        except Exception as exc:
            logger.debug("Workspace generation failed", exc_info=True)
            self.state.add_entry("error", f"{type(exc).__name__}: {exc}")
        finally:
            self.state.set_busy(False)
            self.state.set_status(
                "Ready" if self._engine is not None else "No engine"
            )

    def _start_shell_job(self, command: str) -> None:
        self.state.add_entry("shell", f"!{command}", follow=True)
        self.state.set_busy(True)
        self.state.set_status("Running shell command...")
        thread = threading.Thread(
            target=self._shell_job,
            args=(command,),
            name="aevora-workspace-shell",
            daemon=True,
        )
        thread.start()

    def _shell_job(self, command: str) -> None:
        try:
            with self.state.lock:
                cwd = self.state.cwd
            code, output = run_shell_command(command, cwd=cwd)
            text = _sanitize_display(output).rstrip()
            if len(text) > _MAX_SHELL_OUTPUT:
                text = text[:_MAX_SHELL_OUTPUT] + "\n... (output truncated)"
            if code != 0:
                suffix = f"[exit code {code}]"
                text = f"{text}\n{suffix}" if text else suffix
            if not text:
                text = "(no output)"
            self.state.add_entry("output", text)
        except Exception as exc:
            self.state.add_entry("error", f"Shell command failed: {exc}")
        finally:
            self.state.set_busy(False)
            if self.state.initializing:
                self.state.set_status("Starting workspace...")
            else:
                self.state.set_status(
                    "Ready" if self._engine is not None else "No engine"
                )

    # -- session initialization / agent wiring -----------------------------

    def _initialize(self) -> None:
        state = self.state
        try:
            state.set_status("Starting workspace...")
            from openjarvis.core.config import load_config
            from openjarvis.core.events import EventBus

            config = load_config()
            bus = EventBus(record_history=False)
            self._config = config
            self._bus = bus
            self._subscribe_tool_events(bus)

            system_prompt = self._custom_system_prompt or self._build_system_prompt(
                config
            )
            with state.lock:
                state.system_prompt = system_prompt
                state.history = []
                if system_prompt:
                    from openjarvis.core.types import Message, Role

                    state.history = [
                        Message(role=Role.SYSTEM, content=system_prompt)
                    ]
                state._touch()

            from openjarvis.engine import get_engine
            from openjarvis.intelligence import register_builtin_models

            register_builtin_models()
            resolved = get_engine(config, self._engine_key)
            if resolved is None:
                with state.lock:
                    state.engine_name = ""
                    state.model = self._model_name or ""
                    state.agent_key = "none"
                    state._touch()
                state.add_entry(
                    "system",
                    "AEVORA workspace is open, but no inference engine is "
                    "available. Run `aevora init` or start your engine, then "
                    "reopen the workspace. You can still use !command and /help.",
                )
                state.set_status("No engine")
                return

            engine_name, engine = resolved
            security = None
            if getattr(getattr(config, "security", None), "enabled", False):
                try:
                    from openjarvis.security import setup_security

                    security = setup_security(config, engine, bus)
                    engine = security.engine
                except Exception as exc:
                    logger.debug("Security setup failed", exc_info=True)
                    state.add_entry(
                        "system",
                        f"Security guardrails unavailable: {exc}",
                    )
            self._engine = engine
            self._engine_name = engine_name
            self._security = security

            model = ""
            try:
                from openjarvis.cli._model_switch import resolve_chat_cli_model

                model = resolve_chat_cli_model(
                    console=None,
                    config=config,
                    engine=engine,
                    engine_name=engine_name,
                    cli_model=self._model_name,
                    chat_variant="chat",
                )
            except Exception:
                logger.debug("Model resolution failed", exc_info=True)
                model = (self._model_name or "").strip()
            from openjarvis.cli._tool_names import resolve_tool_names

            agent_key = (
                self._agent_name
                if self._agent_name is not None
                else DEFAULT_WORKSPACE_AGENT
            )
            tool_names = resolve_tool_names(
                self._tools_option,
                getattr(config.tools, "enabled", None),
                WORKSPACE_TOOLS,
            )
            with state.lock:
                state.engine_name = engine_name
                state.model = model
                state.agent_key = agent_key
                state.tool_names = list(tool_names)
                state._touch()

            agent_error: Exception | None = None
            if agent_key.lower() in ("none", "off", "direct"):
                with state.lock:
                    state.agent_key = "none"
                    state._touch()
                self._agent = None
            else:
                try:
                    self._agent = self._build_agent(agent_key, model)
                except Exception as exc:
                    logger.debug("Agent setup failed", exc_info=True)
                    agent_error = exc
                    self._agent = None
                    with state.lock:
                        state.agent_key = "none"
                        state._touch()

            state.add_entry(
                "system",
                "AEVORA workspace ready. Ask anything, run !command in your "
                "shell, or type /help for commands.",
            )
            if agent_error is not None:
                state.add_entry(
                    "error",
                    f"Agent '{agent_key}' unavailable; using direct engine: "
                    f"{agent_error}",
                )
            if not model:
                state.add_entry(
                    "system",
                    "No model selected yet. Use /model <id> to choose one.",
                )
            state.set_status("Ready" if model else "No model")
        except Exception as exc:
            logger.debug("Workspace initialization failed", exc_info=True)
            state.add_entry(
                "error", f"Workspace startup failed: {type(exc).__name__}: {exc}"
            )
            state.set_status("Startup failed")
        finally:
            state.finish_initializing()

    def _build_system_prompt(self, config: Any) -> str:
        try:
            from openjarvis.prompt.builder import SystemPromptBuilder

            builder = SystemPromptBuilder(
                agent_template=config.agent.default_system_prompt or "",
                memory_files_config=config.memory_files,
                system_prompt_config=config.system_prompt,
            )
            return builder.build()
        except Exception:
            logger.debug("System prompt build failed", exc_info=True)
            return getattr(config.agent, "default_system_prompt", "") or ""

    def _subscribe_tool_events(self, bus: Any) -> None:
        try:
            from openjarvis.core.events import EventType

            bus.subscribe(EventType.TOOL_CALL_START, self._on_tool_start)
            bus.subscribe(EventType.TOOL_CALL_END, self._on_tool_end)
            bus.subscribe(EventType.AGENT_TURN_END, self._on_agent_turn_end)
        except Exception:
            logger.debug("Could not subscribe to workspace events", exc_info=True)

    def _on_tool_start(self, event: Any) -> None:
        data = getattr(event, "data", {}) or {}
        tool_name = str(data.get("tool") or "tool")
        preview = _format_tool_arguments(data.get("arguments"))
        summary = f"{tool_name}({preview})" if preview else tool_name
        self.state.add_tool_start(summary)
        self.state.set_status(f"Running {tool_name}...")

    def _on_tool_end(self, event: Any) -> None:
        data = getattr(event, "data", {}) or {}
        success = bool(data.get("success"))
        try:
            latency = float(data.get("latency") or 0.0)
        except (TypeError, ValueError):
            latency = 0.0
        result = "ok" if success else "failed"
        self.state.finish_tool(f"{result} {latency:.2f}s")
        self.state.set_status("Working...")

    def _on_agent_turn_end(self, event: Any) -> None:
        with self.state.lock:
            busy = self.state.busy
        if busy:
            self.state.set_status("Working...")

    def _build_agent(self, agent_key: str, model: str) -> Any:
        if self._engine is None:
            raise RuntimeError("No inference engine available")
        import inspect

        import openjarvis.agents  # noqa: F401 - trigger registration
        from openjarvis.core.registry import AgentRegistry

        if not AgentRegistry.contains(agent_key):
            raise ValueError(
                f"Unknown agent '{agent_key}'. Try native_react, simple, or none."
            )
        agent_cls = AgentRegistry.get(agent_key)
        config = self._config
        kwargs: dict[str, Any] = {"bus": self._bus}
        if getattr(agent_cls, "accepts_tools", False):
            with self.state.lock:
                tool_names = list(self.state.tool_names)
            tool_instances = self._build_tool_instances(tool_names)
            if tool_instances:
                kwargs["tools"] = tool_instances
            kwargs["max_turns"] = config.agent.max_turns
            kwargs["interactive"] = True
            kwargs["confirm_callback"] = self._confirm
        security = self._security
        if security is not None:
            from openjarvis.security.runtime import (
                agent_security_kwargs,
                wire_agent_security,
            )

            kwargs.update(
                agent_security_kwargs(
                    agent_cls,
                    capability_policy=security.capability_policy,
                    rate_limiter=security.rate_limiter,
                    agent_id=agent_key,
                )
            )
        if "prompt_builder" in inspect.signature(agent_cls.__init__).parameters:
            from openjarvis.prompt.builder import SystemPromptBuilder

            kwargs["prompt_builder"] = SystemPromptBuilder(
                agent_template=config.agent.default_system_prompt or "",
                memory_files_config=config.memory_files,
                system_prompt_config=config.system_prompt,
            )
        agent = agent_cls(self._engine, model, **kwargs)
        if security is not None:
            wire_agent_security(
                agent,
                bus=self._bus,
                capability_policy=security.capability_policy,
                rate_limiter=security.rate_limiter,
                agent_id=agent_key,
            )
        return agent

    def _build_tool_instances(self, tool_names: list[str]) -> list[Any]:
        import openjarvis.tools  # noqa: F401 - trigger registration
        from openjarvis.core.registry import ToolRegistry
        from openjarvis.tools._paths import file_tool_kwargs
        from openjarvis.tools._stubs import BaseTool

        instances: list[Any] = []
        for name in tool_names:
            try:
                if not ToolRegistry.contains(name):
                    continue
                tool_cls = ToolRegistry.get(name)
                if isinstance(tool_cls, type) and issubclass(tool_cls, BaseTool):
                    instances.append(tool_cls(**file_tool_kwargs(name, self._config)))
                elif isinstance(tool_cls, BaseTool):
                    instances.append(tool_cls)
            except Exception as exc:
                logger.debug("Tool %s unavailable: %s", name, exc)
        mcp_tools, mcp_clients = self._load_mcp_tools(tool_names, instances)
        if mcp_clients:
            self._mcp_clients.extend(mcp_clients)
        instances.extend(mcp_tools)
        return instances

    def _load_mcp_tools(
        self, tool_names: list[str], existing: list[Any]
    ) -> tuple[list[Any], list[Any]]:
        try:
            from openjarvis.mcp.loader import load_mcp_tools_from_config

            config = self._config
            mcp_tools, mcp_clients = load_mcp_tools_from_config(
                config.tools.mcp,
                allowed_names=set(tool_names) if tool_names else None,
                config_dir=config._config_dir,
            )
        except Exception as exc:
            logger.debug("MCP tools unavailable: %s", exc)
            return [], []
        names = {tool.spec.name for tool in existing}
        new_tools = []
        for tool in mcp_tools:
            if tool.spec.name not in names:
                names.add(tool.spec.name)
                new_tools.append(tool)
        return new_tools, mcp_clients

    def _confirm(self, prompt: str) -> bool:
        self.state.add_entry(
            "system", f"Confirm: {_one_line(prompt, 300)} [y/N]"
        )
        accepted = self.state.request_confirmation(prompt)
        self.state.add_entry(
            "system", "Confirmed." if accepted else "Denied."
        )
        return accepted


@click.command("workspace")
@click.option("-e", "--engine", "engine_key", default=None, help="Engine backend.")
@click.option("-m", "--model", "model_name", default=None, help="Model id.")
@click.option(
    "-a",
    "--agent",
    "agent_name",
    default=None,
    help="Agent name (default: native_react with tools).",
)
@click.option(
    "--tools",
    default=None,
    help="Comma-separated tool names (default: built-in workspace tool set).",
)
@click.option("--system", "system_prompt", default=None, help="Custom system prompt.")
def workspace(
    engine_key: Optional[str],
    model_name: Optional[str],
    agent_name: Optional[str],
    tools: Optional[str],
    system_prompt: Optional[str],
) -> None:
    """Open the full-screen AEVORA terminal workspace.

    Runs in the current terminal using the prompt_toolkit alternate screen.
    Bare ``aevora`` opens this workspace automatically when a config exists.
    For the classic line-based REPL use ``aevora chat``.
    """
    try:
        interactive = sys.stdin.isatty() and sys.stdout.isatty()
    except (AttributeError, OSError, ValueError):
        interactive = False
    if not interactive:
        raise click.ClickException(
            "The AEVORA workspace needs an interactive terminal. "
            "Use `aevora chat` for the classic REPL."
        )
    controller = WorkspaceController(
        engine_key=engine_key,
        model_name=model_name,
        agent_name=agent_name,
        tools=tools,
        system_prompt=system_prompt,
    )
    controller.run()


__all__ = [
    "DEFAULT_WORKSPACE_AGENT",
    "WORKSPACE_TOOLS",
    "WorkspaceController",
    "WorkspaceState",
    "run_shell_command",
    "workspace",
]
