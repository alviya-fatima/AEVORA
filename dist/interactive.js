import { createInterface } from "node:readline";
import { access, writeFile } from "node:fs/promises";
import { main, VERSION } from "./cli.js";
import { createTheme, shouldUseColor } from "./util.js";
const STARTER_CONFIG = `{
  "timeoutMs": 15000,
  "tasks": [
    {
      "name": "node is available",
      "command": "node --version"
    },
    {
      "name": "hello from AEVORA",
      "command": "echo hello from AEVORA",
      "expectStdout": "AEVORA"
    }
  ]
}
`;
function tokenize(line) {
    const tokens = [];
    let current = "";
    let quote = null;
    for (const ch of line) {
        if (quote) {
            if (ch === quote)
                quote = null;
            else
                current += ch;
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (/\s/.test(ch)) {
            if (current) {
                tokens.push(current);
                current = "";
            }
        }
        else {
            current += ch;
        }
    }
    if (current)
        tokens.push(current);
    return tokens;
}
async function fileExists(path) {
    try {
        await access(path);
        return true;
    }
    catch {
        return false;
    }
}
export async function startInteractive() {
    const theme = createTheme(shouldUseColor(process.stdout, false));
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let currentConfig;
    const out = (text) => process.stdout.write(text + "\n");
    const banner = [
        "",
        theme.bold(`AEVORA ${VERSION}`) + theme.dim(" — interactive harness"),
        theme.dim("Type ") + theme.cyan("help") + theme.dim(" for commands, ") + theme.cyan("quit") + theme.dim(" to exit."),
        "",
    ].join("\n");
    out(banner);
    const helpText = [
        theme.bold("Commands"),
        `  ${theme.cyan("run")} [config] [flags]   Run checks (default: aevora.json)`,
        `  ${theme.cyan("list")} [config]         List checks without running`,
        `  ${theme.cyan("use")} <config>          Use a config for the session`,
        `  ${theme.cyan("init")} [file]           Create a starter aevora.json`,
        `  ${theme.cyan("version")}               Show version`,
        `  ${theme.cyan("clear")}                 Clear the screen`,
        `  ${theme.cyan("help")}                  Show this help`,
        `  ${theme.cyan("quit")}                  Exit AEVORA`,
        "",
        theme.dim("Tip: " + "run --bail --filter build  runs aevora.json with flags"),
    ].join("\n");
    const runMain = async (args) => {
        out("");
        try {
            await main(args);
        }
        catch (err) {
            out(theme.red("error: ") + (err instanceof Error ? err.message : String(err)));
        }
        out("");
    };
    const handle = async (line) => {
        const tokens = tokenize(line);
        if (tokens.length === 0)
            return;
        const cmd = tokens[0].toLowerCase();
        switch (cmd) {
            case "help":
            case "?":
                out(helpText);
                return;
            case "quit":
            case "exit":
            case "q":
                return "quit";
            case "version":
                out(VERSION);
                return;
            case "clear":
            case "cls":
                process.stdout.write("\u001b[2J\u001b[H");
                return;
            case "init": {
                const target = tokens[1] ?? "aevora.json";
                if (await fileExists(target)) {
                    out(theme.yellow(`already exists: ${target}`));
                    return;
                }
                await writeFile(target, STARTER_CONFIG, "utf8");
                currentConfig = target;
                out(theme.green(`created ${target}`) + theme.dim(" (session config set)"));
                return;
            }
            case "use": {
                const target = tokens[1];
                if (!target) {
                    out(theme.red("usage: use <config.json>"));
                    return;
                }
                if (!(await fileExists(target))) {
                    out(theme.red(`not found: ${target}`));
                    return;
                }
                currentConfig = target;
                out(theme.green(`using ${target}`));
                return;
            }
            case "list": {
                const cfg = tokens[1] ?? currentConfig;
                await runMain(cfg ? [cfg, "--list"] : ["--list"]);
                return;
            }
            case "run": {
                let args = tokens.slice(1);
                if ((args.length === 0 || args[0].startsWith("-")) && currentConfig) {
                    args = [currentConfig, ...args];
                }
                await runMain(args);
                return;
            }
            default: {
                if (await fileExists(line)) {
                    await runMain([line]);
                    return;
                }
                out(theme.red(`unknown command: ${cmd}`) + theme.dim(" (type help)"));
            }
        }
    };
    const prompt = () => rl.setPrompt(theme.cyan("aevora") + theme.dim("> "));
    let closed = false;
    rl.on("close", () => {
        closed = true;
    });
    const safePrompt = () => {
        if (closed)
            return;
        try {
            prompt();
            rl.prompt();
        }
        catch {
            closed = true;
        }
    };
    safePrompt();
    for await (const raw of rl) {
        const line = raw.trim();
        if (line) {
            const result = await handle(line);
            if (result === "quit")
                break;
        }
        safePrompt();
    }
    if (!closed)
        rl.close();
    out(theme.dim("bye"));
    return 0;
}
