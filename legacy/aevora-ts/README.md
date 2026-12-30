# AEVORA

**AEVORA** is a tiny, **zero-runtime-dependency** terminal harness for running
declarative command checks and reporting pass/fail — plus a local JARVIS-style
voice/typed assistant that can run commands, manage files, control your system,
and call an AI brain. Write your checks in a JSON file, run one command, get a
clean colored report and a meaningful exit code.

**Official website:** https://alviya-fatima.github.io/AEVORA/ —
[home](https://alviya-fatima.github.io/AEVORA/) ·
[guide](https://alviya-fatima.github.io/AEVORA/guide.html) ·
[create identity](https://alviya-fatima.github.io/AEVORA/signup.html)
(source in [`site/`](site/), deployed by `.github/workflows/pages.yml`). The
first time you run `aevora` it opens the site automatically; voice needs no
account.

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

The installer also prints the official website link. On first launch `aevora`
opens that site (guide + optional identity) in your browser once, then remembers
it in `~/.aevora/state.json`. Nothing is required to sign in for — voice and local
actions work without an account. Reopen the site anytime with `/signup` (or
`/guide`, `/website`, `/docs`, or say `"guide"`).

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
and a `Chat History` sidebar on the left. The wordmark and the input border
share the same blue palette (`#1e3a8a` → `#60a5fa` → `#dbeafe`, with a traveling
`#0f172a` / `#0a0a0a` shadow and a bright shimmer); the green dot is the only
other color.

```
                                                                                  • connected
┌────────────────────┐
│ Chat History       │
│────────────────────│
│ • open downloads   │
│ • fix my wifi      │
│ • shopping list    │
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

### Chat history

Every chat is saved as you go to `~/.aevora/history.json` — user requests,
assistant replies (typed or spoken), the commands the brain ran and their
output. A chat is **auto-titled from your first request** (wake word stripped,
trimmed to a short title) unless you rename it. The sidebar lists saved chats,
newest first (up to 100). At launch you start in a fresh chat; older chats keep
their transcript and conversation memory.

- `/history` (or `Ctrl+X h`) opens the chat picker — `↑`/`↓` to select,
  `Enter` to resume, `Esc` to close. Say "chat history" or "my chats" by voice.
- Resuming a chat rebuilds the on-screen transcript and restores the recent
  turns so the AI brain can answer follow-ups in context.
- `/switch` (`Ctrl+X l`) cycles through saved chats, "resume my last chat"
  jumps to the most recent one.
- `/rename <new title>` renames the current chat and stops auto-titling.
- `/new` (`Ctrl+X n`) starts a fresh chat; the previous one stays in history.

On terminals narrower than 80 columns the sidebar is hidden, and on short
terminals the wordmark collapses to a compact `◢ AEVORA` line.

Type `/` to open the inline command palette (live filtering and `Tab`
completion). Press `Ctrl+P` for the full command menu — `↑`/`↓` to choose,
`Enter` to apply, `Esc` to close; a small `Ctrl+P  all commands` hint sits at the
bottom of the screen. `↑`/`↓` browse history, `Esc` clears the line, `Ctrl+C`
quits. `Ctrl+X` is a leader prefix: `l` switch chat, `h` history, `n` new chat,
`m` model, `e` editor, `s` stash, `k` skills, `v` voice.

| Command | Description |
| --- | --- |
| `/run [config] [flags]` | Run checks (default: session config, else `aevora.json`) |
| `/list [config]` | List checks without running |
| `/use <config>` | Use a config for the rest of the session |
| `/init [file]` | Create a starter `aevora.json` |
| `/new` | Start a new chat (`Ctrl+X n`) |
| `/history` | Browse & resume older chats with a picker (`Ctrl+X h`) |
| `/switch` | Cycle through saved chats (`Ctrl+X l`) |
| `/rename <title>` | Rename the current chat |
| `/model` | Show the active AI brain (Grok CLI / Codex CLI / API) (`Ctrl+X m`) |
| `/editor` | Open the session config in `$EDITOR` (`Ctrl+X e`) |
| `/stash` | Stash / restore the current prompt (`Ctrl+X s`) |
| `/skills` | List skills — placeholder (`Ctrl+X k`) |
| `/voice` | Toggle voice: speak to AEVORA and hear replies (`Ctrl+X v`); `/voice female` / `/voice male` picks the voice style |
| `/say <text>` | Speak text aloud with the JARVIS voice |
| `/customize` | Show the current voice style, provider, and what customization is coming soon |
| `/move <dir>` | Move to another project dir and record it on the chat |
| `/account` | Account status (optional); also `login <key>`, `logout`, `signup`, `sync` |
| `/signup` | Open the official website (guide + signup); aliases `/guide`, `/website`, `/docs` |
| `/version` | Show version |
| `/clear` | Clear the activity log |
| `/help` | Show commands |
| `/quit` / `/exit` | Exit |

### Account & first run

The first time you launch the TUI, AEVORA opens the official website
[alviya-fatima.github.io/AEVORA](https://alviya-fatima.github.io/AEVORA/) in your
browser once — the home page, [guide](https://alviya-fatima.github.io/AEVORA/guide.html)
and optional [identity page](https://alviya-fatima.github.io/AEVORA/signup.html).
It records this in `~/.aevora/state.json` so the browser only opens once, and
shows a welcome notice. **No account is required:** voice, local actions, the AI
brain and checks all work without signing in, and there is no "sign in to use
voice" gate.

Reopen the site any time with `/signup`, `/guide`, `/website` or `/docs`, or just
say `"guide"` in voice mode. Set `AEVORA_SITE_URL` (or the older
`AEVORA_SIGNUP_URL`) to point at a different page (PowerShell:
`$env:AEVORA_SITE_URL = "https://your-domain.xyz/"`).

An identity is optional. Create a login key in your AEVORA account on the
official website (sign in, then create your terminal login key — keys start
with `aev_live_`, are shown once, and are stored only as hashes), and connect
the CLI by pasting it:

```
/account login <key>
```

When `AEVORA_API_URL` is set (e.g. to your deployed AEVORA website), the key is
validated against `POST /api/keys/verify` before it is saved, and your account
email is stored with it. Without `AEVORA_API_URL` the key is saved locally to
`~/.aevora/account.json` without validation. Use `/account status`,
`/account logout`, and `/account signup` to manage the connection. Cross-device
sync of chats, configs, prompts, and settings is not available yet (`/account
sync` reports so; account keys and status already use `AEVORA_API_URL`).

### Official website (`site/`)

A static, dependency-free site deployed to GitHub Pages by
`.github/workflows/pages.yml` on pushes touching `site/**`:

- [`site/index.html`](site/index.html) — home: features, install, quick start, brains, FAQ
- [`site/guide.html`](site/guide.html) — full guide: voice, actions, brains, safety, commands, checks, troubleshooting
- [`site/signup.html`](site/signup.html) — optional identity creation (`site/app.js`)
- [`site/styles.css`](site/styles.css), [`site/site.js`](site/site.js) — shared styles and copy buttons

### Voice (JARVIS)

Press `Ctrl+X v` (or run `/voice`) to talk to AEVORA — no account needed.
Speech-to-text uses the built-in Windows `System.Speech` recognizer (nothing to
install) and stays open in the background; the top bar shows `◉ listening`,
`◉ working`, or `◉ speaking`. AEVORA answers out loud, then keeps listening, so
you can hold a conversation.

**Voice (ElevenLabs + style).** Replies are spoken with ElevenLabs when
`ELEVENLABS_API_KEY` (or `ELEVEN_API_KEY`) is set, and fall back to the local
Windows speech voice otherwise (or if the request fails). Pick a style with
`/voice female` (Sarah) or `/voice male` (George) — or just say *"use a male
voice"* / *"switch to a female voice"*. The choice is remembered in
`~/.aevora/state.json`. Optional overrides: `ELEVENLABS_VOICE_ID` and
`ELEVENLABS_MODEL` (default `eleven_flash_v2_5`). Run `/customize` to see the
active voice and provider — themes, wake words and more vocal styles are
**coming soon**.

Just speak (or type) naturally — the same assistant handles both:

- **Instant local actions** (no AI needed, work offline): `what time is it`,
  `what's the date`, `what's 18% of 250`, `weather in London`, `copy this to the
  clipboard`, `open downloads`, `open notepad`, `open youtube`, `open
  github.com`, `list files in documents`, `search for report.pdf in documents`,
  `read file notes.txt`, `create folder invoices on desktop`, `create file
  todo.txt`, `write buy milk to todo.txt`, `append more text to todo.txt`,
  `delete old.txt` (asks first), `search the web for node release notes`,
  `what's my battery`, `my ip`, `disk space`, `who am i`, `take a screenshot`,
  `volume up`, `lock the computer`, `sleep`, `restart`, `shut down`,
  `set a timer for 5 minutes`, `remind me in 10 minutes to stretch`.
- **Shell**: `run git status`, `npm test`, or any raw command like
  `Get-Process | Sort-Object CPU -Descending | Select-Object -First 5`.
- **Everything else** goes to an AI **brain** that reads the machine, runs
  commands step by step, and answers — e.g. "how much free space is on my C
  drive", "find the largest files in Downloads", "summarize package.json",
  "install ripgrep with winget", or any general question.
- **Your TUI**: "run the checks", "list checks", "new chat", "switch chat",
  "chat history", "rename this chat to …", "open the editor", "stash the
  prompt", "model", "help", "voice off", "stand by", or slash commands like
  `/run`, `/list`, `/history`, `/model`.
- **Dangerous actions ask first**: AEVORA repeats what a risky command will do
  and waits for `confirm` or `cancel`. Disk wipes and deleting system or profile
  roots are always blocked.

The activity log below the input box shows every typed/spoken request, the shell
commands that ran, and their output. Replies are spoken only while voice is on
(task results and timers still chime in).

**Choosing a brain** — `/model` (or saying "brain status") shows which one is
active. Auto-detection order:

1. **API** — any OpenAI-compatible endpoint: set `AEVORA_LLM_API_KEY` (plus
   optional `AEVORA_LLM_URL`, `AEVORA_LLM_MODEL`), or one of `OPENAI_API_KEY`,
   `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`.
2. **Grok CLI** — the `grok` command on `PATH` or in `~/.grok/bin` (headless
   `grok -p`).
3. **Codex CLI** — the `codex` command on `PATH` (read-only sandbox, prompt via
   stdin).

Force one with `AEVORA_BRAIN=api|grok|codex`, or turn the brain off with
`AEVORA_BRAIN=off` (local actions still work). Override binaries with
`GROK_PATH` / `CODEX_PATH`.

Use `/say <text>` to make AEVORA speak anything on demand. Voice input requires
Windows; on macOS and Linux `/say` still works through `say` / `spd-say`, typing
still reaches the assistant, and only the mic is missing. Speech recognition
needs a microphone and microphone access enabled in Windows privacy settings —
if the mic is blocked the TUI reports the error and turns voice off.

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
