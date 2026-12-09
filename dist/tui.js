import { writeFile, access } from "node:fs/promises";
import { basename } from "node:path";
import { homedir } from "node:os";
import { VERSION, parseArgs } from "./cli.js";
import { loadConfig, ConfigError } from "./config.js";
import { runTasks } from "./runner.js";
import { createTheme, shouldUseColor, formatDuration } from "./util.js";
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FONT = {
    A: [" ███ ", "█   █", "█████", "█   █", "█   █"],
    E: ["█████", "█    ", "████ ", "█    ", "█████"],
    V: ["█   █", "█   █", "█   █", " █ █ ", "  █  "],
    O: [" ███ ", "█   █", "█   █", "█   █", " ███ "],
    R: ["████ ", "█   █", "████ ", "█  █ ", "█   █"],
};
const COMMANDS = [
    { cmd: "/run", desc: "Run checks (session config)" },
    { cmd: "/list", desc: "List checks without running" },
    { cmd: "/use", desc: "Use a config for this session" },
    { cmd: "/init", desc: "Create a starter aevora.json" },
    { cmd: "/clear", desc: "Clear the transcript" },
    { cmd: "/help", desc: "Show help" },
    { cmd: "/version", desc: "Show version" },
    { cmd: "/quit", desc: "Exit AEVORA" },
];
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
const PLACEHOLDER = "type /run to run checks, /help for commands";
function buildLogo() {
    const word = "AEVORA";
    const rows = FONT.A.length;
    const out = [];
    for (let r = 0; r < rows; r++) {
        out.push(Array.from(word)
            .map((ch) => FONT[ch][r])
            .join(" "));
    }
    return out;
}
function wrapPlain(text, width) {
    const t = text.replace(/\t/g, "  ").replace(/\r/g, "");
    if (width <= 0)
        return [t];
    if (t.length <= width)
        return [t];
    const out = [];
    for (let i = 0; i < t.length; i += width)
        out.push(t.slice(i, i + width));
    return out;
}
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
export async function startTui() {
    return new Promise((resolve) => {
        const theme = createTheme(shouldUseColor(process.stdout, false));
        let log = [];
        let input = [];
        let caret = 0;
        let history = [];
        let histIndex = 0;
        let histDraft = "";
        let paletteSel = 0;
        let busy = false;
        let frame = 0;
        let cleaned = false;
        let sessionConfig;
        let configTasks = 0;
        const taskRows = new Map();
        const timers = new Set();
        const decoder = new TextDecoder();
        let buf = "";
        let escTimer = null;
        function colorTone(tone, text) {
            switch (tone) {
                case "green":
                    return theme.green(text);
                case "red":
                    return theme.red(text);
                case "yellow":
                    return theme.yellow(text);
                case "cyan":
                    return theme.cyan(text);
                case "dim":
                    return theme.dim(text);
                case "bold":
                    return theme.bold(text);
                case "logo":
                    return theme.enabled ? `\u001b[1;36m${text}\u001b[0m` : text;
                default:
                    return text;
            }
        }
        function shortCwd() {
            const cwd = process.cwd();
            const home = homedir();
            if (home && cwd.startsWith(home))
                return "~" + cwd.slice(home.length);
            return cwd;
        }
        function paletteItems() {
            const display = input.join("");
            if (!display.startsWith("/") || display.includes(" "))
                return [];
            const q = display.toLowerCase();
            return COMMANDS.filter((c) => c.cmd.startsWith(q));
        }
        function buildLogLines(width) {
            const res = [];
            for (const row of log) {
                let prefix = "";
                if (row.spin)
                    prefix = SPIN[frame % SPIN.length] + " ";
                else if (row.mark)
                    prefix = row.mark + " ";
                let body = prefix + row.text;
                if (row.suffix)
                    body += "  " + row.suffix;
                for (const l of wrapPlain(body, width))
                    res.push({ text: l, tone: row.tone });
                if (row.children) {
                    for (const c of row.children) {
                        for (const l of wrapPlain("   " + c, width))
                            res.push({ text: l, tone: row.childTone ?? "dim" });
                    }
                }
            }
            return res;
        }
        function homeView(height, boxW, leftPad) {
            if (height <= 0)
                return [];
            let content = buildLogo().map((l) => ({ t: l, tone: "logo" }));
            content.push({ t: "", tone: "dim" });
            content.push({ t: `terminal harness · v${VERSION}`, tone: "dim" });
            content.push({ t: "", tone: "dim" });
            content.push({ t: "type /run to run checks  ·  /help for commands", tone: "dim" });
            if (content.length > height) {
                content = [
                    { t: `AEVORA · v${VERSION}`, tone: "logo" },
                    { t: "type /help for commands", tone: "dim" },
                ];
            }
            const out = new Array(height).fill("");
            const padTop = Math.max(0, Math.floor((height - content.length) / 2));
            for (let i = 0; i < content.length && padTop + i < height; i++) {
                const item = content[i];
                if (!item.t)
                    continue;
                const trunc = item.t.length > boxW ? item.t.slice(0, boxW) : item.t;
                const padL = leftPad + Math.max(0, Math.floor((boxW - trunc.length) / 2));
                out[padTop + i] = " ".repeat(padL) + colorTone(item.tone, trunc);
            }
            return out;
        }
        function borderLine(left, right, innerW, leftPad) {
            return " ".repeat(leftPad) + theme.dim(left + "─".repeat(Math.max(0, innerW)) + right);
        }
        function composerInputLine(display, innerW, leftPad) {
            const border = theme.dim("│");
            const marker = theme.cyan("› ");
            if (display === "") {
                let ph = PLACEHOLDER;
                const maxPh = innerW - 2;
                if (ph.length > maxPh)
                    ph = maxPh > 0 ? ph.slice(0, maxPh) : "";
                const pad = Math.max(0, innerW - 2 - ph.length);
                return " ".repeat(leftPad) + border + marker + theme.dim(ph) + " ".repeat(pad) + border;
            }
            let body = display;
            if (body.length > innerW - 2)
                body = body.slice(0, innerW - 2);
            const pad = Math.max(0, innerW - 2 - body.length);
            return " ".repeat(leftPad) + border + marker + body + " ".repeat(pad) + border;
        }
        function paletteLine(item, selected, boxW, leftPad) {
            const marker = selected ? "❯ " : "  ";
            const cmdW = 9;
            const cmdText = item.cmd.padEnd(cmdW, " ");
            const room = boxW - marker.length - cmdW - 1;
            const descText = room > 0 ? item.desc.slice(0, room) : "";
            const coloredCmd = selected ? theme.bold(theme.cyan(cmdText)) : theme.cyan(cmdText);
            const coloredMarker = selected ? theme.cyan(marker) : marker;
            return " ".repeat(leftPad) + coloredMarker + coloredCmd + " " + theme.dim(descText);
        }
        function footerLine(boxW, leftPad) {
            const cfg = sessionConfig
                ? `${basename(sessionConfig)}${configTasks ? ` (${configTasks} tasks)` : ""}`
                : "no config";
            const text = `${shortCwd()} · ${cfg} · v${VERSION}`;
            const trunc = text.length > boxW ? text.slice(0, boxW) : text;
            const padL = leftPad + Math.max(0, Math.floor((boxW - trunc.length) / 2));
            return " ".repeat(padL) + theme.dim(trunc);
        }
        function render() {
            if (cleaned)
                return;
            const cols = process.stdout.columns || 80;
            const rows = process.stdout.rows || 24;
            const boxW = Math.max(10, Math.min(cols, 78));
            const leftPad = Math.max(0, Math.floor((cols - boxW) / 2));
            const innerW = Math.max(0, boxW - 2);
            const display = input.join("");
            const items = paletteItems();
            const maxPal = Math.max(0, Math.min(items.length, rows - 6));
            const palCount = maxPal;
            if (paletteSel >= palCount)
                paletteSel = Math.max(0, palCount - 1);
            const topHeight = Math.max(0, rows - 4 - palCount);
            const frameLines = [];
            if (log.length === 0) {
                frameLines.push(...homeView(topHeight, boxW, leftPad));
            }
            else {
                const disp = buildLogLines(boxW);
                const slice = disp.slice(Math.max(0, disp.length - topHeight));
                const top = [];
                for (const d of slice)
                    top.push(" ".repeat(leftPad) + colorTone(d.tone, d.text));
                while (top.length < topHeight)
                    top.unshift("");
                frameLines.push(...top.slice(-topHeight || top.length));
            }
            for (let i = 0; i < palCount; i++) {
                const item = items[i];
                frameLines.push(paletteLine(item, i === paletteSel, boxW, leftPad));
            }
            frameLines.push(borderLine("╭", "╮", innerW, leftPad));
            frameLines.push(composerInputLine(display, innerW, leftPad));
            frameLines.push(borderLine("╰", "╯", innerW, leftPad));
            frameLines.push(footerLine(boxW, leftPad));
            while (frameLines.length < rows)
                frameLines.push("");
            if (frameLines.length > rows)
                frameLines.length = rows;
            const inputRow = topHeight + palCount + 1;
            const caretCol = Math.min(cols, Math.max(1, leftPad + 4 + caret));
            let out = "\u001b[?25l";
            for (let r = 0; r < frameLines.length; r++) {
                out += `\u001b[${r + 1};1H\u001b[2K` + frameLines[r];
            }
            if (inputRow >= 0 && inputRow < rows)
                out += `\u001b[${inputRow + 1};${caretCol}H`;
            out += "\u001b[?25h";
            process.stdout.write(out);
        }
        function setInput(value) {
            input = Array.from(value);
            caret = input.length;
            paletteSel = 0;
            render();
        }
        function insert(s) {
            input.splice(caret, 0, s);
            caret++;
            paletteSel = 0;
            render();
        }
        function backspace() {
            if (caret > 0) {
                input.splice(caret - 1, 1);
                caret--;
            }
            paletteSel = 0;
            render();
        }
        function del() {
            if (caret < input.length)
                input.splice(caret, 1);
            paletteSel = 0;
            render();
        }
        function up() {
            const items = paletteItems();
            if (items.length > 0) {
                paletteSel = (paletteSel - 1 + items.length) % items.length;
                render();
                return;
            }
            if (history.length === 0)
                return;
            if (histIndex >= history.length)
                histDraft = input.join("");
            histIndex = Math.max(0, histIndex - 1);
            setInput(history[histIndex] ?? "");
        }
        function down() {
            const items = paletteItems();
            if (items.length > 0) {
                paletteSel = (paletteSel + 1) % items.length;
                render();
                return;
            }
            if (histIndex < history.length) {
                histIndex++;
                setInput(histIndex >= history.length ? histDraft : history[histIndex] ?? "");
            }
        }
        function handleTab() {
            const items = paletteItems();
            if (items.length === 0)
                return;
            const sel = items[Math.min(paletteSel, items.length - 1)];
            if (sel)
                setInput(sel.cmd + " ");
        }
        function handleEsc() {
            if (input.length > 0) {
                input = [];
                caret = 0;
                paletteSel = 0;
            }
            else {
                log = [];
            }
            render();
        }
        function requestQuit() {
            cleanup();
        }
        function cleanup() {
            if (cleaned)
                return;
            cleaned = true;
            if (escTimer) {
                clearTimeout(escTimer);
                escTimer = null;
            }
            for (const t of timers)
                clearInterval(t);
            timers.clear();
            process.stdin.off("data", onData);
            process.stdout.off("resize", render);
            try {
                process.stdin.setRawMode(false);
            }
            catch {
                /* ignore */
            }
            process.stdin.pause();
            process.stdout.write("\u001b[?25h\u001b[?1049l");
            resolve(0);
        }
        function pushConfigError(err) {
            const msg = err instanceof ConfigError ? `config error: ${err.message}` : `error: ${err instanceof Error ? err.message : String(err)}`;
            log.push({ text: msg, tone: "red" });
        }
        function pushHelp() {
            log.push({ text: "Commands", tone: "bold" });
            for (const c of COMMANDS) {
                log.push({ text: `  ${c.cmd.padEnd(9)} ${c.desc}`, tone: "default" });
            }
            log.push({ text: "", tone: "dim" });
            log.push({ text: "Flags for /run: --bail --filter <re> --concurrency <n> --timeout <ms>", tone: "dim" });
        }
        async function doInit(target = "aevora.json") {
            if (await fileExists(target)) {
                log.push({ text: `already exists: ${target}`, tone: "yellow" });
                return;
            }
            try {
                await writeFile(target, STARTER_CONFIG, "utf8");
                sessionConfig = target;
                configTasks = 2;
                log.push({ text: `created ${target}`, tone: "green" });
            }
            catch (err) {
                log.push({ text: `error: ${err instanceof Error ? err.message : String(err)}`, tone: "red" });
            }
        }
        async function doUse(target) {
            if (!target) {
                log.push({ text: "usage: /use <config.json>", tone: "red" });
                return;
            }
            try {
                const cfg = await loadConfig(target);
                sessionConfig = target;
                configTasks = cfg.tasks.length;
                log.push({ text: `using ${target} (${cfg.tasks.length} checks)`, tone: "green" });
            }
            catch (err) {
                pushConfigError(err);
            }
        }
        async function doList(args) {
            let opts;
            try {
                opts = parseArgs(args);
            }
            catch (err) {
                log.push({ text: `error: ${err instanceof Error ? err.message : String(err)}`, tone: "red" });
                return;
            }
            const cfgPath = opts.configPath ?? sessionConfig ?? "aevora.json";
            let config;
            try {
                config = await loadConfig(cfgPath);
            }
            catch (err) {
                pushConfigError(err);
                return;
            }
            sessionConfig = cfgPath;
            configTasks = config.tasks.length;
            let tasks = config.tasks;
            if (opts.filter) {
                let re;
                try {
                    re = new RegExp(opts.filter);
                }
                catch {
                    log.push({ text: `invalid filter regex "${opts.filter}"`, tone: "red" });
                    return;
                }
                tasks = tasks.filter((t) => re.test(t.name));
            }
            log.push({ text: `checks in ${cfgPath}`, tone: "bold" });
            tasks.forEach((t, i) => {
                const skip = t.skip ? " [skipped]" : "";
                log.push({ text: `${i + 1}. ${t.name}${skip}`, tone: "default", children: [t.command], childTone: "dim" });
            });
            log.push({ text: "", tone: "dim" });
        }
        async function doRun(args) {
            if (busy) {
                log.push({ text: "still running, please wait…", tone: "yellow" });
                return;
            }
            let opts;
            try {
                opts = parseArgs(args);
            }
            catch (err) {
                log.push({ text: `error: ${err instanceof Error ? err.message : String(err)}`, tone: "red" });
                return;
            }
            if (opts.version) {
                log.push({ text: VERSION, tone: "default" });
                return;
            }
            if (opts.help) {
                pushHelp();
                return;
            }
            const cfgPath = opts.configPath ?? sessionConfig ?? "aevora.json";
            let config;
            try {
                config = await loadConfig(cfgPath);
            }
            catch (err) {
                pushConfigError(err);
                return;
            }
            if (opts.concurrency !== undefined)
                config.concurrency = opts.concurrency;
            if (opts.timeoutMs !== undefined)
                config.timeoutMs = opts.timeoutMs;
            let tasks = config.tasks;
            if (opts.filter) {
                let re;
                try {
                    re = new RegExp(opts.filter);
                }
                catch {
                    log.push({ text: `invalid filter regex "${opts.filter}"`, tone: "red" });
                    return;
                }
                tasks = tasks.filter((t) => re.test(t.name));
            }
            if (tasks.length === 0) {
                log.push({ text: "no tasks matched", tone: "red" });
                return;
            }
            sessionConfig = cfgPath;
            configTasks = config.tasks.length;
            busy = true;
            taskRows.clear();
            log.push({ text: `running ${tasks.length} check${tasks.length === 1 ? "" : "s"} from ${cfgPath}`, tone: "dim" });
            render();
            const timer = setInterval(() => {
                frame++;
                render();
            }, 80);
            timers.add(timer);
            try {
                const results = await runTasks(config, tasks, {
                    bail: opts.bail,
                    onStart: (task, index) => {
                        const row = { text: task.name, tone: "default", spin: true };
                        taskRows.set(index, row);
                        log.push(row);
                        render();
                    },
                    onFinish: (result) => {
                        const row = taskRows.get(result.index);
                        if (row) {
                            row.spin = false;
                            if (result.status === "passed") {
                                row.mark = "✓";
                                row.tone = "green";
                            }
                            else if (result.status === "failed") {
                                row.mark = "✗";
                                row.tone = "red";
                                row.children = result.failures.slice();
                                row.childTone = "red";
                            }
                            else {
                                row.mark = "•";
                                row.tone = "yellow";
                            }
                            row.suffix = formatDuration(result.durationMs);
                        }
                        render();
                    },
                });
                const passed = results.filter((r) => r.status === "passed").length;
                const failed = results.filter((r) => r.status === "failed").length;
                const skipped = results.filter((r) => r.status === "skipped").length;
                const parts = [`${passed} passed`];
                if (failed)
                    parts.push(`${failed} failed`);
                if (skipped)
                    parts.push(`${skipped} skipped`);
                log.push({ text: parts.join(" · "), tone: failed ? "red" : "green" });
                log.push({ text: "", tone: "dim" });
            }
            catch (err) {
                log.push({ text: `error: ${err instanceof Error ? err.message : String(err)}`, tone: "red" });
            }
            finally {
                clearInterval(timer);
                timers.delete(timer);
                busy = false;
                render();
            }
        }
        async function dispatch(line) {
            const tokens = tokenize(line);
            let cmd = (tokens[0] ?? "").toLowerCase();
            if (cmd.startsWith("/"))
                cmd = cmd.slice(1);
            const rest = tokens.slice(1);
            switch (cmd) {
                case "help":
                case "?":
                    pushHelp();
                    break;
                case "quit":
                case "exit":
                case "q":
                    requestQuit();
                    return;
                case "version":
                    log.push({ text: VERSION, tone: "default" });
                    break;
                case "clear":
                case "cls":
                    log = [];
                    break;
                case "init":
                    await doInit(rest[0]);
                    break;
                case "use":
                    await doUse(rest[0]);
                    break;
                case "list":
                    await doList(rest);
                    break;
                case "run":
                    await doRun(rest);
                    break;
                default:
                    if (await fileExists(line))
                        await doRun([line]);
                    else
                        log.push({ text: `unknown command: ${cmd} (try /help)`, tone: "red" });
            }
            render();
        }
        function submit() {
            const display = input.join("");
            const line = display.trim();
            input = [];
            caret = 0;
            paletteSel = 0;
            if (!line) {
                render();
                return;
            }
            if (history[history.length - 1] !== line)
                history.push(line);
            histIndex = history.length;
            histDraft = "";
            log.push({ text: "❯ " + line, tone: "dim" });
            render();
            void dispatch(line);
        }
        function handleCsi(seq) {
            const final = seq[seq.length - 1];
            const body = seq.slice(2, -1);
            switch (final) {
                case "A":
                    up();
                    break;
                case "B":
                    down();
                    break;
                case "C":
                    caret = Math.min(input.length, caret + 1);
                    render();
                    break;
                case "D":
                    caret = Math.max(0, caret - 1);
                    render();
                    break;
                case "H":
                    caret = 0;
                    render();
                    break;
                case "F":
                    caret = input.length;
                    render();
                    break;
                case "Z":
                    break;
                case "~": {
                    const n = Number(body);
                    if (n === 3)
                        del();
                    else if (n === 1 || n === 7) {
                        caret = 0;
                        render();
                    }
                    else if (n === 4 || n === 8) {
                        caret = input.length;
                        render();
                    }
                    break;
                }
                default:
                    break;
            }
        }
        function handleSs3(seq) {
            switch (seq[2]) {
                case "A":
                    up();
                    break;
                case "B":
                    down();
                    break;
                case "C":
                    caret = Math.min(input.length, caret + 1);
                    render();
                    break;
                case "D":
                    caret = Math.max(0, caret - 1);
                    render();
                    break;
                case "H":
                    caret = 0;
                    render();
                    break;
                case "F":
                    caret = input.length;
                    render();
                    break;
                default:
                    break;
            }
        }
        function processBuffer() {
            while (buf.length > 0) {
                const c = buf[0];
                if (c === "\u001b") {
                    if (buf.length === 1) {
                        if (!escTimer) {
                            escTimer = setTimeout(() => {
                                escTimer = null;
                                if (buf === "\u001b") {
                                    buf = "";
                                    handleEsc();
                                }
                            }, 45);
                        }
                        return;
                    }
                    const next = buf[1];
                    if (next === "[") {
                        let j = 2;
                        while (j < buf.length) {
                            const code = buf.charCodeAt(j);
                            if (code >= 0x40 && code <= 0x7e)
                                break;
                            j++;
                        }
                        if (j >= buf.length)
                            return;
                        const seq = buf.slice(0, j + 1);
                        buf = buf.slice(j + 1);
                        handleCsi(seq);
                    }
                    else if (next === "O") {
                        if (buf.length < 3)
                            return;
                        const seq = buf.slice(0, 3);
                        buf = buf.slice(3);
                        handleSs3(seq);
                    }
                    else {
                        buf = buf.slice(1);
                        handleEsc();
                    }
                }
                else if (c === "\r" || c === "\n") {
                    buf = buf.slice(1);
                    submit();
                }
                else if (c === "\u007f" || c === "\b") {
                    buf = buf.slice(1);
                    backspace();
                }
                else if (c === "\t") {
                    buf = buf.slice(1);
                    handleTab();
                }
                else if (c === "\u0003") {
                    buf = buf.slice(1);
                    requestQuit();
                    return;
                }
                else if (c === "\u0004") {
                    buf = buf.slice(1);
                    if (input.length === 0) {
                        requestQuit();
                        return;
                    }
                }
                else if (c === "\u000c") {
                    buf = buf.slice(1);
                    log = [];
                    render();
                }
                else if (c === "\u0001") {
                    buf = buf.slice(1);
                    caret = 0;
                    render();
                }
                else if (c === "\u0005") {
                    buf = buf.slice(1);
                    caret = input.length;
                    render();
                }
                else if (c === "\u0015") {
                    buf = buf.slice(1);
                    input = [];
                    caret = 0;
                    render();
                }
                else if (c < " ") {
                    buf = buf.slice(1);
                }
                else {
                    const cp = buf.codePointAt(0);
                    const s = String.fromCodePoint(cp);
                    buf = buf.slice(s.length);
                    insert(s);
                }
            }
        }
        function onData(chunk) {
            if (escTimer) {
                clearTimeout(escTimer);
                escTimer = null;
            }
            buf += decoder.decode(chunk, { stream: true });
            processBuffer();
        }
        async function loadInitial() {
            try {
                const cfg = await loadConfig("aevora.json");
                sessionConfig = "aevora.json";
                configTasks = cfg.tasks.length;
            }
            catch {
                sessionConfig = undefined;
                configTasks = 0;
            }
            render();
        }
        process.stdout.write("\u001b[?1049h\u001b[2J\u001b[H");
        try {
            process.stdin.setRawMode(true);
        }
        catch {
            /* ignore */
        }
        process.stdin.resume();
        process.stdin.on("data", onData);
        process.stdout.on("resize", render);
        render();
        void loadInitial();
    });
}
