# AEVORA

**AEVORA** is a tiny, **zero-runtime-dependency** terminal harness for running
declarative command checks and reporting pass/fail. Write your checks in a JSON
file, run one command, get a clean colored report and a meaningful exit code.

```
$ aevora examples/aevora.json

aevora · running 5 tasks

✓ pass  node is available  142ms
✓ pass  stdout is captured  128ms
✓ pass  stderr is captured  131ms
✓ pass  custom exit codes are allowed  120ms
• skip  skipped on purpose  0ms

────────────────────────────────────────────────
4 passed · 1 skipped  (521ms)
All checks passed.
```

## Download & install

Requires **Node.js 18+** (`node -v`; get it at https://nodejs.org). Then run the
line for your terminal:

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.ps1 | iex
```

**macOS / Linux (bash, zsh) — or Windows Git Bash**
```sh
curl -fsSL https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.sh | bash
```

**From a clone (any OS)**
```sh
git clone https://github.com/alviya-fatima/AEVORA.git
cd AEVORA
npm install -g .
```

The installer puts `aevora` on your PATH (into `%LOCALAPPDATA%\AEVORA` on
Windows, `~/.aevora` on macOS/Linux). Open a **new** terminal and run:

```sh
aevora --version    # 0.3.0
aevora              # opens the full-screen TUI
```

> If `aevora` is "not recognized" / "command not found", add npm's global folder
> to PATH: run `npm prefix -g`, then add `<that path>` (Windows) or
> `<that path>/bin` (macOS/Linux).

## Features

- Declarative JSON tasks: command, expected exit code, stdout/stderr matchers, env, cwd, per-task timeout.
- Sequential or concurrent execution with a concurrency pool.
- Enforced timeouts that kill the whole child process tree.
- Colored human report **and** machine-readable `--json` output.
- Filters, `--bail`, `--list`, exit codes you can rely on.
- Written in strict TypeScript, compiles to plain Node.js ESM, **no runtime dependencies**.

## Interactive TUI

Run `aevora` with no arguments to open a full-screen control deck in a deep-blue
palette: a near-black canvas (`#0a0a0a`), navy panels (`#0f172a`), indigo borders
(`#1e3a8a`), sky accents (`#60a5fa`) and icy text (`#dbeafe`). The large `AEVORA`
wordmark flows through indigo → sky → ice (`#1e3a8a` → `#60a5fa` → `#dbeafe`)
with a diagonal shimmer. The layout includes a framed header with live status,
an empty left panel on wide terminals, a system message area, quick actions,
system status and activity feeds, and an input composer pinned to the bottom.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ ◢ AEVORA            AUTONOMOUS DEVELOPMENT ENVIRONMENT        ● CONNECTED  │
│  ────────────────────────────────────────────────────────────────────────  │
│ ┌────────────────────────────────────────────────────────────────────────┐ │
│ │                   ███  █████ █   █  ███  ████   ███                    │ │
│ │                  █   █ █     █   █ █   █ █   █ █   █                   │ │
│ │                  █████ ████  █   █ █   █ ████  █████                   │ │
│ │                  █   █ █      █ █  █   █ █  █  █   █                   │ │
│ │                  █   █ █████   █    ███  █   █ █   █                   │ │
│ │                                                                        │ │
│ │                     AUTONOMOUS INTELLIGENCE SYSTEM                     │ │
│ │                      THINK DEEPER. BUILD SMARTER.                      │ │
│ │                                                                        │ │
│ ├── SYSTEM MESSAGE ──────────────────────────────────────────────────────┤ │
│ │ Welcome back.                                                          │ │
│ │ AEVORA is initialized and ready.                                       │ │
│ │ What are we building today?                                            │ │
│ │                                                                        │ │
│ ├── QUICK ACTIONS ───────────────────────────────────────────────────────┤ │
│ │ ┌────────────────────┐  ┌────────────────────┐  ┌────────────────────┐ │ │
│ │ │ [01]               │  │ [02]               │  │ [03]               │ │ │
│ │ │ BUILD              │  │ RESEARCH           │  │ ANALYZE            │ │ │
│ │ │ Start a new run    │  │ List the checks    │  │ Inspect the confi  │ │ │
│ │ └────────────────────┘  └────────────────────┘  └────────────────────┘ │ │
│ │                                                                        │ │
│ ├── SYSTEM STATUS ───────────────────────────────────────────────────────┤ │
│ │ [OK] AEVORA runtime initialized                                        │ │
│ │ [OK] Workspace synchronized  (~/AEVORA-harness\test\fixtures\default)  │ │
│ │ [OK] Config resolved  (aevora.json · 1 task)                           │ │
│ │ [OK] Execution environment ready                                       │ │
│ │                                                                        │ │
│ ├── ACTIVITY ────────────────────────────────────────────────────────────┤ │
│ │ [20:55:17] Welcome back.                                               │ │
│ │ [20:55:17] AEVORA is initialized and ready.                            │ │
│ │ [20:55:17] What are we building today?                                 │ │
│ │                                                                        │ │
│ ├────────────────────────────────────────────────────────────────────────┤ │
│ │ ◢  AEVORA                                             MODE: AUTONOMOUS │ │
│ │ ❯ What are we building today?                                          │ │
│ │ ┌────────────────────────────────────────────────────────────────────┐ │ │
│ │ │> Ask AEVORA anything...                                            │ │ │
│ │ └────────────────────────────────────────────────────────────────────┘ │ │
│ │                                                                        │ │
│ │ /help   /run   /list   /use   /init   /clear   /exit                   │ │
│ └────────────────────────────────────────────────────────────────────────┘ │
│  SESSION: DEFAULT     AGENT: AUTO DEV     CONFIG: aevora.json (1)          │
└────────────────────────────────────────────────────────────────────────────┘
```

The layout is responsive: the wordmark switches to a compact line on short
terminals, the sidebar collapses on narrow ones, and lower-priority panels
(quick actions, status) drop away so the composer and latest results always stay
visible.

Type `/` to open the command palette (with live filtering and `Tab` completion).
`↑`/`↓` browse history, `Esc` clears the line (again clears the activity log),
`Ctrl+C` quits. While checks run, activity rows show braille spinners and settle
to `✓` / `✗` / `•` with their durations.

| Command | Description |
| --- | --- |
| `/run [config] [flags]` | Run checks (default: session config, else `aevora.json`) |
| `/list [config]` | List checks without running |
| `/use <config>` | Use a config for the rest of the session |
| `/init [file]` | Create a starter `aevora.json` |
| `/version` | Show version |
| `/clear` | Clear the activity log |
| `/help` | Show commands |
| `/quit` / `/exit` | Exit |

`aevora -i` (or `--interactive`) forces the TUI. When stdin is piped (not a
terminal) `aevora -i` falls back to a minimal line prompt, and `aevora --mini`
forces that line prompt on purpose. Passing a config or flags to `aevora` runs
checks directly, e.g. `aevora aevora.json --bail`.

## Usage

```
aevora                       # open the full-screen TUI
aevora [config] [options]    # run checks directly
```

| Option | Description |
| --- | --- |
| `-c, --config <path>` | Path to an AEVORA JSON file (default: `aevora.json`) |
| `-i, --interactive` | Open the full-screen TUI (line prompt when piped) |
| `--mini` | Force the minimal line prompt instead of the TUI |
| `--filter <regex>` | Only run tasks whose name matches the regex |
| `--concurrency <n>` | Number of tasks to run in parallel (default: 1) |
| `--timeout <ms>` | Override the timeout for every task |
| `--bail` | Stop scheduling new tasks after the first failure |
| `--list` | List tasks without running them |
| `--json` | Emit machine-readable JSON instead of a report |
| `--no-color` | Disable colored output |
| `-v, --verbose` | Show command output for passing tasks too |
| `-V, --version` | Print version and exit |
| `-h, --help` | Print help and exit |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | All checks passed |
| `1` | One or more checks failed |
| `2` | Usage or configuration error |

## Writing an AEVORA file

The default file is `aevora.json` in the current directory.

```json
{
  "timeoutMs": 15000,
  "concurrency": 2,
  "tasks": [
    {
      "name": "build passes",
      "command": "npm run build"
    },
    {
      "name": "version looks valid",
      "command": "node -e \"console.log(process.version)\"",
      "expectStdout": { "matches": "^v\\d+\\.\\d+" }
    },
    {
      "name": "env is forwarded",
      "command": "node -e \"console.log(process.env.MODE)\"",
      "env": { "MODE": "ci" },
      "expectStdout": "ci"
    },
    {
      "name": "accepts multiple exit codes",
      "command": "node -e \"process.exit(3)\"",
      "expectExitCode": [0, 3]
    },
    {
      "name": "temporarily disabled",
      "command": "echo skipped",
      "skip": true
    }
  ]
}
```

### Top-level fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `tasks` | `Task[]` | required | List of checks to run |
| `timeoutMs` | `number` | `30000` | Default timeout per task |
| `concurrency` | `number` | `1` | How many tasks to run in parallel |
| `shell` | `string` | platform shell | Override the shell used to run commands |

### Task fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | required | Shown in the report |
| `command` | `string` | required | Shell command to execute |
| `cwd` | `string` | config dir | Working directory (relative to the config file) |
| `env` | `object` | `{}` | Extra environment variables (merged over the process env) |
| `expectExitCode` | `number \| number[]` | `0` | Acceptable exit code(s) |
| `timeoutMs` | `number` | top-level | Per-task timeout override |
| `expectStdout` | `string \| { contains?, matches? }` | — | Output must contain/match |
| `expectStderr` | `string \| { contains?, matches? }` | — | Output must contain/match |
| `skip` | `boolean` | `false` | Skip without running |

`expectStdout` / `expectStderr` accept a plain string (substring match) or an
object with `contains` (substring) and/or `matches` (regular expression).

## Development

```sh
npm install
npm run build      # compile TypeScript to dist/
npm test           # build + run the self-tests (node:test)
npm run selfcheck  # run AEVORA against examples/aevora.json
```

## License

MIT — see [LICENSE](LICENSE).
