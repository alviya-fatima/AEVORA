# term-harness

A tiny, **zero-runtime-dependency** terminal harness for running declarative
command checks and reporting pass/fail. Write your checks in a JSON file, run
one command, get a clean colored report and a meaningful exit code.

```
$ term-harness examples/harness.json

term-harness · running 5 tasks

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

## Requirements

- Node.js **18+**

## Install

### One-line (remote)

```sh
curl -fsSL https://raw.githubusercontent.com/alviya-fatima/term-harness/main/install.sh | bash
```

This downloads the repo, installs dev dependencies, builds it, and links the
`term-harness` (and shorter `harness`) command onto your PATH.

### From a clone

```sh
git clone https://github.com/alviya-fatima/term-harness.git
cd term-harness
./install.sh
```

### Manual

```sh
git clone https://github.com/alviya-fatima/term-harness.git
cd term-harness
npm install
npm run build
npm link        # exposes the `term-harness` and `harness` commands
```

## Usage

```
term-harness [config] [options]
```

| Option | Description |
| --- | --- |
| `-c, --config <path>` | Path to a harness JSON file (default: `harness.json`) |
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

## Writing a harness file

The default file is `harness.json` in the current directory.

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
npm run selfcheck  # run the harness against examples/harness.json
```

## License

MIT — see [LICENSE](LICENSE).
