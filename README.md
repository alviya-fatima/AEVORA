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

## Features

- Declarative JSON tasks: command, expected exit code, stdout/stderr matchers, env, cwd, per-task timeout.
- Sequential or concurrent execution with a concurrency pool.
- Enforced timeouts that kill the whole child process tree.
- Colored human report **and** machine-readable `--json` output.
- Filters, `--bail`, `--list`, exit codes you can rely on.
- Written in strict TypeScript, compiles to plain Node.js ESM, **no runtime dependencies**.

## Interactive prompt

Run `aevora` with no arguments to open an interactive prompt (like the OpenAI
CLI). It drops you into an `aevora>` shell:

```
$ aevora

AEVORA 0.2.0 — interactive harness
Type help for commands, quit to exit.

aevora> init
created aevora.json (session config set)
aevora> run
...check results...
aevora> quit
bye
```

| Command | Description |
| --- | --- |
| `run [config] [flags]` | Run checks (default: `aevora.json`) |
| `list [config]` | List checks without running |
| `use <config>` | Use a config for the rest of the session |
| `init [file]` | Create a starter `aevora.json` |
| `version` | Show version |
| `clear` | Clear the screen |
| `help` | Show commands |
| `quit` / `exit` | Exit |

You can force the prompt with `aevora -i` (or `--interactive`). Passing a config
or flags to `aevora` runs checks directly, e.g. `aevora aevora.json --bail`.

## Requirements

- Node.js **18+**

## Install

You need **Node.js 18+** first — check with `node -v` (get it at https://nodejs.org).

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.ps1 | iex
```

### macOS / Linux (bash, zsh)

```sh
curl -fsSL https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.sh | bash
```

### Windows (Git Bash)

```sh
curl -fsSL https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.sh | bash
```

The installer downloads AEVORA into a small folder (`%LOCALAPPDATA%\AEVORA` on
Windows, `~/.aevora` on macOS/Linux) and puts the `aevora` command on your PATH.

### From a clone (any OS)

```sh
git clone https://github.com/alviya-fatima/AEVORA.git
cd AEVORA
npm install -g .      # installs the `aevora` command (prebuilt)
```

After installing, open a **new** terminal and run it:

```sh
aevora --version    # 0.2.0
aevora              # opens the interactive prompt
```

> If `aevora` is "not recognized" / "command not found", add npm's global
> folder to your PATH: run `npm prefix -g` and add `<that path>` (Windows) or
> `<that path>/bin` (macOS/Linux) to PATH.

## Usage

```
aevora                       # open the interactive prompt
aevora [config] [options]    # run checks directly
```

| Option | Description |
| --- | --- |
| `-c, --config <path>` | Path to an AEVORA JSON file (default: `aevora.json`) |
| `-i, --interactive` | Open the interactive prompt |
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
