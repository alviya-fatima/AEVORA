"""Command-line interface for AEVORA (Click-based; adopted from OpenJarvis)."""

from __future__ import annotations

import logging
import sys
from typing import Any

import click

import openjarvis

logger = logging.getLogger(__name__)

# Commands are imported only when invoked.  Keeping this table static means
# ``aevora --help`` and ``aevora --version`` do not pay for importing the whole
# CLI graph (OpenAI SDK, agents, tools, speech, ...).
_LAZY_COMMANDS: dict[str, tuple[str, str, str]] = {
    "init": ("openjarvis.cli.init_cmd", "init", "Initialize AEVORA configuration."),
    "ask": ("openjarvis.cli.ask", "ask", "Ask a single question and exit."),
    "chat": (
        "openjarvis.cli.chat_cmd",
        "chat",
        "Start the classic interactive chat REPL.",
    ),
    "workspace": (
        "openjarvis.cli.workspace",
        "workspace",
        "Open the full-screen AEVORA terminal workspace.",
    ),
    "serve": (
        "openjarvis.cli.serve",
        "serve",
        "Start the OpenAI-compatible AEVORA API server.",
    ),
    "model": ("openjarvis.cli.model", "model", "Manage and inspect models."),
    "memory": (
        "openjarvis.cli.memory_cmd",
        "memory",
        "Manage the memory index and stored memories.",
    ),
    "mine": (
        "openjarvis.cli.mine_cmd",
        "mine",
        "Mine and extract knowledge from local files.",
    ),
    "pearl": (
        "openjarvis.cli.pearl_cmd",
        "pearl",
        "Personal extraction and retrieval layer.",
    ),
    "telemetry": (
        "openjarvis.cli.telemetry_cmd",
        "telemetry",
        "Inspect or manage local telemetry.",
    ),
    "bench": ("openjarvis.cli.bench_cmd", "bench", "Run and manage benchmarks."),
    "channel": (
        "openjarvis.cli.channel_cmd",
        "channel",
        "Send messages and manage channels.",
    ),
    "channels": (
        "openjarvis.cli.channels_cmd",
        "channels",
        "List and manage channel backends.",
    ),
    "scheduler": (
        "openjarvis.cli.scheduler_cmd",
        "scheduler",
        "Create and manage scheduled tasks.",
    ),
    "doctor": (
        "openjarvis.cli.doctor_cmd",
        "doctor",
        "Diagnose engine, model, and configuration issues.",
    ),
    "agents": ("openjarvis.cli.agent_cmd", "agent", "Inspect and manage agents."),
    "workflow": (
        "openjarvis.cli.workflow_cmd",
        "workflow",
        "Run and manage workflows.",
    ),
    "skill": ("openjarvis.cli.skill_cmd", "skill", "Inspect and manage skills."),
    "start": (
        "openjarvis.cli.daemon_cmd",
        "start",
        "Start AEVORA background services.",
    ),
    "stop": (
        "openjarvis.cli.daemon_cmd",
        "stop",
        "Stop AEVORA background services.",
    ),
    "restart": (
        "openjarvis.cli.daemon_cmd",
        "restart",
        "Restart AEVORA background services.",
    ),
    "status": (
        "openjarvis.cli.daemon_cmd",
        "status",
        "Show AEVORA background service status.",
    ),
    "vault": (
        "openjarvis.cli.vault_cmd",
        "vault",
        "Manage secrets in the local vault.",
    ),
    "add": (
        "openjarvis.cli.add_cmd",
        "add",
        "Add a model, MCP server, or integration.",
    ),
    "operators": (
        "openjarvis.cli.operators_cmd",
        "operators",
        "Inspect and manage operators.",
    ),
    "eval": ("openjarvis.cli.eval_cmd", "eval_group", "Run and manage evaluations."),
    "host": (
        "openjarvis.cli.host_cmd",
        "host",
        "Inspect and manage the local host runtime.",
    ),
    "quickstart": (
        "openjarvis.cli.quickstart_cmd",
        "quickstart",
        "Run the guided AEVORA quickstart.",
    ),
    "optimize": (
        "openjarvis.cli.optimize_cmd",
        "optimize_group",
        "Run optimization workflows.",
    ),
    "feedback": (
        "openjarvis.cli.feedback_cmd",
        "feedback_group",
        "Submit and inspect feedback.",
    ),
    "compose": (
        "openjarvis.cli.compose_cmd",
        "compose",
        "Compose and run multi-step setups.",
    ),
    "gateway": (
        "openjarvis.cli.gateway_cmd",
        "gateway",
        "Run the AEVORA gateway.",
    ),
    "gui": ("openjarvis.cli.gui_cmd", "gui", "Launch the AEVORA desktop GUI."),
    "tool": (
        "openjarvis.cli.tool_cmd",
        "tool",
        "List, inspect, and test tools.",
    ),
    "registry": (
        "openjarvis.cli.registry_cmd",
        "registry",
        "Inspect registered models and components.",
    ),
    "config": (
        "openjarvis.cli.config_cmd",
        "config",
        "Show or edit AEVORA configuration.",
    ),
    "connect": (
        "openjarvis.cli.connect_cmd",
        "connect",
        "Connect external providers and services.",
    ),
    "digest": (
        "openjarvis.cli.digest_cmd",
        "digest",
        "Display and play the morning digest.",
    ),
    "scan": (
        "openjarvis.cli.scan_cmd",
        "scan",
        "Audit your environment for privacy and security risks.",
    ),
    "deep-research-setup": (
        "openjarvis.cli.deep_research_setup_cmd",
        "deep_research_setup",
        "Configure deep research ingestion (embeddings).",
    ),
    "research": (
        "openjarvis.cli.deep_research_setup_cmd",
        "deep_research_setup",
        "Configure deep research ingestion (embeddings).",
    ),
    "self-update": (
        "openjarvis.cli.self_update_cmd",
        "self_update",
        "Update AEVORA to the latest version.",
    ),
    "_bootstrap": (
        "openjarvis.cli._bootstrap",
        "bootstrap_cmd",
        "Bootstrap AEVORA runtime components.",
    ),
    "auth": (
        "openjarvis.cli.auth_cmd",
        "auth",
        "Manage gateway authentication.",
    ),
    "tunnel": (
        "openjarvis.cli.tunnel_cmd",
        "tunnel",
        "Expose the local gateway through a tunnel.",
    ),
}

# Optional commands may be unavailable when their extra dependencies are not
# installed.  They are skipped (rather than crashing the CLI) on import error.
_OPTIONAL_COMMANDS = {
    "auth",
    "tunnel",
    "deep-research-setup",
    "research",
}
_HIDDEN_COMMANDS = {"_bootstrap"}


class _LazyCommandMap(dict):
    """Mapping that resolves a lazy command only when it is accessed."""

    def __init__(self, group: "_LazyGroup") -> None:
        super().__init__()
        self._group = group

    def __getitem__(self, key: str) -> Any:
        if not dict.__contains__(self, key):
            command = self._group._load_lazy_command(key)
            if command is None:
                raise KeyError(key)
        return dict.__getitem__(self, key)

    def get(self, key: str, default: Any = None) -> Any:
        try:
            return self[key]
        except KeyError:
            return default

    def __contains__(self, key: object) -> bool:
        return dict.__contains__(self, key) or (
            isinstance(key, str) and key in self._group._lazy_commands
        )


class _LazyGroup(click.Group):
    """Click group that imports subcommands on first use."""

    def __init__(
        self,
        *args: Any,
        lazy_commands: dict[str, tuple[str, str, str]] | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(*args, **kwargs)
        self._lazy_commands = dict(lazy_commands or {})
        self.commands = _LazyCommandMap(self)

    def _load_lazy_command(self, name: str) -> Any | None:
        if dict.__contains__(self.commands, name):
            return dict.__getitem__(self.commands, name)
        entry = self._lazy_commands.get(name)
        if entry is None:
            return None
        module_name, attr_name, _help_text = entry
        try:
            import importlib

            module = importlib.import_module(module_name)
            command = getattr(module, attr_name)
        except Exception as exc:
            if name in _OPTIONAL_COMMANDS:
                logger.debug("Optional command %s unavailable: %s", name, exc)
                return None
            raise
        dict.__setitem__(self.commands, name, command)
        return command

    def get_command(self, ctx: click.Context, cmd_name: str) -> Any | None:
        command = dict.get(self.commands, cmd_name)
        if command is not None:
            return command
        if cmd_name in self._lazy_commands:
            return self._load_lazy_command(cmd_name)
        return None

    def list_commands(self, ctx: click.Context) -> list[str]:
        names = set(dict.keys(self.commands)) | set(self._lazy_commands)
        return sorted(names)

    def format_commands(self, ctx: click.Context, formatter: Any) -> None:
        rows: list[tuple[str, str]] = []
        for name in self.list_commands(ctx):
            if name in _HIDDEN_COMMANDS:
                continue
            loaded = dict.get(self.commands, name)
            if loaded is not None:
                if getattr(loaded, "hidden", False):
                    continue
                help_text = loaded.get_short_help_str(limit=80)
            else:
                help_text = self._lazy_commands[name][2]
            rows.append((name, help_text))
        if rows:
            formatter.write_dl(rows)


def _invoked_command(argv: list[str]) -> str:
    """Return the first positional CLI token after global flags."""
    for arg in argv:
        if arg.startswith("-"):
            continue
        return arg
    return ""


# A data-boundary scan must be able to diagnose an invalid OPENJARVIS_HOME.
# Importing the rest of the CLI eagerly would import core.config and resolve that
# path before the scan can turn the failure into a finding.
_DATA_BOUNDARY_BOOTSTRAP = (
    _invoked_command(sys.argv[1:]) == "scan" and "--data-boundaries" in sys.argv[1:]
)


def _should_skip_update_check(ctx: click.Context, argv: list[str]) -> bool:
    """Return true for commands whose diagnostics should remain local-only."""
    if "--research" in argv:
        return True
    if ctx.invoked_subcommand == "workspace":
        return True
    return ctx.invoked_subcommand == "scan" and "--data-boundaries" in argv


@click.group(
    cls=_LazyGroup,
    lazy_commands=_LAZY_COMMANDS,
    help="AEVORA - local-first personal AI assistant",
    epilog=(
        "Run 'aevora' to open the terminal workspace. "
        "Type /help inside the workspace for commands."
    ),
    invoke_without_command=True,
)
@click.version_option(version=openjarvis.__version__, prog_name="aevora")
@click.option("--verbose", is_flag=True, default=False, help="Enable debug logging")
@click.option("--quiet", is_flag=True, default=False, help="Suppress non-error output")
@click.option(
    "--pick-model",
    "pick_model_bare",
    is_flag=True,
    default=False,
    help=(
        "Bare ``aevora``: open the classic chat model picker "
        "(overrides JARVIS_SKIP_MODEL_PICK)."
    ),
)
@click.pass_context
def cli(ctx: click.Context, verbose: bool, quiet: bool, pick_model_bare: bool) -> None:
    """Top-level CLI group."""
    from openjarvis.cli.log_config import setup_logging

    ctx.ensure_object(dict)
    ctx.obj["verbose"] = verbose
    ctx.obj["quiet"] = quiet
    ctx.obj["pick_model_bare"] = pick_model_bare
    setup_logging(verbose=verbose, quiet=quiet)

    # Check for updates on interactive commands. The banner is noise in
    # demo recordings of ``aevora ask --research``, so skip it whenever
    # the research flag is in argv (cheap argv sniff - Click hasn't
    # parsed the subcommand's args yet at this point). Also skip
    # ``aevora scan --data-boundaries`` because it is intended to be a
    # local application-data diagnostic with no outbound calls, and skip
    # ``aevora workspace`` because its full-screen UI must not be disturbed.
    skip_update_check = _should_skip_update_check(ctx, sys.argv[1:])
    if not quiet and ctx.invoked_subcommand and not skip_update_check:
        import threading

        from openjarvis.cli._version_check import check_for_updates

        # Run the PyPI version poll off the hot path: on a cache miss it does
        # a blocking urlopen (up to 3s) that otherwise delays every command,
        # notably `aevora serve` startup (#263). It's best-effort and never
        # raises, and the nudge prints to stderr, so a daemon thread is safe -
        # for long-lived commands (serve) it finishes; for short commands that
        # exit first, the check is simply skipped this run (same as a miss).
        threading.Thread(
            target=check_for_updates,
            args=(ctx.invoked_subcommand,),
            daemon=True,
        ).start()

    # First-run guard - routes bare `aevora` to the workspace or init.
    if ctx.invoked_subcommand is None:
        from openjarvis.cli._first_run import check_and_route

        check_and_route(ctx)


def main() -> None:
    """Entry point registered as ``aevora``/``jarvis`` console scripts."""
    import sys

    if sys.platform == "win32":
        for _stream in (sys.stdout, sys.stderr):
            if hasattr(_stream, "reconfigure"):
                try:
                    _stream.reconfigure(encoding="utf-8", errors="replace")
                except (AttributeError, OSError):
                    pass
    cli()


__all__ = ["cli", "main"]
