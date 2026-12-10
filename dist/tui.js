import { writeFile, access, readFile, mkdir } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { homedir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { VERSION, parseArgs } from "./cli.js";
import { loadConfig, ConfigError } from "./config.js";
import { runTasks } from "./runner.js";
import { createTheme, shouldUseColor, formatDuration } from "./util.js";
import { listenOnce, speak, stopListening, stopSpeaking, stopVoice, voiceSupported } from "./voice.js";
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
const DEFAULT_SIGNUP_URL = "https://alviya-fatima.github.io/AEVORA/";
const COMMANDS = [
    { cmd: "/run", desc: "Run checks (session config)" },
    { cmd: "/list", desc: "List checks without running" },
    { cmd: "/use", desc: "Use a config for this session" },
    { cmd: "/init", desc: "Create a starter aevora.json" },
    { cmd: "/new", desc: "New session  (ctrl+x n)" },
    { cmd: "/switch", desc: "Switch session  (ctrl+x l)" },
    { cmd: "/model", desc: "Switch model  (ctrl+x m)" },
    { cmd: "/editor", desc: "Open config in $EDITOR  (ctrl+x e)" },
    { cmd: "/stash", desc: "Stash / restore prompt  (ctrl+x s)" },
    { cmd: "/skills", desc: "List skills  (ctrl+x k)" },
    { cmd: "/voice", desc: "Toggle voice: speak to AEVORA  (ctrl+x v)" },
    { cmd: "/say", desc: "Speak text aloud (JARVIS voice)" },
    { cmd: "/move", desc: "Move to another project dir" },
    { cmd: "/account", desc: "Account status / login / logout" },
    { cmd: "/signup", desc: "Open the AEVORA signup page" },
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
        let sessions = [];
        let activeSession = 0;
        let account = null;
        let stash = "";
        let leader = false;
        let menu = false;
        let menuSel = 0;
        let notice = "";
        let noticeTone = "dim";
        let voiceEnabled = false;
        let listening = false;
        let voiceToken = 0;
        const taskRows = new Map();
        const timers = new Set();
        const decoder = new TextDecoder();
        let buf = "";
        let escTimer = null;
        let grid = [];
        let prevGrid = [];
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
        function colorTone(tone, text) {
            if (!theme.enabled)
                return text;
            const paint = (code) => `\u001b[${code}m${text}\u001b[0m`;
            switch (tone) {
                case "dim":
                    return paint("90");
                case "green":
                    return paint("92");
                case "cyan":
                    return paint("97");
                case "yellow":
                    return paint("37");
                case "red":
                case "bold":
                case "logo":
                    return paint("1;97");
                default:
                    return text;
            }
        }
        const LOGO_STOPS = [
            [30, 58, 138],
            [96, 165, 250],
            [219, 234, 254],
        ];
        const LOGO_SHADOW_NAVY = [15, 23, 42];
        const LOGO_SHADOW_BLACK = [10, 10, 10];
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
            const pulse = 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(frame * 0.32 + i * 0.22 + rowIdx * 0.8));
            r *= pulse;
            g *= pulse;
            bl *= pulse;
            const band = 8;
            const period = width + band * 2;
            const pos = (((frame * 1.15 + rowIdx * 2.6) % period) + period) % period;
            const tail = (((pos - i) % period) + period) % period;
            if (tail < 14) {
                const k2 = 1 - tail / 14;
                const dark = 0.8 * k2 * k2;
                r += (LOGO_SHADOW_NAVY[0] - r) * dark;
                g += (LOGO_SHADOW_NAVY[1] - g) * dark;
                bl += (LOGO_SHADOW_NAVY[2] - bl) * dark;
                if (tail < 4) {
                    const deep = (1 - tail / 4) * 0.8;
                    r += (LOGO_SHADOW_BLACK[0] - r) * deep;
                    g += (LOGO_SHADOW_BLACK[1] - g) * deep;
                    bl += (LOGO_SHADOW_BLACK[2] - bl) * deep;
                }
            }
            let boost = 0;
            const d = Math.abs(i - pos);
            if (d < band)
                boost = (1 - d / band) * 0.9;
            const pos2 = (((period * 1.5 - (frame * 0.85 - rowIdx * 1.7)) % period) + period) % period;
            const d2 = Math.abs(i - pos2);
            if (d2 < 5)
                boost = Math.max(boost, (1 - d2 / 5) * 0.5);
            r += (219 - r) * boost;
            g += (234 - g) * boost;
            bl += (254 - bl) * boost;
            return `38;2;${Math.round(r)};${Math.round(g)};${Math.round(bl)}`;
        }
        function initGrid(rows, cols) {
            grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: " ", tone: "default" })));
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
                    cells[c] = { ch: text[i], tone };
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
                    cells[c] = { ch: text[i], tone: "default", color: colorFn(i) };
            }
        }
        function centeredColor(row, left, right, text, rowIdx = 0, rowCount = 1) {
            const width = right - left + 1;
            if (width <= 0)
                return;
            const t = text.length > width ? text.slice(0, width) : text;
            putColor(row, left + Math.floor((width - t.length) / 2), t, (i) => logoColor(i, t.length, rowIdx, rowCount));
        }
        function hline(row, c1, c2, ch = "─", tone = "dim") {
            if (row < 0 || row >= grid.length)
                return;
            const cells = grid[row];
            if (!cells)
                return;
            for (let c = c1; c <= c2; c++) {
                if (c >= 0 && c < cells.length)
                    cells[c] = { ch, tone };
            }
        }
        function vline(col, r1, r2, ch = "│", tone = "dim") {
            for (let r = r1; r <= r2; r++) {
                if (r < 0 || r >= grid.length)
                    continue;
                const cells = grid[r];
                if (cells && col >= 0 && col < cells.length)
                    cells[col] = { ch, tone };
            }
        }
        function drawBox(top, left, bottom, right, tone = "dim") {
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
        function paletteItems() {
            const display = input.join("");
            if (!display.startsWith("/") || display.includes(" "))
                return [];
            const q = display.toLowerCase();
            return COMMANDS.filter((c) => c.cmd.startsWith(q));
        }
        function frameColor(coord, total) {
            const n = ((coord % total) + total) % total;
            const t = total <= 1 ? 0 : n / total;
            const seg = t * (LOGO_STOPS.length - 1);
            const k = Math.min(LOGO_STOPS.length - 2, Math.floor(seg));
            const f = seg - k;
            const a = LOGO_STOPS[k];
            const b = LOGO_STOPS[k + 1];
            let r = a[0] + (b[0] - a[0]) * f;
            let g = a[1] + (b[1] - a[1]) * f;
            let bl = a[2] + (b[2] - a[2]) * f;
            const pulse = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(frame * 0.3 + n * 0.35));
            r *= pulse;
            g *= pulse;
            bl *= pulse;
            const period = total + 18;
            const pos = (((frame * 1.3) % period) + period) % period;
            const d = Math.abs(n - pos);
            const boost = d < 6 ? (1 - d / 6) * 0.9 : 0;
            r += (219 - r) * boost;
            g += (234 - g) * boost;
            bl += (254 - bl) * boost;
            return `38;2;${Math.round(r)};${Math.round(g)};${Math.round(bl)}`;
        }
        function formatDate(iso) {
            const d = new Date(iso);
            if (Number.isNaN(d.getTime()))
                return iso.slice(0, 16);
            const p = (n) => String(n).padStart(2, "0");
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
        }
        function drawSidebar(top, bottom, left, right) {
            drawBox(top, left, bottom, right, "dim");
            put(top + 1, left + 2, "Previous Sessions", "bold");
            hline(top + 2, left + 1, right - 1, "─", "dim");
            const max = Math.max(0, bottom - (top + 3));
            sessions.slice(0, max).forEach((s, i) => {
                const row = top + 3 + i;
                const active = i === activeSession;
                put(row, left + 2, "•", active ? "green" : "dim");
                put(row, left + 4, formatDate(s.at), active ? "default" : "dim");
            });
        }
        function drawScreen(rows, cols) {
            const conn = "connected";
            const connCol = Math.max(2, cols - conn.length - 1);
            put(0, connCol - 2, "•", "green");
            put(0, connCol, conn, "dim");
            if (voiceEnabled) {
                const label = listening ? "◉ listening" : "◉ voice";
                put(0, 1, label, listening ? "green" : "dim");
            }
            const showSide = cols >= 80 && rows >= 18;
            const sideW = showSide ? 22 : 0;
            const contentL = showSide ? sideW + 1 : 0;
            const contentR = cols - 2;
            const contentW = contentR - contentL + 1;
            if (showSide)
                drawSidebar(1, Math.max(1, rows - 2), 0, sideW - 1);
            if (notice)
                centered(1, contentL, contentR, notice, noticeTone);
            const subtitle = "I'm your JARVIS I can do anything for you, ask me...?";
            const lines = logoLines();
            const showLogo = contentW >= LOGO_WIDTH + 2 && rows >= 15;
            const blockHeight = showLogo ? lines.length + 4 : 4;
            let row = Math.max(1, Math.floor((rows - blockHeight) / 2));
            if (showLogo) {
                lines.forEach((line, idx) => centeredColor(row++, contentL, contentR, line, idx, lines.length));
                row++;
            }
            else {
                centered(row++, contentL, contentR, "◢ AEVORA", "logo");
                row++;
            }
            centered(row++, contentL, contentR, subtitle, "dim");
            row++;
            const boxTop = row;
            const inputRow = boxTop + 1;
            const boxBottom = boxTop + 2;
            const boxW = Math.min(contentW, Math.max(30, Math.floor(contentW * 0.6)));
            const left = contentL + Math.floor((contentW - boxW) / 2);
            const right = left + boxW - 1;
            const items = paletteItems();
            if (items.length > 0) {
                const max = Math.min(items.length, 4, Math.max(0, boxTop - 2));
                for (let i = 0; i < max; i++) {
                    const item = items[i];
                    const sel = i === paletteSel;
                    const marker = sel ? "❯ " : "  ";
                    const cmd = item.cmd.padEnd(9, " ");
                    const prow = boxTop - max + i;
                    put(prow, left + 2, marker, sel ? "cyan" : "dim");
                    put(prow, left + 4, cmd, sel ? "logo" : "default");
                    put(prow, left + 14, item.desc.slice(0, Math.max(0, boxW - 16)), "dim");
                }
            }
            const total = 2 * (boxW + 3) - 4;
            const borderSet = (r, c, ch, coord) => {
                const cells = grid[r];
                if (!cells || c < 0 || c >= cells.length)
                    return;
                cells[c] = { ch, tone: "default", color: frameColor(coord, total) };
            };
            for (let x = 0; x < boxW; x++) {
                borderSet(boxTop, left + x, x === 0 ? "┌" : x === boxW - 1 ? "┐" : "─", x);
            }
            borderSet(inputRow, right, "│", boxW);
            for (let x = boxW - 1; x >= 0; x--) {
                borderSet(boxBottom, left + x, x === boxW - 1 ? "┘" : x === 0 ? "└" : "─", boxW + 1 + (boxW - 1 - x));
            }
            borderSet(inputRow, left, "│", total - 1);
            const display = input.join("");
            const maxInput = Math.max(0, boxW - 6);
            const shown = display.length > maxInput ? display.slice(-maxInput) : display;
            put(inputRow, left + 2, "> ", "cyan");
            if (shown) {
                put(inputRow, left + 4, shown, "default");
            }
            else {
                put(inputRow, left + 4, "Ask AEVORA anything...", "dim");
            }
            caretRow = inputRow;
            caretCol = left + 5 + shown.length;
            centered(rows - 1, contentL, contentR, "Ctrl+P  all commands", "dim");
            if (menu) {
                const n = COMMANDS.length;
                const w = Math.min(contentW - 2, 64);
                const h = n + 4;
                const mTop = Math.max(1, Math.min(rows - h - 1, Math.floor((rows - h) / 2)));
                const mLeft = contentL + Math.floor((contentW - w) / 2);
                const mRight = mLeft + w - 1;
                const mBottom = mTop + h - 1;
                for (let r = mTop; r <= mBottom; r++) {
                    for (let cc = mLeft; cc <= mRight; cc++)
                        put(r, cc, " ", "default");
                }
                drawBox(mTop, mLeft, mBottom, mRight, "dim");
                put(mTop, mLeft + 2, " Commands ", "bold");
                COMMANDS.forEach((item, i) => {
                    const row = mTop + 2 + i;
                    if (row >= mBottom)
                        return;
                    const sel = i === menuSel;
                    put(row, mLeft + 2, sel ? "❯ " : "  ", sel ? "cyan" : "dim");
                    put(row, mLeft + 4, item.cmd.padEnd(9, " "), sel ? "logo" : "default");
                    put(row, mLeft + 13, item.desc.slice(0, Math.max(0, w - 15)), sel ? "default" : "dim");
                });
                centered(mBottom - 1, mLeft, mRight, "↑/↓ select   Enter apply   Esc close", "dim");
            }
        }
        function cellSame(a, b) {
            if (!a || !b)
                return false;
            return a.ch === b.ch && a.tone === b.tone && a.color === b.color;
        }
        function styled(tone, color, text) {
            if (!text)
                return "";
            return color && theme.enabled ? `\u001b[${color}m${text}\u001b[0m` : colorTone(tone, text);
        }
        function render() {
            if (cleaned)
                return;
            const cols = Math.max(20, process.stdout.columns || 80);
            const rows = Math.max(8, process.stdout.rows || 24);
            initGrid(rows, cols);
            drawScreen(rows, cols);
            const outCols = Math.max(1, cols - 1);
            const full = prevGrid.length !== rows || (prevGrid[0]?.length ?? 0) !== cols;
            let out = "\u001b[?2026h\u001b[?7l\u001b[?25l";
            if (full)
                out += "\u001b[H\u001b[2J";
            for (let r = 0; r < rows; r++) {
                const cells = grid[r];
                const rowPrev = prevGrid[r];
                let c = 0;
                while (c < outCols) {
                    if (!full && cellSame(cells[c], rowPrev?.[c])) {
                        c++;
                        continue;
                    }
                    const start = c;
                    const tone = cells[c].tone;
                    const color = cells[c].color;
                    let text = "";
                    while (c < outCols) {
                        const cell = cells[c];
                        if (!full && cellSame(cell, rowPrev?.[c]))
                            break;
                        if (cell.tone !== tone || cell.color !== color)
                            break;
                        text += cell.ch;
                        c++;
                    }
                    out += `\u001b[${r + 1};${start + 1}H` + styled(tone, color, text);
                }
            }
            if (menu) {
                out += "\u001b[?25l\u001b[?7h\u001b[?2026l";
            }
            else {
                const cc = Math.min(outCols, Math.max(1, caretCol));
                out += `\u001b[${caretRow + 1};${cc}H\u001b[?25h\u001b[?7h\u001b[?2026l`;
            }
            process.stdout.write(out);
            prevGrid = grid;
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
            if (menu) {
                menuSel = (menuSel - 1 + COMMANDS.length) % COMMANDS.length;
                render();
                return;
            }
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
            if (menu) {
                menuSel = (menuSel + 1) % COMMANDS.length;
                render();
                return;
            }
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
            if (menu) {
                menu = false;
                menuSel = 0;
                render();
                return;
            }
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
            try {
                stopVoice();
            }
            catch {
                /* ignore */
            }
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
            say("Leader: Ctrl+X then l=switch n=new m=model e=editor s=stash k=skills v=voice", "dim");
            say("Flags: --bail --filter <re> --concurrency <n> --timeout <ms>", "dim");
        }
        function newSession() {
            addSession();
            void persistSessions();
            log = [];
            input = [];
            caret = 0;
            paletteSel = 0;
            notice = "New session started";
            noticeTone = "green";
        }
        function switchSession() {
            if (sessions.length === 0) {
                notice = "No sessions recorded";
                noticeTone = "yellow";
                return;
            }
            activeSession = (activeSession + 1) % sessions.length;
            const s = sessions[activeSession];
            notice = `Session ${formatDate(s.at)}${s.cwd ? "  " + s.cwd : ""}`;
            noticeTone = "dim";
        }
        function switchModel() {
            notice = "Switch model: no models configured in AEVORA";
            noticeTone = "yellow";
        }
        function stashPrompt() {
            if (input.length === 0 && stash) {
                input = Array.from(stash);
                caret = input.length;
                stash = "";
                notice = "Prompt restored";
                noticeTone = "green";
            }
            else {
                stash = input.join("");
                input = [];
                caret = 0;
                notice = stash ? "Prompt stashed" : "Nothing to stash";
                noticeTone = stash ? "dim" : "yellow";
            }
        }
        function showSkills() {
            notice = "Skills: none configured in AEVORA";
            noticeTone = "yellow";
        }
        function doSay(text) {
            const value = text.trim();
            if (!value) {
                notice = "usage: /say <text>";
                noticeTone = "yellow";
                return;
            }
            speak(value);
            notice = "Speaking…";
            noticeTone = "dim";
        }
        async function toggleVoice() {
            if (voiceEnabled) {
                voiceEnabled = false;
                voiceToken += 1;
                listening = false;
                stopListening();
                stopSpeaking();
                notice = "Voice off";
                noticeTone = "dim";
                render();
                return;
            }
            if (!account) {
                notice = "Sign in to use voice: /account login <token>";
                noticeTone = "yellow";
                render();
                return;
            }
            if (!voiceSupported()) {
                notice = "Voice input needs Windows speech (System.Speech); /say works elsewhere";
                noticeTone = "yellow";
                render();
                return;
            }
            voiceEnabled = true;
            notice = "Voice on — speak to AEVORA";
            noticeTone = "green";
            render();
            startListening();
        }
        function startListening() {
            if (!voiceEnabled)
                return;
            const token = ++voiceToken;
            listening = true;
            render();
            void listenOnce(8000)
                .then((text) => {
                if (token !== voiceToken || !voiceEnabled)
                    return;
                listening = false;
                if (text) {
                    handleVoiceInput(text, token);
                }
                else {
                    render();
                    scheduleListen(token, 350);
                }
            })
                .catch((err) => {
                if (token !== voiceToken)
                    return;
                listening = false;
                voiceEnabled = false;
                const message = err instanceof Error ? err.message : "speech recognition failed";
                notice = `Voice error: ${message}`;
                noticeTone = "red";
                render();
            });
        }
        function scheduleListen(token, delay) {
            const timer = setTimeout(() => {
                timers.delete(timer);
                if (token === voiceToken && voiceEnabled)
                    startListening();
            }, delay);
            timers.add(timer);
        }
        function handleVoiceInput(text, token) {
            const heard = text.trim();
            notice = `heard: ${heard}`;
            noticeTone = "dim";
            const reply = runVoiceCommand(heard);
            if (reply)
                speak(reply);
            render();
            if (token === voiceToken && voiceEnabled)
                scheduleListen(token, reply ? 800 : 300);
        }
        function runVoiceCommand(text) {
            const lower = text.toLowerCase().replace(/[.!?,]+$/g, "").trim();
            if (!lower)
                return "";
            if (text.startsWith("/")) {
                input = Array.from(text);
                caret = input.length;
                submit();
                return "Done.";
            }
            if (/^(hi|hello|hey|yo|good (morning|afternoon|evening))\b/.test(lower)) {
                return "Hello. AEVORA online. How can I help?";
            }
            if (/\b(who|what) are you\b/.test(lower)) {
                return "I'm AEVORA, your local harness. I run checks and keep your sessions, configs, and prompts together.";
            }
            if (/\b(help|what can you do)\b/.test(lower)) {
                return "I can run checks, list them, start a new session, switch sessions, open the editor, stash a prompt, or tell the time. Say run, list, new session, switch, editor, or stash.";
            }
            if (/\b(time|clock)\b/.test(lower)) {
                return `It's ${new Date().toLocaleTimeString()}.`;
            }
            if (/^(stop|goodbye|bye|stand by|standby|power off|shut down)$/.test(lower)) {
                void toggleVoice();
                return "Standing by.";
            }
            if (/\b(quit|exit|close)\b/.test(lower)) {
                requestQuit();
                return "";
            }
            if (/\b(run|start|execute|test|check)\b/.test(lower)) {
                void doRun([]);
                return "Running your checks now.";
            }
            if (/\b(list|show)\b/.test(lower)) {
                void doList([]);
                return "Here are your checks.";
            }
            if (/\b(new session|new conversation|fresh session|restart)\b/.test(lower)) {
                newSession();
                return "Started a new session.";
            }
            if (/\b(switch|next session|other session)\b/.test(lower)) {
                switchSession();
                return "Switching session.";
            }
            if (/\b(model)\b/.test(lower)) {
                switchModel();
                return "Model switching is a placeholder right now.";
            }
            if (/\b(editor|edit)\b/.test(lower)) {
                openEditor();
                return "Opening your editor.";
            }
            if (/\b(stash|save prompt)\b/.test(lower)) {
                stashPrompt();
                return "Prompt stashed.";
            }
            if (/\b(skills)\b/.test(lower)) {
                showSkills();
                return "Listing skills.";
            }
            if (/\b(clear|clean|wipe)\b/.test(lower)) {
                log = [];
                return "Cleared the activity log.";
            }
            if (/\b(account|sign in|log in|login)\b/.test(lower)) {
                doAccount(["status"]);
                return account ? "Your account is connected." : "No account connected. Open the signup page or run account login.";
            }
            input = Array.from(text);
            caret = input.length;
            return "I didn't recognize a command, so I put that in your prompt.";
        }
        function openMenu() {
            menu = true;
            menuSel = 0;
            notice = "";
            render();
        }
        function applyMenu() {
            const item = COMMANDS[menuSel];
            menu = false;
            if (!item) {
                render();
                return;
            }
            if (item.cmd === "/use" || item.cmd === "/move") {
                setInput(item.cmd + " ");
                return;
            }
            render();
            void dispatch(item.cmd);
        }
        function openEditor() {
            const editor = process.env.EDITOR || process.env.VISUAL || (process.platform === "win32" ? "notepad" : "vi");
            const file = sessionConfig ?? "aevora.json";
            buf = "";
            try {
                process.stdin.setRawMode(false);
            }
            catch {
                /* ignore */
            }
            process.stdin.pause();
            process.stdout.write("\u001b[?25h\u001b[?1049l");
            let error;
            try {
                const res = spawnSync(`${editor} "${file}"`, { stdio: "inherit", shell: true });
                if (res.error)
                    error = res.error.message;
            }
            catch (err) {
                error = err instanceof Error ? err.message : String(err);
            }
            process.stdout.write("\u001b[?1049h\u001b[2J\u001b[H");
            try {
                process.stdin.setRawMode(true);
            }
            catch {
                /* ignore */
            }
            process.stdin.resume();
            prevGrid = [];
            notice = error ? `Editor failed: ${error}` : `Edited ${file}`;
            noticeTone = error ? "red" : "green";
            render();
        }
        function doMove(dir) {
            if (!dir) {
                notice = "Usage: /move <project dir>";
                noticeTone = "red";
                return;
            }
            const target = resolvePath(dir);
            try {
                process.chdir(target);
            }
            catch {
                notice = `cannot move to ${target}`;
                noticeTone = "red";
                return;
            }
            addSession();
            void persistSessions();
            notice = `Moved to ${target}`;
            noticeTone = "green";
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
                case "new":
                    newSession();
                    break;
                case "switch":
                case "sessions":
                    switchSession();
                    break;
                case "model":
                    switchModel();
                    break;
                case "stash":
                    stashPrompt();
                    break;
                case "skills":
                    showSkills();
                    break;
                case "voice":
                    void toggleVoice();
                    break;
                case "say":
                    doSay(rest.join(" "));
                    break;
                case "editor":
                case "edit":
                    openEditor();
                    break;
                case "move":
                case "cd":
                    doMove(rest[0]);
                    break;
                case "account":
                    doAccount(rest);
                    break;
                case "signup":
                    openSignup();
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
            if (menu) {
                applyMenu();
                return;
            }
            const line = input.join("").trim();
            input = [];
            caret = 0;
            paletteSel = 0;
            notice = "";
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
                if (leader) {
                    leader = false;
                    if (c === "\u001b")
                        continue;
                    buf = buf.slice(1);
                    const key = c.toLowerCase();
                    if (key === "l")
                        switchSession();
                    else if (key === "n")
                        newSession();
                    else if (key === "m")
                        switchModel();
                    else if (key === "e")
                        openEditor();
                    else if (key === "s")
                        stashPrompt();
                    else if (key === "k")
                        showSkills();
                    else if (key === "v")
                        void toggleVoice();
                    render();
                    continue;
                }
                if (c === "\u0018") {
                    buf = buf.slice(1);
                    leader = true;
                    notice = "Ctrl+X …";
                    noticeTone = "dim";
                    render();
                    continue;
                }
                if (c === "\u0010") {
                    buf = buf.slice(1);
                    if (menu) {
                        menu = false;
                        menuSel = 0;
                        render();
                    }
                    else {
                        openMenu();
                    }
                    continue;
                }
                if (menu && c !== "\u001b" && c !== "\r" && c !== "\n" && c !== "\u0003") {
                    buf = buf.slice(1);
                    continue;
                }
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
        function sessionFile() {
            return join(homedir(), ".aevora", "sessions.json");
        }
        async function loadSessions() {
            try {
                const raw = await readFile(sessionFile(), "utf8");
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    sessions = parsed.filter((s) => Boolean(s) && typeof s.at === "string");
                }
            }
            catch {
                sessions = [];
            }
        }
        async function persistSessions() {
            try {
                await mkdir(join(homedir(), ".aevora"), { recursive: true });
                await writeFile(sessionFile(), JSON.stringify(sessions, null, 2));
            }
            catch {
                /* best effort */
            }
        }
        function addSession() {
            const record = { at: new Date().toISOString(), cwd: process.cwd() };
            sessions = [record, ...sessions].slice(0, 50);
            activeSession = 0;
        }
        async function recordSession() {
            addSession();
            await persistSessions();
        }
        function accountFile() {
            return join(homedir(), ".aevora", "account.json");
        }
        function stateFile() {
            return join(homedir(), ".aevora", "state.json");
        }
        async function loadAccount() {
            try {
                const raw = await readFile(accountFile(), "utf8");
                const p = JSON.parse(raw);
                if (p && typeof p.token === "string" && p.token) {
                    account = {
                        token: p.token,
                        email: typeof p.email === "string" ? p.email : undefined,
                        at: typeof p.at === "string" ? p.at : undefined,
                    };
                }
                else {
                    account = null;
                }
            }
            catch {
                account = null;
            }
        }
        async function saveAccount() {
            try {
                await mkdir(join(homedir(), ".aevora"), { recursive: true });
                await writeFile(accountFile(), JSON.stringify(account ?? {}, null, 2));
            }
            catch {
                /* best effort */
            }
        }
        async function loadOnboarded() {
            try {
                const raw = await readFile(stateFile(), "utf8");
                const p = JSON.parse(raw);
                return Boolean(p && p.onboarded);
            }
            catch {
                return false;
            }
        }
        async function markOnboarded() {
            try {
                await mkdir(join(homedir(), ".aevora"), { recursive: true });
                await writeFile(stateFile(), JSON.stringify({ onboarded: true }, null, 2));
            }
            catch {
                /* best effort */
            }
        }
        function signupUrl() {
            const raw = process.env.AEVORA_SIGNUP_URL || DEFAULT_SIGNUP_URL;
            if (!raw)
                return "";
            try {
                const u = new URL(raw);
                if (u.protocol !== "http:" && u.protocol !== "https:")
                    return "";
                return u.toString();
            }
            catch {
                return "";
            }
        }
        function openBrowser(url) {
            try {
                if (process.platform === "win32") {
                    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
                }
                else if (process.platform === "darwin") {
                    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
                }
                else {
                    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
                }
            }
            catch {
                /* best effort */
            }
        }
        function openSignup() {
            const url = signupUrl();
            if (!url) {
                notice = "Set AEVORA_SIGNUP_URL to open the AEVORA signup page";
                noticeTone = "yellow";
                return;
            }
            openBrowser(url);
            notice = "Opening AEVORA signup in your browser";
            noticeTone = "dim";
        }
        function doAccount(args) {
            const sub = (args[0] ?? "status").toLowerCase();
            if (sub === "login") {
                const token = args[1];
                if (!token) {
                    notice = "usage: /account login <token>";
                    noticeTone = "red";
                    return;
                }
                account = { token, at: new Date().toISOString() };
                void saveAccount();
                notice = "Account connected";
                noticeTone = "green";
                return;
            }
            if (sub === "logout") {
                account = null;
                void saveAccount();
                notice = "Account disconnected";
                noticeTone = "yellow";
                return;
            }
            if (sub === "signup" || sub === "create" || sub === "open") {
                openSignup();
                return;
            }
            if (sub === "sync") {
                notice = "Sync needs AEVORA_API_URL and a hosted backend (not configured)";
                noticeTone = "yellow";
                return;
            }
            notice = account ? "Account: connected" : "Account: not connected — /account login <token>";
            noticeTone = account ? "green" : "dim";
        }
        async function initAccount() {
            await loadAccount();
            if (account)
                return;
            const onboarded = await loadOnboarded();
            if (!onboarded) {
                const url = signupUrl();
                if (url) {
                    openBrowser(url);
                    notice = "Create your AEVORA account, then run /account login <token>";
                    noticeTone = "dim";
                    await markOnboarded();
                }
                else {
                    notice = "First run: set AEVORA_SIGNUP_URL, then /account login <token>";
                    noticeTone = "yellow";
                }
                return;
            }
            notice = "No account connected — /account login <token>";
            noticeTone = "dim";
        }
        async function loadInitial() {
            await loadSessions();
            await recordSession();
            await initAccount();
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
            frame += 2 / 3;
            render();
        }, 60);
        timers.add(animTimer);
        say("Welcome back.", "default");
        say("AEVORA is initialized and ready.", "default");
        say("What are we building today?", "cyan");
        render();
        void loadInitial();
    });
}
