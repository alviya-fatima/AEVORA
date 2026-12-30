"""Bare-``aevora`` first-run guard.

When the user types ``aevora`` with no subcommand, open the full-screen
terminal workspace if a config already exists.  On a non-interactive stdin
(scripts, pipes, test runners) fall back to the classic chat REPL so piped
input keeps working.  Without a config, enter the init wizard with
``--from-bare-jarvis``.

Explicit ``aevora --pick-model`` still opens the classic chat model picker
before the conversation, matching the pre-workspace behavior.
"""

from __future__ import annotations

import sys
from typing import TYPE_CHECKING

from openjarvis.core import config as _cfg

if TYPE_CHECKING:
    import click


def _is_interactive_tty() -> bool:
    try:
        return bool(sys.stdin.isatty() and sys.stdout.isatty())
    except (AttributeError, OSError, ValueError):
        return False


def check_and_route(ctx: click.Context) -> None:
    """Called from the root group when no subcommand is invoked.

    Returns None and does nothing if a subcommand is being invoked
    (the user typed something specific like ``aevora ask``).
    """
    if ctx.invoked_subcommand is not None:
        return

    # Late imports to avoid circular import with cli/__init__.py.
    from openjarvis.cli.init_cmd import init as init_cmd

    if not _cfg.DEFAULT_CONFIG_PATH.exists():
        ctx.invoke(init_cmd, from_bare_jarvis=True)
        return

    pick_bare = bool(getattr(ctx, "obj", None) and ctx.obj.get("pick_model_bare"))
    if pick_bare:
        from openjarvis.cli.chat_cmd import chat as chat_cmd

        ctx.invoke(chat_cmd, pick_model=True)
    elif _is_interactive_tty():
        from openjarvis.cli.workspace import workspace as workspace_cmd

        ctx.invoke(workspace_cmd)
    else:
        from openjarvis.cli.chat_cmd import chat as chat_cmd

        ctx.invoke(chat_cmd, pick_model=False)
