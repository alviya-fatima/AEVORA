"""Startup banner — AEVORA wordmark + tagline."""

from __future__ import annotations

# "AEVORA" rendered in the figlet "standard" font. Stored as plain text
# (no inline Rich markup) so the backslashes in the glyphs don't collide with
# Rich's [tag] markup or Python raw-string escaping - colour is applied at
# print time via a style argument. The "standard" font renders the AEVORA
# wordmark cleanly in every terminal.
_WORDMARK = (
    "    _    _____ __   __  ___  ____       _    ",
    "   / \\  | ____|\\ \\ / / / _ \\|  _ \\     / \\   ",
    "  / _ \\ |  _|   \\ V / | | | | |_) |   / _ \\  ",
    " / ___ \\| |___   | |  | |_| |  _ <   / ___ \\ ",
    "/_/   \\_\\_____|  |_|   \\___/|_| \\_\\ /_/   \\_\\",
)

_TAGLINE = "Your personal AI assistant"


def print_banner(quiet: bool = False) -> None:
    """Print the AEVORA startup banner. No-op when quiet."""
    if quiet:
        return
    try:
        from rich.console import Console

        console = Console()
        for line in _WORDMARK:
            console.print(line, style="bold bright_blue", highlight=False, markup=False)
        console.print(f"      {_TAGLINE}", style="cyan", highlight=False, markup=False)
        console.print()
    except ImportError:
        for line in _WORDMARK:
            print(line)
        print(f"      {_TAGLINE}")
        print()
