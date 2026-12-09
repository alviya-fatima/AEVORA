import { writeFile, access } from "node:fs/promises";
import { basename } from "node:path";
import { homedir } from "node:os";
import { VERSION, parseArgs } from "./cli.js";
import { loadConfig, ConfigError } from "./config.js";
import { runTasks } from "./runner.js";
import { createTheme, shouldUseColor, formatDuration } from "./util.js";
const PALETTE = {
    canvas: "10;10;10",
    navy: "15;23;42",
    blue: "30;58;138",
    sky: "96;165;250",
    ice: "219;234;254",
};
function toneColor(tone) {
    switch (tone) {
        case "line":
            return PALETTE.blue;
        case "dim":
        case "cyan":
        case "green":
        case "yellow":
            return PALETTE.sky;
        case "red":
        case "bold":
        case "logo":
            return PALETTE.ice;
        default:
            return PALETTE.ice;
    }
}
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const LOGO_FONT = {
    A: [" ███ ", "█   █", "█████", "█   █", "█   █"],
    E: ["█████", "█    ", "████ ", "█    ", "█████"],
    V: ["█   █", "█   █", "█   █", " █ █ ", "  █  "],
    O: [" ███ ", "█   █", "█   █", "█   █", " ███ "],
    R: ["████ ", "█   █", "████ ", "█  █ ", "█   █"],
};
const LOGO_WORD = "AEVORA";
const LOGO_ROWS = 5;
function logoLines() {
    const glyphs = LOGO_WORD.split("").map((ch) => LOGO_FONT[ch]);
    const lines = [];
    for (let r = 0; r < LOGO_ROWS; r++) {
        lines.push(glyphs.map((g) => g[r]).join(" "));
    }
    return lines;
}
const LOGO_WIDTH = logoLines()[0]?.length ?? 0;
const COMMANDS = [
    { cmd: "/run", desc: "Run checks (session config)" },
    { cmd: "/list", desc: "List checks without running" },
    { cmd: "/use", desc: "Use a config for this session" },
    { cmd: "/init", desc: "Create a starter aevora.json" },
    { cmd: "/clear", desc: "Clear the activity log" },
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
function shortCwd() {
    const cwd = process.cwd();
    const home = homedir();
    if (home && cwd.startsWith(home)) {
        const rest = cwd.slice(home.length).replace(/^[\\/]/, "");
        return rest ? "~/" + rest : "~";
    }
    return cwd;
}
function nowTime() {
    return new Date().toTimeString().slice(0, 8);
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
        let grid = [];
        let caretRow = 0;
        let caretCol = 1;
        function logLine(line) {
            if (!line.time && line.text)
                line.time = nowTime();
            return line;
        }
        function say(text, tone = "default") {
            log.push(logLine({ text, tone }));
        }
        const LOGO_STOPS = [
            [30, 58, 138],
            [96, 165, 250],
            [219, 234, 254],
        ];
        function logoColor(i, width, rowIdx, rowCount) {
            const t = width <= 1 ? 0 : i / (width - 1);
            const breathe = Math.sin(frame * 0.16 + rowIdx * 0.55) * 0.05;
            const tt = Math.min(1, Math.max(0, t + breathe));
            const seg = tt * (LOGO_STOPS.length - 1);
            const k = Math.min(LOGO_STOPS.length - 2, Math.floor(seg));
            const f = seg - k;
            const a = LOGO_STOPS[k];
            const b = LOGO_STOPS[k + 1];
            let r = a[0] + (b[0] - a[0]) * f;
            let g = a[1] + (b[1] - a[1]) * f;
            let bl = a[2] + (b[2] - a[2]) * f;
            const pulse = 0.8 + 0.2 * (0.5 + 0.5 * Math.sin(frame * 0.32 + i * 0.22 + rowIdx * 0.8));
            r *= pulse;
            g *= pulse;
            bl *= pulse;
            const band = 8;
            const period = width + band * 2;
            const pos = (((frame * 1.15 + rowIdx * 2.6) % period) + period) % period;
            let boost = 0;
            const d = Math.abs(i - pos);
            if (d < band)
                boost = (1 - d / band) * 0.85;
            const pos2 = (((period * 1.5 - (frame * 0.85 - rowIdx * 1.7)) % period) + period) % period;
            const d2 = Math.abs(i - pos2);
            if (d2 < 5)
                boost = Math.max(boost, (1 - d2 / 5) * 0.5);
            r += (219 - r) * boost;
            g += (234 - g) * boost;
            bl += (254 - bl) * boost;
            return `${Math.round(r)};${Math.round(g)};${Math.round(bl)}`;
        }
        function initGrid(rows, cols) {
            grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: " ", tone: "default", bg: PALETTE.canvas })));
        }
        function fillBg(top, left, bottom, right, bg) {
            for (let r = top; r <= bottom; r++) {
                if (r < 0 || r >= grid.length)
                    continue;
                const cells = grid[r];
                if (!cells)
                    continue;
                for (let c = left; c <= right; c++) {
                    if (c >= 0 && c < cells.length)
                        cells[c] = { ...cells[c], bg };
                }
            }
        }
        function put(row, col, text, tone = "default") {
            if (row < 0 || row >= grid.length)
                return;
            const cells = grid[row];
            if (!cells)
                return;
            for (let i = 0; i < text.length; i++) {
                const c = col + i;
                if (c >= 0 && c < cells.length)
                    cells[c] = { ch: text[i], tone, bg: cells[c].bg };
            }
        }
        function centered(row, left, right, text, tone) {
            const width = right - left + 1;
            if (width <= 0)
                return;
            const t = text.length > width ? text.slice(0, width) : text;
            put(row, left + Math.floor((width - t.length) / 2), t, tone);
        }
        function putColor(row, col, text, colorFn) {
            if (row < 0 || row >= grid.length)
                return;
            const cells = grid[row];
            if (!cells)
                return;
            for (let i = 0; i < text.length; i++) {
                const c = col + i;
                if (c >= 0 && c < cells.length)
                    cells[c] = { ch: text[i], tone: "default", color: colorFn(i), bg: cells[c].bg };
            }
        }
        function centeredColor(row, left, right, text, rowIdx = 0, rowCount = 1) {
            const width = right - left + 1;
            if (width <= 0)
                return;
            const t = text.length > width ? text.slice(0, width) : text;
            putColor(row, left + Math.floor((width - t.length) / 2), t, (i) => logoColor(i, t.length, rowIdx, rowCount));
        }
        function hline(row, c1, c2, ch = "─", tone = "line") {
            if (row < 0 || row >= grid.length)
                return;
            const cells = grid[row];
            if (!cells)
                return;
            for (let c = c1; c <= c2; c++) {
                if (c >= 0 && c < cells.length)
                    cells[c] = { ch, tone, bg: cells[c].bg };
            }
        }
        function vline(col, r1, r2, ch = "│", tone = "line") {
            for (let r = r1; r <= r2; r++) {
                if (r < 0 || r >= grid.length)
                    continue;
                const cells = grid[r];
                if (cells && col >= 0 && col < cells.length)
                    cells[col] = { ch, tone, bg: cells[col].bg };
            }
        }
        function drawBox(top, left, bottom, right, tone = "line") {
            if (bottom <= top || right <= left)
                return;
            put(top, left, "┌", tone);
            put(top, right, "┐", tone);
            put(bottom, left, "└", tone);
            put(bottom, right, "┘", tone);
            hline(top, left + 1, right - 1, "─", tone);
            hline(bottom, left + 1, right - 1, "─", tone);
            vline(left, top + 1, bottom - 1, "│", tone);
            vline(right, top + 1, bottom - 1, "│", tone);
        }
        function separator(row, left, right) {
            if (right <= left + 1)
                return;
            put(row, left, "├", "line");
            put(row, right, "┤", "line");
            hline(row, left + 1, right - 1, "─", "line");
        }
        function section(row, left, right, label) {
            if (right <= left + 1)
                return;
            put(row, left, "├", "line");
            put(row, right, "┤", "line");
            hline(row, left + 1, right - 1, "─", "line");
            const text = " " + label + " ";
            put(row, left + 3, text.slice(0, Math.max(0, right - left - 4)), "cyan");
        }
        function paletteItems() {
            const display = input.join("");
            if (!display.startsWith("/") || display.includes(" "))
                return [];
            const q = display.toLowerCase();
            return COMMANDS.filter((c) => c.cmd.startsWith(q));
        }
        function logText(line) {
            let text = line.spin ? SPIN[frame % SPIN.length] + " " + line.text : line.mark ? line.mark + " " + line.text : line.text;
            if (line.suffix)
                text += "  " + line.suffix;
            return text;
        }
        function drawSidebar(top, bottom, left, right) {
            drawBox(top, left, bottom, right);
            fillBg(top + 1, left + 1, bottom - 1, right - 1, PALETTE.navy);
        }
        function drawMain(top, bottom, left, right) {
            drawBox(top, left, bottom, right);
            fillBg(top + 1, left + 1, bottom - 1, right - 1, PALETTE.navy);
            const innerL = left + 2;
            const innerR = right - 2;
            const innerW = innerR - innerL + 1;
            if (innerW < 8 || bottom - top < 8)
                return;
            const composerTop = bottom - 8;
            const contentBottom = composerTop - 1;
            let row = top + 1;
            if (contentBottom - row >= 12 && innerW >= LOGO_WIDTH + 2) {
                const lines = logoLines();
                lines.forEach((line, idx) => centeredColor(row++, innerL, innerR, line, idx, lines.length));
                row++;
                centered(row++, innerL, innerR, "AUTONOMOUS INTELLIGENCE SYSTEM", "dim");
                centered(row++, innerL, innerR, "THINK DEEPER. BUILD SMARTER.", "dim");
                row++;
            }
            else {
                put(row++, innerL, "◢ AEVORA  ·  terminal harness", "logo");
                row++;
            }
            section(row, left, right, "SYSTEM MESSAGE");
            row++;
            const items = paletteItems();
            if (items.length > 0) {
                const max = Math.max(0, Math.min(items.length, contentBottom - row + 1));
                for (let i = 0; i < max; i++) {
                    const item = items[i];
                    const sel = i === paletteSel;
                    const marker = sel ? "❯ " : "  ";
                    const cmd = item.cmd.padEnd(9, " ");
                    put(row, innerL, marker, sel ? "cyan" : "dim");
                    put(row, innerL + 2, cmd, sel ? "logo" : "default");
                    put(row, innerL + 12, item.desc.slice(0, Math.max(0, innerW - 12)), "dim");
                    row++;
                }
            }
            else {
                const recent = log.filter((l) => l.text.trim()).slice(-3);
                const welcome = recent.length
                    ? recent
                    : [
                        logLine({ text: "Welcome back.", tone: "default" }),
                        logLine({ text: "AEVORA is initialized and ready.", tone: "default" }),
                        logLine({ text: "What are we building today?", tone: "cyan" }),
                    ];
                for (const line of welcome) {
                    if (row > contentBottom)
                        break;
                    put(row++, innerL, logText(line).slice(0, innerW), line.tone);
                }
            }
            row++;
            if (contentBottom - row >= 16 && innerW >= 52) {
                section(row, left, right, "QUICK ACTIONS");
                row++;
                const cardCount = 3;
                const gap = 2;
                const cardW = Math.max(12, Math.floor((innerW - gap * (cardCount - 1)) / cardCount));
                const cards = [
                    { tag: "[01]", title: "BUILD", desc: "Start a new run" },
                    { tag: "[02]", title: "RESEARCH", desc: "List the checks" },
                    { tag: "[03]", title: "ANALYZE", desc: "Inspect the config" },
                ];
                for (let i = 0; i < cardCount; i++) {
                    const c = cards[i];
                    const l = innerL + i * (cardW + gap);
                    const r = Math.min(innerR, l + cardW - 1);
                    if (r - l < 8)
                        continue;
                    drawBox(row, l, row + 4, r, "line");
                    fillBg(row + 1, l + 1, row + 3, r - 1, PALETTE.canvas);
                    put(row + 1, l + 2, c.tag, "cyan");
                    put(row + 2, l + 2, c.title, "bold");
                    put(row + 3, l + 2, c.desc.slice(0, r - l - 4), "dim");
                }
                row += 6;
            }
            if (contentBottom - row >= 4) {
                section(row, left, right, "SYSTEM STATUS");
                row++;
                const cfg = sessionConfig ? basename(sessionConfig) : "none";
                const statuses = [
                    "AEVORA runtime initialized",
                    `Workspace synchronized  (${shortCwd()})`,
                    `Config resolved  (${cfg} · ${configTasks} task${configTasks === 1 ? "" : "s"})`,
                    "Execution environment ready",
                ];
                for (const s of statuses) {
                    if (row > contentBottom)
                        break;
                    put(row, innerL, "[OK]", "green");
                    put(row, innerL + 5, s.slice(0, Math.max(0, innerW - 5)), "default");
                    row++;
                }
                row++;
            }
            if (row <= contentBottom - 1) {
                section(row, left, right, "ACTIVITY");
                row++;
                const max = Math.max(0, contentBottom - row + 1);
                const recent = log.filter((l) => l.text.trim()).slice(-max);
                for (const line of recent) {
                    if (row > contentBottom)
                        break;
                    put(row, innerL, `[${line.time ?? "--:--:--"}]`, "dim");
                    put(row, innerL + 11, logText(line).slice(0, Math.max(0, innerW - 11)), line.tone);
                    row++;
                }
            }
            separator(composerTop, left, right);
            put(composerTop + 1, innerL, "◢  AEVORA", "logo");
            const mode = "MODE: AUTONOMOUS";
            put(composerTop + 1, innerR - mode.length + 1, mode, "dim");
            const last = [...log].reverse().find((l) => l.text.trim());
            const msg = last ? last.text : "Type /help for commands, or describe what you want to build.";
            put(composerTop + 2, innerL, "❯", "cyan");
            put(composerTop + 2, innerL + 2, msg.slice(0, Math.max(0, innerW - 2)), "dim");
            const boxTop = composerTop + 3;
            const inputRow = composerTop + 4;
            const boxBottom = composerTop + 5;
            put(boxTop, innerL, "┌", "line");
            put(boxTop, innerR, "┐", "line");
            hline(boxTop, innerL + 1, innerR - 1, "─", "line");
            put(boxBottom, innerL, "└", "line");
            put(boxBottom, innerR, "┘", "line");
            hline(boxBottom, innerL + 1, innerR - 1, "─", "line");
            put(inputRow, innerL, "│", "line");
            put(inputRow, innerR, "│", "line");
            fillBg(boxTop + 1, innerL + 1, boxBottom - 1, innerR - 1, PALETTE.canvas);
            const display = input.join("");
            const maxInput = Math.max(0, innerW - 4);
            const shown = display.length > maxInput ? display.slice(-maxInput) : display;
            put(inputRow, innerL + 1, "> ", "cyan");
            if (shown) {
                put(inputRow, innerL + 3, shown, "default");
            }
            else {
                put(inputRow, innerL + 3, "Ask AEVORA anything...", "dim");
            }
            caretRow = inputRow;
            caretCol = innerL + 4 + shown.length;
            const quick = "/help   /run   /list   /use   /init   /clear   /exit";
            put(bottom - 1, innerL, quick.slice(0, innerW), "dim");
        }
        function render() {
            if (cleaned)
                return;
            const cols = Math.max(20, process.stdout.columns || 80);
            const rows = Math.max(8, process.stdout.rows || 24);
            initGrid(rows, cols);
            drawBox(0, 0, rows - 1, cols - 1, "line");
            put(1, 2, "◢ AEVORA", "logo");
            const title = "AUTONOMOUS DEVELOPMENT ENVIRONMENT";
            centered(1, 2, cols - 2, title, "dim");
            const conn = "● CONNECTED";
            put(1, cols - 3 - conn.length, conn, "green");
            hline(2, 3, cols - 4, "─", "line");
            const footerRow = rows - 2;
            const bodyTop = 3;
            const bodyBottom = rows - 3;
            const sideW = cols >= 88 && rows >= 20 ? Math.min(24, Math.max(18, Math.floor(cols * 0.22))) : 0;
            const mainL = sideW > 0 ? sideW + 4 : 2;
            const mainR = cols - 3;
            if (sideW > 0)
                drawSidebar(bodyTop, bodyBottom, 2, sideW + 1);
            drawMain(bodyTop, bodyBottom, mainL, mainR);
            const cfg = sessionConfig ? basename(sessionConfig) : "none";
            const footerParts = [
                "SESSION: DEFAULT",
                "AGENT: AUTO DEV",
                `CONFIG: ${cfg} (${configTasks})`,
                "ENV: LOCAL",
                "LATENCY: --",
            ];
            let footer = "";
            for (const part of footerParts) {
                const next = footer ? footer + "     " + part : part;
                if (next.length > cols - 6)
                    break;
                footer = next;
            }
            put(footerRow, 3, footer, "dim");
            let out = "\u001b[?25l";
            for (let r = 0; r < rows; r++) {
                const cells = grid[r];
                let line = "";
                let tone = cells[0].tone;
                let color = cells[0].color;
                let bg = cells[0].bg;
                let run = cells[0].ch;
                const flush = () => {
                    if (!run)
                        return;
                    if (!theme.enabled) {
                        line += run;
                        return;
                    }
                    const fg = color ?? toneColor(tone);
                    line += `\u001b[48;2;${bg ?? PALETTE.canvas}m\u001b[38;2;${fg}m${run}\u001b[0m`;
                };
                for (let c = 1; c < cells.length; c++) {
                    const cell = cells[c];
                    if (cell.tone === tone && cell.color === color && cell.bg === bg) {
                        run += cell.ch;
                    }
                    else {
                        flush();
                        tone = cell.tone;
                        color = cell.color;
                        bg = cell.bg;
                        run = cell.ch;
                    }
                }
                flush();
                out += `\u001b[${r + 1};1H\u001b[2K` + line;
            }
            const cc = Math.min(cols, Math.max(1, caretCol));
            out += `\u001b[${caretRow + 1};${cc}H\u001b[?25h`;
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
            say(msg, "red");
        }
        function pushHelp() {
            say("Commands", "bold");
            for (const c of COMMANDS)
                say(`  ${c.cmd.padEnd(9)} ${c.desc}`, "default");
            say("Flags: --bail --filter <re> --concurrency <n> --timeout <ms>", "dim");
        }
        async function doInit(target = "aevora.json") {
            if (await fileExists(target)) {
                say(`already exists: ${target}`, "yellow");
                return;
            }
            try {
                await writeFile(target, STARTER_CONFIG, "utf8");
                sessionConfig = target;
                configTasks = 2;
                say(`created ${target}`, "green");
            }
            catch (err) {
                say(`error: ${err instanceof Error ? err.message : String(err)}`, "red");
            }
        }
        async function doUse(target) {
            if (!target) {
                say("usage: /use <config.json>", "red");
                return;
            }
            try {
                const cfg = await loadConfig(target);
                sessionConfig = target;
                configTasks = cfg.tasks.length;
                say(`using ${target} (${cfg.tasks.length} checks)`, "green");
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
                say(`error: ${err instanceof Error ? err.message : String(err)}`, "red");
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
                    say(`invalid filter regex "${opts.filter}"`, "red");
                    return;
                }
                tasks = tasks.filter((t) => re.test(t.name));
            }
            say(`checks in ${cfgPath}`, "bold");
            tasks.forEach((t, i) => {
                const line = logLine({ text: `${i + 1}. ${t.name}${t.skip ? " [skipped]" : ""}`, tone: "default" });
                line.children = [t.command];
                line.childTone = "dim";
                log.push(line);
            });
        }
        async function doRun(args) {
            if (busy) {
                say("still running, please wait…", "yellow");
                return;
            }
            let opts;
            try {
                opts = parseArgs(args);
            }
            catch (err) {
                say(`error: ${err instanceof Error ? err.message : String(err)}`, "red");
                return;
            }
            if (opts.version) {
                say(VERSION, "default");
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
                    say(`invalid filter regex "${opts.filter}"`, "red");
                    return;
                }
                tasks = tasks.filter((t) => re.test(t.name));
            }
            if (tasks.length === 0) {
                say("no tasks matched", "red");
                return;
            }
            sessionConfig = cfgPath;
            configTasks = config.tasks.length;
            busy = true;
            taskRows.clear();
            say(`running ${tasks.length} check${tasks.length === 1 ? "" : "s"} from ${cfgPath}`, "dim");
            render();
            try {
                const results = await runTasks(config, tasks, {
                    bail: opts.bail,
                    onStart: (task, index) => {
                        const row = logLine({ text: task.name, tone: "default", spin: true });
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
                say(parts.join(" · "), failed ? "red" : "green");
            }
            catch (err) {
                say(`error: ${err instanceof Error ? err.message : String(err)}`, "red");
            }
            finally {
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
                    say(VERSION, "default");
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
                        say(`unknown command: ${cmd} (try /help)`, "red");
            }
            render();
        }
        function submit() {
            const line = input.join("").trim();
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
            say("❯ " + line, "dim");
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
        const animTimer = setInterval(() => {
            frame = (frame + 1) % 100000;
            render();
        }, 90);
        timers.add(animTimer);
        say("Welcome back.", "default");
        say("AEVORA is initialized and ready.", "default");
        say("What are we building today?", "cyan");
        render();
        void loadInitial();
    });
}
