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

Run `aevora` with no arguments to open a minimal full-screen view: the animated
`AEVORA` wordmark centered above your JARVIS prompt, a smaller input box ringed by
an animated blue border, a small green `connected` dot in the top-right corner,
and a `Previous Sessions` sidebar on the left. The wordmark and the input border
share the same blue palette (`#1e3a8a` → `#60a5fa` → `#dbeafe`, with a traveling
`#0f172a` / `#0a0a0a` shadow and a bright shimmer); the green dot is the only
other color.

```
                                                                                  • connected
┌────────────────────┐
│ Previous Sessions  │
│────────────────────│
│ • 2026-12-09 22:12 │
│ • 2026-12-09 18:40 │
│ • 2026-12-08 09:05 │
│                    │
│                    │
│                    │
│                    │                      ███  █████ █   █  ███  ████   ███
│                    │                     █   █ █     █   █ █   █ █   █ █   █
│                    │                     █████ ████  █   █ █   █ ████  █████
│                    │                     █   █ █      █ █  █   █ █  █  █   █
│                    │                     █   █ █████   █    ███  █   █ █   █
│                    │
│                    │            I'm your JARVIS I can do anything for you, ask me...?
│                    │
│                    │                ┌───────────────────────────────────────────┐
│                    │                │ > Ask AEVORA anything...                  │
│                    │                └───────────────────────────────────────────┘
│                    │
│                    │
│                    │
│                    │
│                    │
│                    │
│                    │
└────────────────────┘
```

Every launch appends a session (with its date) to `~/.aevora/sessions.json`; the
sidebar shows the 50 most recent, newest first. On terminals narrower than 80
columns the sidebar is hidden, and on short terminals the wordmark collapses to a
compact `◢ AEVORA` line.

Type `/` to open the inline command palette (live filtering and `Tab`
completion). Press `Ctrl+P` for the full command menu — `↑`/`↓` to choose,
`Enter` to apply, `Esc` to close; a small `Ctrl+P  all commands` hint sits at the
bottom of the screen. `↑`/`↓` browse history, `Esc` clears the line, `Ctrl+C`
quits. `Ctrl+X` is a leader prefix: `l` switch session, `n` new session, `m`
model, `e` editor, `s` stash, `k` skills, `v` voice.

| Command | Description |
| --- | --- |
| `/run [config] [flags]` | Run checks (default: session config, else `aevora.json`) |
| `/list [config]` | List checks without running |
| `/use <config>` | Use a config for the rest of the session |
| `/init [file]` | Create a starter `aevora.json` |
| `/new` | Start a new session (`Ctrl+X n`) |
| `/switch` | Cycle the active session in history (`Ctrl+X l`) |
| `/model` | Switch model — placeholder, none configured (`Ctrl+X m`) |
| `/editor` | Open the session config in `$EDITOR` (`Ctrl+X e`) |
| `/stash` | Stash / restore the current prompt (`Ctrl+X s`) |
| `/skills` | List skills — placeholder (`Ctrl+X k`) |
| `/voice` | Toggle voice: speak to AEVORA and hear replies (`Ctrl+X v`) |
| `/say <text>` | Speak text aloud with the local JARVIS voice |
| `/move <dir>` | Move to another project dir and record a session |
| `/account` | Account status; also `login <token>`, `logout`, `signup`, `sync` |
| `/signup` | Open the AEVORA signup page in your browser |
| `/version` | Show version |
| `/clear` | Clear the activity log |
| `/help` | Show commands |
| `/quit` / `/exit` | Exit |

### Account & first run

The first time you launch the TUI without a connected account, AEVORA opens the
AEVORA signup page in the browser so you can create an account. By default it
points at the project's static signup site,
[alviya-fatima.github.io/AEVORA](https://alviya-fatima.github.io/AEVORA/)
(source in [`site/`](site/), deployed to GitHub Pages by
`.github/workflows/pages.yml`). Set `AEVORA_SIGNUP_URL` to use a different hosted
page (PowerShell:
`$env:AEVORA_SIGNUP_URL = "https://your-domain.xyz/signup"`). After signing up,
connect the CLI by pasting the account token shown on the site:

```
/account login <token>
```

The token is saved to `~/.aevora/account.json`, while `~/.aevora/state.json`
remembers that onboarding was shown so the browser only opens once. Use
`/account status`, `/account logout`, and `/account signup` to manage the
connection. Cross-device sync of sessions, configs, prompts, and settings is wired
through `/account sync` and will talk to the hosted API once `AEVORA_API_URL` is
configured.

### Voice (JARVIS)

Once an account is connected, press `Ctrl+X v` (or run `/voice`) to talk to
AEVORA. Speech-to-text uses the built-in Windows `System.Speech` recognizer
(nothing to install); the top bar shows `◉ listening` while the mic is open.
AEVORA answers out loud with the local text-to-speech voice and keeps listening,
so you can hold a conversation. Try "hello", "run the checks", "list checks",
"new session", "switch session", "open the editor", "stash the prompt", "skills",
"what time is it", "help", or "stand by".

Use `/say <text>` to make AEVORA speak anything on demand. Voice input requires
Windows; on macOS and Linux `/say` still works through `say` / `spd-say`. Speech
recognition needs a microphone and microphone access enabled in Windows privacy
settings — if the mic is blocked the TUI reports the error and turns voice off.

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
