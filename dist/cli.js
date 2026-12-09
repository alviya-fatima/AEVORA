import { CommandError, loadConfig, resolveTaskCwd, ConfigError } from "./config.js";
import { runTasks } from "./runner.js";
import { Reporter, toJson } from "./report.js";
import { createTheme, shouldUseColor } from "./util.js";
export const VERSION = "0.3.0";
const HELP = `aevora ${VERSION}

AEVORA - a tiny zero-dependency terminal harness for running declarative command checks.

Usage:
  aevora                       Open the full-screen TUI
  aevora [config] [options]    Run checks directly

Arguments:
  config                 Path to an AEVORA JSON file (default: aevora.json)

Options:
  -c, --config <path>    Path to an AEVORA JSON file
  -i, --interactive      Open the full-screen TUI (line prompt when piped)
      --mini             Force the minimal line prompt instead of the TUI
      --filter <regex>   Only run tasks whose name matches the regex
      --concurrency <n>  Number of tasks to run in parallel (default: 1)
      --timeout <ms>     Override the timeout for every task
      --bail             Stop scheduling new tasks after the first failure
      --list             List tasks without running them
      --json             Emit machine-readable JSON instead of a report
      --no-color         Disable colored output
  -v, --verbose          Show command output for passing tasks too
  -V, --version          Print version and exit
  -h, --help             Print this help and exit

Exit codes:
  0  all checks passed
  1  one or more checks failed
  2  usage or configuration error
`;
function parsePositiveInt(value, flag) {
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) {
        throw new CommandError(`${flag} expects a positive integer, got "${value}"`);
    }
    return n;
}
export function parseArgs(argv) {
    const opts = {
        bail: false,
        json: false,
        noColor: false,
        verbose: false,
        list: false,
        help: false,
        version: false,
    };
    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const takeValue = (flag) => {
            const value = argv[++i];
            if (value === undefined)
                throw new CommandError(`${flag} requires a value`);
            return value;
        };
        switch (arg) {
            case "-c":
            case "--config":
                opts.configPath = takeValue(arg);
                break;
            case "--filter":
                opts.filter = takeValue(arg);
                break;
            case "--concurrency":
                opts.concurrency = parsePositiveInt(takeValue(arg), arg);
                break;
            case "--timeout":
                opts.timeoutMs = parsePositiveInt(takeValue(arg), arg);
                break;
            case "--bail":
                opts.bail = true;
                break;
            case "--json":
                opts.json = true;
                break;
            case "--no-color":
                opts.noColor = true;
                break;
            case "-v":
            case "--verbose":
                opts.verbose = true;
                break;
            case "--list":
                opts.list = true;
                break;
            case "-V":
            case "--version":
                opts.version = true;
                break;
            case "-h":
            case "--help":
                opts.help = true;
                break;
            default:
                if (arg.startsWith("-")) {
                    throw new CommandError(`unknown option "${arg}" (try --help)`);
                }
                positional.push(arg);
        }
    }
    if (positional.length > 1) {
        throw new CommandError(`unexpected extra arguments: ${positional.slice(1).join(" ")}`);
    }
    if (positional.length === 1 && opts.configPath === undefined) {
        opts.configPath = positional[0];
    }
    return opts;
}
function applyOverrides(config, opts) {
    if (opts.concurrency !== undefined)
        config.concurrency = opts.concurrency;
    if (opts.timeoutMs !== undefined)
        config.timeoutMs = opts.timeoutMs;
    return config;
}
function selectTasks(config, opts) {
    if (!opts.filter)
        return config.tasks;
    let regex;
    try {
        regex = new RegExp(opts.filter);
    }
    catch {
        throw new CommandError(`invalid --filter regex "${opts.filter}"`);
    }
    return config.tasks.filter((t) => regex.test(t.name));
}
export async function main(argv) {
    let opts;
    try {
        opts = parseArgs(argv);
    }
    catch (err) {
        if (err instanceof CommandError) {
            process.stderr.write(`error: ${err.message}\n`);
            return 2;
        }
        throw err;
    }
    if (opts.help) {
        process.stdout.write(HELP);
        return 0;
    }
    if (opts.version) {
        process.stdout.write(`${VERSION}\n`);
        return 0;
    }
    const theme = createTheme(shouldUseColor(process.stdout, opts.noColor));
    let config;
    try {
        config = applyOverrides(await loadConfig(opts.configPath ?? "aevora.json"), opts);
    }
    catch (err) {
        if (err instanceof ConfigError) {
            process.stderr.write(`${theme.red("config error:")} ${err.message}\n`);
            return 2;
        }
        throw err;
    }
    let tasks;
    try {
        tasks = selectTasks(config, opts);
    }
    catch (err) {
        if (err instanceof CommandError) {
            process.stderr.write(`error: ${err.message}\n`);
            return 2;
        }
        throw err;
    }
    if (tasks.length === 0) {
        process.stderr.write(`${theme.red("error:")} no tasks matched\n`);
        return 2;
    }
    if (opts.list) {
        process.stdout.write(tasks
            .map((t, i) => {
            const cwd = resolveTaskCwd(config, t);
            const where = cwd === config.baseDir ? "" : theme.dim(`  (cwd: ${cwd})`);
            return `${i + 1}. ${t.name}${t.skip ? theme.yellow(" [skipped]") : ""}${where}\n    ${theme.dim(t.command)}`;
        })
            .join("\n") + "\n");
        return 0;
    }
    const reporter = new Reporter({ theme, out: process.stdout, verbose: opts.verbose });
    if (!opts.json) {
        reporter.start(tasks.length);
    }
    const results = await runTasks(config, tasks, {
        bail: opts.bail,
        onStart: (_task, _index) => {
            if (!opts.json)
                reporter.startTask(_task.name);
        },
        onFinish: (result) => {
            if (!opts.json)
                reporter.result(result);
        },
    });
    const failed = results.filter((r) => r.status === "failed").length;
    if (opts.json) {
        process.stdout.write(toJson(results) + "\n");
    }
    else {
        reporter.summary(results);
    }
    return failed > 0 ? 1 : 0;
}
export { ConfigError } from "./config.js";
