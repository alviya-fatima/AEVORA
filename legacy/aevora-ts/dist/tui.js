import { writeFile, access, readFile, mkdir } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { homedir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { VERSION, parseArgs } from "./cli.js";
import { loadConfig, ConfigError } from "./config.js";
import { runTasks } from "./runner.js";
import { createTheme, shouldUseColor, formatDuration } from "./util.js";
import { DEFAULT_VOICE_STYLE, normalizeVoiceStyle, startVoiceListener, speak, stopSpeaking, stopVoice, voiceStatus, voiceSupported, } from "./voice.js";
import { Assistant } from "./assistant.js";
import { resolveBrain } from "./brain.js";
import { knownFolder, summarizeOutput } from "./actions.js";
import { appendMessage, chatLabel, createChat, emptyHistory, normalizeHistory, renameChat, toConversation, upsertChat, } from "./history.js";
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
const DEFAULT_SITE_URL = "https://alviya-fatima.github.io/AEVORA/";
const SITE_LABEL = "alviya-fatima.github.io/AEVORA";
const COMMANDS = [
    { cmd: "/run", desc: "Run checks (session config)" },
    { cmd: "/list", desc: "List checks without running" },
    { cmd: "/use", desc: "Use a config for this session" },
    { cmd: "/init", desc: "Create a starter aevora.json" },
    { cmd: "/new", desc: "New chat  (ctrl+x n)" },
    { cmd: "/history", desc: "Browse & resume older chats  (ctrl+x h)" },
    { cmd: "/switch", desc: "Switch chat  (ctrl+x l)" },
    { cmd: "/rename", desc: "Rename the current chat" },
    { cmd: "/model", desc: "Show AI brain status  (ctrl+x m)" },
    { cmd: "/editor", desc: "Open config in $EDITOR  (ctrl+x e)" },
    { cmd: "/stash", desc: "Stash / restore prompt  (ctrl+x s)" },
    { cmd: "/skills", desc: "List skills  (ctrl+x k)" },
    { cmd: "/voice", desc: "Voice mode on/off · /voice male|female" },
    { cmd: "/say", desc: "Speak text aloud (JARVIS voice)" },
    { cmd: "/customize", desc: "Voice style & customization coming soon" },
    { cmd: "/move", desc: "Move to another project dir" },
    { cmd: "/account", desc: "Account status / login / logout (optional)" },
    { cmd: "/signup", desc: "Open official website (guide + signup)" },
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
        let historyState = emptyHistory();
        let currentChat = createChat(process.cwd());
        let historyOpen = false;
        let historySel = 0;
        let historyScroll = 0;
        let historySaveChain = Promise.resolve();
        let pendingChat = null;
        let account = null;
        let uiState = {};
        let voiceStyle = DEFAULT_VOICE_STYLE;
        let stash = "";
        let leader = false;
        let menu = false;
        let menuSel = 0;
        let notice = "";
        let noticeTone = "dim";
        let voiceEnabled = false;
        let listening = false;
        let speaking = false;
        let voiceThinking = false;
        let voiceToken = 0;
        let lastSpokenAt = 0;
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
            if (log.length > 400)
                log = log.slice(-300);
        }
        const brain = resolveBrain();
        const assistant = new Assistant(brain, {
            onCommand: (command) => {
                say(`$ ${command}`, "cyan");
                recordMessage("command", command);
                render();
            },
            onOutput: (result) => {
                appendShellResult(result);
                recordShellOutput(result);
                render();
            },
            onStatus: (text) => {
                say(text, "dim");
                render();
            },
            onTimer: (timer) => scheduleTimer(timer),
            onTuiCommand: (text) => handleTuiCommand(text),
            getCwd: () => process.cwd(),
            getConversation: () => toConversation(currentChat.messages),
        });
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
            put(top + 1, left + 2, "Chat History", "bold");
            hline(top + 2, left + 1, right - 1, "─", "dim");
            const max = Math.max(0, bottom - (top + 3));
            if (historyState.chats.length === 0) {
                put(top + 3, left + 2, "No saved chats", "dim");
                return;
            }
            const titleW = Math.max(4, right - (left + 4) - 1);
            historyState.chats.slice(0, max).forEach((chat, i) => {
                const row = top + 3 + i;
                const active = chat.id === currentChat.id;
                put(row, left + 2, active ? "▸" : "•", active ? "green" : "dim");
                const title = chatLabel(chat);
                const fitted = title.length > titleW ? title.slice(0, titleW - 1) + "…" : title;
                put(row, left + 4, fitted, active ? "default" : "dim");
            });
        }
        function drawHistoryPicker(rows, contentL, contentR) {
            const chats = historyState.chats;
            const contentW = contentR - contentL + 1;
            const w = Math.min(contentW - 2, 76);
            const visible = Math.max(4, Math.min(chats.length, 12, rows - 8));
            if (historySel < historyScroll)
                historyScroll = historySel;
            if (historySel >= historyScroll + visible)
                historyScroll = historySel - visible + 1;
            const maxStart = Math.max(0, chats.length - visible);
            historyScroll = Math.max(0, Math.min(maxStart, historyScroll));
            const h = visible + 4;
            const pTop = Math.max(1, Math.min(rows - h - 1, Math.floor((rows - h) / 2)));
            const pLeft = contentL + Math.floor((contentW - w) / 2);
            const pRight = pLeft + w - 1;
            const pBottom = pTop + h - 1;
            for (let r = pTop; r <= pBottom; r++) {
                for (let cc = pLeft; cc <= pRight; cc++)
                    put(r, cc, " ", "default");
            }
            drawBox(pTop, pLeft, pBottom, pRight, "dim");
            put(pTop, pLeft + 2, ` Chat history (${chats.length}) `, "bold");
            for (let i = 0; i < visible; i++) {
                const idx = historyScroll + i;
                const chat = chats[idx];
                if (!chat)
                    break;
                const row = pTop + 2 + i;
                const sel = idx === historySel;
                const active = chat.id === currentChat.id;
                put(row, pLeft + 2, sel ? "❯ " : active ? "▸ " : "  ", sel ? "cyan" : active ? "green" : "dim");
                const meta = `${formatDate(chat.updatedAt).slice(5, 16)} · ${chat.messages.length}m`;
                const showMeta = w >= 44 && meta.length + 2 <= w;
                const titleW = Math.max(6, w - 8 - (showMeta ? meta.length + 2 : 0));
                const title = chatLabel(chat);
                const fitted = title.length > titleW ? title.slice(0, titleW - 1) + "…" : title;
                put(row, pLeft + 4, fitted, sel ? "default" : "dim");
                if (showMeta)
                    put(row, pRight - 1 - meta.length, meta, "dim");
            }
            if (chats.length === 0)
                put(pTop + 2, pLeft + 4, "No saved chats yet", "dim");
            centered(pBottom - 1, pLeft, pRight, "↑/↓ select   Enter resume   Esc close", "dim");
        }
        function drawLog(top, bottom, left, right) {
            const avail = bottom - top + 1;
            const width = right - left + 1;
            if (avail <= 0 || width < 8 || log.length === 0)
                return;
            const entries = [];
            for (const line of log) {
                const spinner = line.spin ? SPIN[Math.floor(frame) % SPIN.length] + " " : "";
                const mark = line.mark ? line.mark + " " : "";
                const time = line.time ? line.time + " " : "";
                const suffix = line.suffix ? "  " + line.suffix : "";
                entries.push({ text: `${time}${mark}${spinner}${line.text}${suffix}`, tone: line.tone });
                if (line.children) {
                    for (const child of line.children) {
                        entries.push({ text: "  " + child, tone: line.childTone ?? "dim" });
                    }
                }
            }
            const shown = entries.slice(-avail);
            const start = top + Math.max(0, avail - shown.length);
            shown.forEach((entry, i) => {
                const clean = entry.text.replace(/\t/g, "  ").replace(/\r/g, "");
                const fitted = clean.length > width ? clean.slice(0, Math.max(0, width - 1)) + "…" : clean;
                put(start + i, left, fitted, entry.tone);
            });
        }
        function drawScreen(rows, cols) {
            const conn = "connected";
            const connCol = Math.max(2, cols - conn.length - 1);
            put(0, connCol - 2, "•", "green");
            put(0, connCol, conn, "dim");
            if (voiceEnabled) {
                const label = speaking
                    ? "◉ speaking"
                    : voiceThinking
                        ? "◉ working"
                        : listening
                            ? "◉ listening"
                            : "◉ voice";
                put(0, 1, label, speaking || voiceThinking || listening ? "green" : "dim");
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
            drawLog(boxBottom + 2, rows - 2, contentL + 2, contentR - 2);
            if (menu) {
                const n = COMMANDS.length;
                const visible = Math.max(6, Math.min(n, rows - 8));
                const start = Math.max(0, Math.min(n - visible, menuSel - Math.floor(visible / 2)));
                const w = Math.min(contentW - 2, 64);
                const h = visible + 4;
                const mTop = Math.max(1, Math.min(rows - h - 1, Math.floor((rows - h) / 2)));
                const mLeft = contentL + Math.floor((contentW - w) / 2);
                const mRight = mLeft + w - 1;
                const mBottom = mTop + h - 1;
                for (let r = mTop; r <= mBottom; r++) {
                    for (let cc = mLeft; cc <= mRight; cc++)
                        put(r, cc, " ", "default");
                }
                drawBox(mTop, mLeft, mBottom, mRight, "dim");
                put(mTop, mLeft + 2, n > visible ? ` Commands ${menuSel + 1}/${n} ` : " Commands ", "bold");
                for (let i = 0; i < visible; i++) {
                    const idx = start + i;
                    const item = COMMANDS[idx];
                    if (!item)
                        break;
                    const row = mTop + 2 + i;
                    if (row >= mBottom)
                        break;
                    const sel = idx === menuSel;
                    put(row, mLeft + 2, sel ? "❯ " : "  ", sel ? "cyan" : "dim");
                    put(row, mLeft + 4, item.cmd.padEnd(10, " "), sel ? "logo" : "default");
                    put(row, mLeft + 14, item.desc.slice(0, Math.max(0, w - 16)), sel ? "default" : "dim");
                }
                centered(mBottom - 1, mLeft, mRight, "↑/↓ select   Enter apply   Esc close", "dim");
            }
            if (historyOpen)
                drawHistoryPicker(rows, contentL, contentR);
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
            if (historyOpen) {
                const total = historyState.chats.length;
                if (total > 0)
                    historySel = (historySel - 1 + total) % total;
                render();
                return;
            }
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
            if (historyOpen) {
                const total = historyState.chats.length;
                if (total > 0)
                    historySel = (historySel + 1) % total;
                render();
                return;
            }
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
            if (historyOpen || menu)
                return;
            const items = paletteItems();
            if (items.length === 0)
                return;
            const sel = items[Math.min(paletteSel, items.length - 1)];
            if (sel)
                setInput(sel.cmd + " ");
        }
        function handleEsc() {
            if (historyOpen) {
                historyOpen = false;
                render();
                return;
            }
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
            if (currentChat.messages.length > 0) {
                upsertChat(historyState, currentChat);
                persistHistory();
            }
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
            return msg;
        }
        function pushHelp() {
            say("Commands", "bold");
            for (const c of COMMANDS)
                say(`  ${c.cmd.padEnd(10)} ${c.desc}`, "default");
            say("Leader: Ctrl+X then l=switch h=history n=new m=model e=editor s=stash k=skills v=voice", "dim");
            say("Chats: saved & auto-titled from your first request — /history or Ctrl+X h to browse & resume, /rename <title>", "dim");
            say("Voice style: /voice female | /voice male · /customize · ElevenLabs via ELEVENLABS_API_KEY (falls back to system speech)", "dim");
            say(`Official website & guide: ${SITE_LABEL} — say "guide" or run /signup to open it`, "dim");
            say("Flags: --bail --filter <re> --concurrency <n> --timeout <ms>", "dim");
            say("Voice / assistant: just ask naturally, typed or spoken. Examples:", "bold");
            say('  "open downloads" · "create folder notes on desktop" · "what\'s my battery"', "dim");
            say('  "weather in London" · "set a timer for 5 minutes" · "run git status" · "lock the computer"', "dim");
            say("Dangerous actions ask first: confirm or cancel. Brain auto-detects Grok CLI, Codex CLI, or an API key.", "dim");
            say("Brain override: AEVORA_BRAIN=auto|grok|codex|api|off; API via AEVORA_LLM_URL / AEVORA_LLM_API_KEY / AEVORA_LLM_MODEL.", "dim");
        }
        function historyFile() {
            return join(homedir(), ".aevora", "history.json");
        }
        async function loadHistory() {
            try {
                const raw = await readFile(historyFile(), "utf8");
                historyState = normalizeHistory(JSON.parse(raw));
            }
            catch {
                historyState = emptyHistory();
            }
        }
        function persistHistory() {
            const snapshot = JSON.stringify(historyState, null, 2);
            historySaveChain = historySaveChain
                .then(async () => {
                await mkdir(join(homedir(), ".aevora"), { recursive: true });
                await writeFile(historyFile(), snapshot, "utf8");
            })
                .catch(() => {
                /* best effort */
            });
        }
        function recordMessage(role, text, target = pendingChat ?? currentChat) {
            const value = text.trim();
            if (!value)
                return;
            appendMessage(target, role, value);
            const active = historyState.activeId;
            upsertChat(historyState, target);
            if (target !== currentChat)
                historyState.activeId = active;
            persistHistory();
        }
        function recordShellOutput(result) {
            const out = (result.stdout ?? "").trim();
            const err = (result.stderr ?? "").trim();
            let text = summarizeOutput(out + (out && err ? "\n" : "") + err, 8, 600);
            if (!text && result.timedOut)
                text = "(timed out)";
            if (!text && result.error)
                text = result.error;
            if (text)
                recordMessage("output", text);
        }
        function rebuildLogFromChat(chat) {
            log = [];
            for (const m of chat.messages) {
                if (m.role === "user")
                    log.push({ text: `❯ ${m.text}`, tone: "dim" });
                else if (m.role === "assistant")
                    log.push({ text: m.text, tone: "cyan" });
                else if (m.role === "command")
                    log.push({ text: `$ ${m.text}`, tone: "cyan" });
                else {
                    for (const line of m.text.split("\n")) {
                        if (line.trim())
                            log.push({ text: "  " + line, tone: "dim" });
                    }
                }
            }
            if (log.length > 400)
                log = log.slice(-300);
        }
        function resumeChat(chat) {
            currentChat = chat;
            historyState.activeId = chat.id;
            historyOpen = false;
            assistant.clearPending();
            rebuildLogFromChat(chat);
            input = [];
            caret = 0;
            paletteSel = 0;
            notice = `Resumed chat: ${chatLabel(chat)}`;
            noticeTone = "green";
            render();
        }
        function openHistory() {
            if (historyState.chats.length === 0) {
                notice = "No saved chats yet — ask something and it will be saved & titled automatically";
                noticeTone = "yellow";
                return;
            }
            historyOpen = true;
            menu = false;
            const idx = historyState.chats.findIndex((c) => c.id === currentChat.id);
            historySel = idx >= 0 ? idx : 0;
            historyScroll = Math.max(0, historySel - 3);
            notice = "";
        }
        function applyHistory() {
            const chat = historyState.chats[historySel];
            historyOpen = false;
            if (!chat) {
                render();
                return;
            }
            resumeChat(chat);
        }
        function renameCurrentChat(title) {
            const value = (title ?? "").trim();
            if (!value || !renameChat(currentChat, value)) {
                notice = "usage: /rename <new title>";
                noticeTone = "yellow";
                return "Usage: rename this chat to a new title.";
            }
            if (currentChat.messages.length > 0) {
                upsertChat(historyState, currentChat);
                persistHistory();
            }
            notice = `Renamed chat: ${currentChat.title}`;
            noticeTone = "green";
            return `Renamed this chat to ${currentChat.title}.`;
        }
        function newSession() {
            currentChat = createChat(process.cwd());
            historyState.activeId = null;
            historyOpen = false;
            assistant.clearPending();
            log = [];
            input = [];
            caret = 0;
            paletteSel = 0;
            notice = "New chat started";
            noticeTone = "green";
        }
        function switchSession() {
            const chats = historyState.chats;
            if (chats.length === 0) {
                notice = "No saved chats yet";
                noticeTone = "yellow";
                return;
            }
            const idx = chats.findIndex((c) => c.id === currentChat.id);
            const next = chats[(idx + 1) % chats.length];
            if (next)
                resumeChat(next);
        }
        function switchModel() {
            const label = assistant.brainLabel;
            if (label === "none") {
                notice = "Brain: none — install Grok/Codex CLI or set an API key (AEVORA_BRAIN, AEVORA_LLM_*)";
                noticeTone = "yellow";
            }
            else {
                notice = `Brain: ${label} — set AEVORA_BRAIN or AEVORA_LLM_* to change`;
                noticeTone = "green";
            }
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
            void speak(value, voiceStyle);
            notice = `Speaking… (${voiceStyle} voice)`;
            noticeTone = "dim";
        }
        function customizeSummary() {
            const status = voiceStatus(voiceStyle);
            const provider = status.provider === "elevenlabs" ? `ElevenLabs ${status.voiceName}` : "system speech";
            return `Voice: ${voiceStyle} · ${provider} · MORE CUSTOMIZATION COMING SOON`;
        }
        function showCustomize() {
            const status = voiceStatus(voiceStyle);
            const provider = status.provider === "elevenlabs" ? `ElevenLabs · ${status.voiceName}` : "system speech";
            say("Customization", "bold");
            say(`  Voice: ${voiceStyle} · ${provider}`, "default");
            if (status.provider !== "elevenlabs")
                say("  Set ELEVENLABS_API_KEY for ElevenLabs", "dim");
            say("  /voice toggles · /voice male|female switches", "dim");
            say("  Preview: /say Hello, I am AEVORA.", "dim");
            say("  MORE CUSTOMIZATION COMING SOON", "yellow");
            notice = customizeSummary();
            noticeTone = "green";
        }
        async function doVoice(args) {
            const arg = (args[0] ?? "").trim();
            if (!arg) {
                toggleVoice();
                return voiceEnabled ? "Voice on." : "Voice off.";
            }
            const style = normalizeVoiceStyle(arg);
            if (!style) {
                notice = "usage: /voice [female|male] — toggle voice mode, or pick a voice style";
                noticeTone = "yellow";
                return "Say /voice female or /voice male to pick a voice style.";
            }
            await setVoiceStyle(style);
            const status = voiceStatus(style);
            const provider = status.provider === "elevenlabs" ? `ElevenLabs ${status.voiceName}` : "system speech";
            notice = `Voice style: ${style} (${provider})`;
            noticeTone = "green";
            say("MORE CUSTOMIZATION COMING SOON — /customize", "yellow");
            return `Voice style set to ${style} (${provider}). Use /say Hello to preview. More customization is coming soon.`;
        }
        function toggleVoice() {
            if (voiceEnabled) {
                voiceEnabled = false;
                voiceToken += 1;
                listening = false;
                voiceThinking = false;
                speaking = false;
                stopVoice();
                notice = "Voice off";
                noticeTone = "dim";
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
            listening = false;
            voiceThinking = false;
            const token = ++voiceToken;
            notice = "Voice on — starting the microphone…";
            noticeTone = "green";
            render();
            const ok = startVoiceListener((text) => {
                if (token !== voiceToken || !voiceEnabled)
                    return;
                void handleVoiceUtterance(text);
            }, (message) => {
                if (token !== voiceToken)
                    return;
                voiceEnabled = false;
                listening = false;
                voiceThinking = false;
                notice = `Voice error: ${message}`;
                noticeTone = "red";
                render();
            });
            if (ok) {
                listening = true;
                notice = "Listening — ask AEVORA anything";
            }
            else if (voiceEnabled) {
                voiceEnabled = false;
                notice = "Voice could not start";
                noticeTone = "red";
            }
            render();
        }
        async function speakReply(text) {
            const clean = text.trim();
            if (!clean)
                return;
            say(clean, "cyan");
            speaking = true;
            notice = "";
            render();
            try {
                await speak(clean, voiceStyle);
            }
            finally {
                speaking = false;
                lastSpokenAt = Date.now();
                render();
            }
        }
        const CHAT_CONTROL_RE = /^\/?(?:new(?: chat| session| conversation)?|start (?:a )?new (?:chat|session|conversation)|fresh (?:chat|session)|start over|reset (?:chat|session)|switch(?: chat| session)?|next (?:chat|session)|other (?:chat|session)|history|chat history|saved chats|chats|older chats|show (?:my |me )?(?:chat )?(?:history|chats)|list (?:my )?chats|open (?:chat )?history|(?:resume|continue|open) (?:my )?(?:last|previous|recent|older) (?:chat|conversation)|rename(?:\s.*)?|call this chat .+)$/i;
        async function runUtterance(heard, speakAloud = voiceEnabled) {
            const chatBefore = currentChat;
            const control = CHAT_CONTROL_RE.test(heard.trim());
            if (!control)
                recordMessage("user", heard, chatBefore);
            pendingChat = chatBefore;
            try {
                const reply = await assistant.handle(heard);
                pendingChat = null;
                if (reply) {
                    if (!control)
                        recordMessage("assistant", reply, chatBefore);
                    if (speakAloud)
                        await speakReply(reply);
                    else {
                        say(reply, "cyan");
                        render();
                    }
                }
                return reply;
            }
            catch (err) {
                pendingChat = null;
                const message = err instanceof Error ? err.message : String(err);
                say(`error: ${message}`, "red");
                if (speakAloud)
                    await speakReply("Sorry, something went wrong.");
                render();
                return "";
            }
        }
        async function handleVoiceUtterance(text) {
            const heard = text.trim();
            if (!voiceEnabled || !heard)
                return;
            if (Date.now() - lastSpokenAt < 650)
                return;
            if (voiceThinking)
                return;
            voiceThinking = true;
            notice = `heard: ${heard}`;
            noticeTone = "dim";
            say(`❯ ${heard}`, "dim");
            render();
            try {
                await runUtterance(heard, true);
            }
            finally {
                voiceThinking = false;
                render();
            }
        }
        function appendShellResult(result) {
            if (result.timedOut)
                say("timed out", "red");
            if (result.error)
                say(result.error, "red");
            const out = (result.stdout ?? "").trim();
            const err = (result.stderr ?? "").trim();
            const rawLines = (out + (out && err ? "\n" : "") + err)
                .split(/\r?\n/)
                .map((l) => l.replace(/\s+$/g, ""))
                .filter((l) => l.trim().length > 0);
            const tone = result.exitCode !== 0 ? "red" : "dim";
            const maxLines = 12;
            const shown = rawLines.slice(-maxLines);
            if (rawLines.length > shown.length) {
                const hidden = rawLines.length - shown.length;
                log.push({ text: `  … ${hidden} earlier line${hidden === 1 ? "" : "s"}`, tone: "dim" });
            }
            for (const line of shown) {
                log.push({ text: "  " + (line.length > 220 ? line.slice(0, 219) + "…" : line), tone });
            }
            if (log.length > 400)
                log = log.slice(-300);
        }
        function scheduleTimer(timer) {
            const wait = Math.min(2_147_000_000, Math.max(1000, timer.ms));
            const message = timer.label ? `Reminder: ${timer.label}` : "Your timer is up.";
            const handle = setTimeout(() => {
                timers.delete(handle);
                say(`⏰ ${message}`, "green");
                render();
                void speakReply(message);
            }, wait);
            timers.add(handle);
        }
        function resolveDirWord(input) {
            const raw = input
                .trim()
                .replace(/^["']|["']$/g, "")
                .replace(/[.!?]+$/g, "")
                .trim();
            if (!raw)
                return null;
            const words = [
                { re: /^desktop(?:\s+folder)?$/i, kind: "desktop" },
                { re: /^(?:documents?|docs)(?:\s+folder)?$/i, kind: "documents" },
                { re: /^downloads?(?:\s+folder)?$/i, kind: "downloads" },
                { re: /^(?:pictures?|photos)(?:\s+folder)?$/i, kind: "pictures" },
                { re: /^music(?:\s+folder)?$/i, kind: "music" },
                { re: /^videos?(?:\s+folder)?$/i, kind: "videos" },
                { re: /^(?:home|home folder|home directory)$/i, kind: "home" },
            ];
            for (const w of words)
                if (w.re.test(raw))
                    return knownFolder(w.kind);
            return raw.startsWith("~") ? join(homedir(), raw.slice(1)) : raw;
        }
        async function handleSlashFromVoice(line) {
            const tokens = tokenize(line);
            const cmd = (tokens[0] ?? "").toLowerCase().replace(/^\//, "");
            const rest = tokens.slice(1);
            switch (cmd) {
                case "run":
                    return await doRun(rest);
                case "list":
                    return await doList(rest);
                case "use":
                    return await doUse(rest[0]);
                case "init":
                    return await doInit(rest[0]);
                case "new":
                    newSession();
                    render();
                    return "Started a new chat.";
                case "switch":
                case "sessions":
                    switchSession();
                    render();
                    return notice || "Switched chat.";
                case "history":
                case "chats":
                    openHistory();
                    render();
                    return historyState.chats.length === 0
                        ? notice || "No saved chats yet."
                        : "Opened chat history. Pick a chat with the arrow keys and press Enter.";
                case "rename": {
                    const reply = renameCurrentChat(rest.join(" "));
                    render();
                    return reply;
                }
                case "model":
                    switchModel();
                    render();
                    return notice;
                case "stash":
                    stashPrompt();
                    render();
                    return notice || "Done.";
                case "skills":
                    showSkills();
                    render();
                    return notice || "Done.";
                case "editor":
                case "edit":
                    openEditor();
                    return "Opening your editor.";
                case "move":
                case "cd":
                    return doMove(rest.length > 0 ? (resolveDirWord(rest.join(" ")) ?? rest[0]) : undefined);
                case "voice": {
                    const reply = await doVoice(rest);
                    render();
                    return reply;
                }
                case "customize":
                case "customization":
                    showCustomize();
                    render();
                    return notice;
                case "help":
                case "?":
                    pushHelp();
                    render();
                    return "Here's the help. Just speak naturally and I'll do my best.";
                case "clear":
                case "cls":
                    log = [];
                    render();
                    return "Cleared.";
                case "say": {
                    const value = rest.join(" ");
                    return value || "Nothing to say.";
                }
                case "quit":
                case "exit":
                case "q":
                    requestQuit();
                    return "";
                case "version":
                    return `AEVORA version ${VERSION}.`;
                case "account": {
                    const msg = await doAccount(rest);
                    render();
                    return msg;
                }
                case "signup":
                case "website":
                case "guide":
                case "docs":
                    openSignup();
                    render();
                    return notice || "Opening the official AEVORA website.";
                default:
                    await dispatch(line);
                    render();
                    return "Done.";
            }
        }
        async function handleTuiCommand(text) {
            const trimmed = text.trim();
            const lower = trimmed.toLowerCase().replace(/[.!?]+$/g, "").trim();
            if (!lower)
                return null;
            if (trimmed.startsWith("/"))
                return await handleSlashFromVoice(trimmed);
            if (/^(?:(?:hey|hi)\s+)?aevora$/.test(lower))
                return "Yes? I'm listening.";
            if (/^(?:hi|hello|hey|yo|hiya|greetings|good\s+(?:morning|afternoon|evening))(?: aevora)?$/.test(lower)) {
                return "Hello. AEVORA online. How can I help?";
            }
            if (/^(?:who|what)\s+are\s+you(?: aevora)?$/.test(lower) || /^what(?:'s| is) your name$/.test(lower)) {
                return "I'm AEVORA, your JARVIS. I can talk, run commands on this computer, manage files, open apps, answer questions, and run your checks.";
            }
            if (/^(?:help|what can you do|what do you do|show (?:me )?(?:the )?help|(?:list )?commands)$/.test(lower)) {
                pushHelp();
                render();
                return "Just ask me anything. I can run shell commands, work with files and folders, open apps and websites, check the weather, set timers, control the system, run your checks, and answer questions. Say voice off to stop listening.";
            }
            if (/^(?:thanks|thank you|cheers|thx|appreciate it)(?: aevora)?$/.test(lower))
                return "You're welcome.";
            if (/^(?:stop listening|voice off|turn off voice|voice stop|stop voice|stand by|standby|mute yourself|goodbye|bye)$/.test(lower)) {
                if (voiceEnabled) {
                    toggleVoice();
                    return "Standing by. Voice off.";
                }
                return "Voice is already off.";
            }
            if (/^(?:voice on|turn on voice|start listening|listen to me|stop standby)$/.test(lower)) {
                if (!voiceEnabled) {
                    toggleVoice();
                    return voiceEnabled ? "Listening." : notice;
                }
                return "Voice is already on.";
            }
            const stylePhrase = lower.match(/^(?:voice\s+(?:style\s+)?|use\s+(?:a\s+|the\s+)?|switch\s+to\s+(?:a\s+|the\s+)?|change\s+to\s+(?:a\s+|the\s+)?|set\s+(?:the\s+)?voice\s+to\s+|give\s+me\s+(?:a\s+)?|talk\s+(?:in|with)\s+(?:a\s+)?)(female|male)(?:\s+voice)?(?:\s+please)?$/);
            if (stylePhrase) {
                const style = stylePhrase[1];
                await setVoiceStyle(style);
                const status = voiceStatus(style);
                const provider = status.provider === "elevenlabs" ? `ElevenLabs ${status.voiceName}` : "system speech";
                notice = `Voice style: ${style} (${provider})`;
                noticeTone = "green";
                say("MORE CUSTOMIZATION COMING SOON — /customize", "yellow");
                render();
                return `Switched to my ${style} voice (${provider}). More customization is coming soon.`;
            }
            if (/^(?:customize|customization|voice options?|voice styles?|what voices|what can i customize|voice settings?)$/.test(lower)) {
                showCustomize();
                render();
                return customizeSummary();
            }
            if (/^(?:be quiet|silence|stop talking|shut up|quiet)$/.test(lower)) {
                stopSpeaking();
                return "";
            }
            if (/^(?:quit|exit|close aevora|shut down aevora|stop aevora)$/.test(lower)) {
                requestQuit();
                return "";
            }
            if (/^(?:run|run (?:the )?(?:checks?|tests?|tasks?)|start (?:the )?(?:checks?|tests?)|check (?:the )?(?:project|repo|config))$/.test(lower)) {
                return await doRun([]);
            }
            if (/^(?:list|list (?:the |my )?(?:checks?|tests?|tasks?)|show (?:the |my )?(?:checks?|tests?|tasks?)|what are (?:the |my )?(?:checks?|tests?|tasks?))$/.test(lower)) {
                return await doList([]);
            }
            if (/^(?:new|new session|new chat|new conversation|start (?:a )?new (?:session|chat|conversation)|fresh (?:session|chat)|start over|reset (?:session|chat))$/.test(lower)) {
                newSession();
                render();
                return "Started a new chat.";
            }
            if (/^(?:switch|switch session|switch chat|next session|next chat|switch sessions|other session|other chat)$/.test(lower)) {
                switchSession();
                render();
                return notice || "Switched chat.";
            }
            if (/^(?:history|chat history|chats|saved chats|older chats|show (?:me )?(?:my )?(?:chat )?history|show (?:my |me )?chats|list (?:my )?chats|open (?:chat )?history|older conversations)$/.test(lower)) {
                openHistory();
                render();
                return historyState.chats.length === 0
                    ? notice || "No saved chats yet."
                    : "Here's your chat history. Use the arrow keys to pick one and press Enter to resume it.";
            }
            if (/^(?:resume|continue|open) (?:my )?(?:last|previous|recent|older) (?:chat|conversation)$/.test(lower)) {
                const last = historyState.chats[0];
                if (!last) {
                    notice = "No saved chats yet";
                    noticeTone = "yellow";
                    render();
                    return "There are no saved chats yet.";
                }
                resumeChat(last);
                return `Resumed ${chatLabel(last)}.`;
            }
            const renameM = trimmed.match(/^(?:rename(?:\s+(?:this\s+)?(?:chat|conversation))?|call this chat)(?:\s+(?:to\s+)?(.+))?$/i);
            if (renameM) {
                const reply = renameCurrentChat(renameM[1]);
                render();
                return reply;
            }
            if (/^(?:model|brain|brain status|switch model|which model|what model|what brain|which brain)$/.test(lower)) {
                switchModel();
                render();
                return notice;
            }
            if (/^(?:editor|open (?:the |my )?editor|edit (?:the )?config|edit config)$/.test(lower)) {
                openEditor();
                return "Opening your editor.";
            }
            if (/^(?:stash|stash prompt|save (?:my )?prompt)$/.test(lower)) {
                stashPrompt();
                render();
                return notice || "Prompt stashed.";
            }
            if (/^(?:skills|list skills|show skills)$/.test(lower)) {
                showSkills();
                render();
                return notice || "Done.";
            }
            if (/^(?:clear|clear (?:the )?(?:log|screen|activity log|console|chat))$/.test(lower)) {
                log = [];
                render();
                return "Cleared.";
            }
            if (/^(?:account|account status|my account)$/.test(lower)) {
                const msg = await doAccount(["status"]);
                render();
                return msg;
            }
            if (/^(?:sign ?up|open sign ?up|open account page|create (?:an )?account)$/.test(lower)) {
                openSignup();
                render();
                return notice || "Opening the official AEVORA website.";
            }
            if (/^(?:website|official (?:website|site)|open (?:the )?(?:official )?(?:website|site)|guide|open (?:the )?guide|the guide|docs|documentation|manual)$/.test(lower)) {
                openSignup();
                render();
                return "Opening the official AEVORA website (guide + signup).";
            }
            if (/^(?:version|what version|what(?:'s| is) (?:the )?version)$/.test(lower)) {
                return `AEVORA version ${VERSION}.`;
            }
            const moveM = trimmed.match(/^(?:move|cd|change directory)(?:\s+to)?\s+(.+)$/i);
            if (moveM) {
                const target = resolveDirWord(moveM[1]);
                if (target)
                    return doMove(target);
            }
            const sayM = trimmed.match(/^(?:say|speak|repeat after me)\s+(.+)$/i);
            if (sayM)
                return sayM[1].trim();
            const initM = trimmed.match(/^init(?:\s+(.+))?$/i);
            if (initM)
                return await doInit(initM[1]?.trim() || undefined);
            const useM = trimmed.match(/^use\s+(.+)$/i);
            if (useM)
                return await doUse(useM[1].trim().replace(/^["']|["']$/g, ""));
            const runFileM = trimmed.match(/^run\s+((?:--?\S+(?:=\S+)?|\S+\.\w+|\S*[\\/]\S*)(?:\s+.*)?)$/i);
            if (runFileM)
                return await doRun(tokenize(runFileM[1]));
            return null;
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
            if (item.cmd === "/use" || item.cmd === "/move" || item.cmd === "/rename") {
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
                return "Usage: move to a directory, like move to downloads.";
            }
            const expanded = dir === "~" ? homedir() : dir.startsWith("~/") || dir.startsWith("~\\") ? join(homedir(), dir.slice(1)) : dir;
            const target = resolvePath(expanded);
            try {
                process.chdir(target);
            }
            catch {
                notice = `cannot move to ${target}`;
                noticeTone = "red";
                return `I can't move to ${target}.`;
            }
            currentChat.cwd = target;
            if (currentChat.messages.length > 0) {
                upsertChat(historyState, currentChat);
                persistHistory();
            }
            notice = `Moved to ${target}`;
            noticeTone = "green";
            return `Moved to ${target}.`;
        }
        async function doInit(target = "aevora.json") {
            if (await fileExists(target)) {
                const msg = `already exists: ${target}`;
                say(msg, "yellow");
                return msg;
            }
            try {
                await writeFile(target, STARTER_CONFIG, "utf8");
                sessionConfig = target;
                configTasks = 2;
                const msg = `created ${target}`;
                say(msg, "green");
                return msg;
            }
            catch (err) {
                const msg = `error: ${err instanceof Error ? err.message : String(err)}`;
                say(msg, "red");
                return msg;
            }
        }
        async function doUse(target) {
            if (!target) {
                say("usage: /use <config.json>", "red");
                return "Usage: use a config file, like use aevora.json.";
            }
            try {
                const cfg = await loadConfig(target);
                sessionConfig = target;
                configTasks = cfg.tasks.length;
                const msg = `using ${target} (${cfg.tasks.length} checks)`;
                say(msg, "green");
                return msg;
            }
            catch (err) {
                return pushConfigError(err);
            }
        }
        async function doList(args) {
            let opts;
            try {
                opts = parseArgs(args);
            }
            catch (err) {
                const msg = `error: ${err instanceof Error ? err.message : String(err)}`;
                say(msg, "red");
                return msg;
            }
            const cfgPath = opts.configPath ?? sessionConfig ?? "aevora.json";
            let config;
            try {
                config = await loadConfig(cfgPath);
            }
            catch (err) {
                return pushConfigError(err);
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
                    const msg = `invalid filter regex "${opts.filter}"`;
                    say(msg, "red");
                    return msg;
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
            const names = tasks.slice(0, 6).map((t) => t.name);
            const more = tasks.length > names.length ? `, and ${tasks.length - names.length} more` : "";
            return `You have ${tasks.length} check${tasks.length === 1 ? "" : "s"}: ${names.join(", ")}${more}.`;
        }
        async function doRun(args) {
            if (busy) {
                say("still running, please wait…", "yellow");
                return "Still running. Please wait.";
            }
            let opts;
            try {
                opts = parseArgs(args);
            }
            catch (err) {
                const msg = `error: ${err instanceof Error ? err.message : String(err)}`;
                say(msg, "red");
                return msg;
            }
            if (opts.version) {
                say(VERSION, "default");
                return VERSION;
            }
            if (opts.help) {
                pushHelp();
                return "Here's the help.";
            }
            const cfgPath = opts.configPath ?? sessionConfig ?? "aevora.json";
            let config;
            try {
                config = await loadConfig(cfgPath);
            }
            catch (err) {
                return pushConfigError(err);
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
                    const msg = `invalid filter regex "${opts.filter}"`;
                    say(msg, "red");
                    return msg;
                }
                tasks = tasks.filter((t) => re.test(t.name));
            }
            if (tasks.length === 0) {
                say("no tasks matched", "red");
                return "No checks matched.";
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
                const failedResults = results.filter((r) => r.status === "failed");
                const failed = failedResults.length;
                const skipped = results.filter((r) => r.status === "skipped").length;
                const parts = [`${passed} passed`];
                if (failed)
                    parts.push(`${failed} failed`);
                if (skipped)
                    parts.push(`${skipped} skipped`);
                say(parts.join(" · "), failed ? "red" : "green");
                let spoken = `${passed} passed`;
                if (failed)
                    spoken += `, ${failed} failed`;
                if (skipped)
                    spoken += `, ${skipped} skipped`;
                spoken += ".";
                if (failed) {
                    const names = failedResults
                        .slice(0, 3)
                        .map((r) => tasks[r.index]?.name ?? `check ${r.index + 1}`);
                    spoken += ` Failed: ${names.join(", ")}.`;
                }
                return spoken;
            }
            catch (err) {
                const msg = `error: ${err instanceof Error ? err.message : String(err)}`;
                say(msg, "red");
                return msg;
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
                case "history":
                case "chats":
                    openHistory();
                    break;
                case "rename":
                    renameCurrentChat(rest.join(" "));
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
                case "voice": {
                    const reply = await doVoice(rest);
                    say(reply, noticeTone === "yellow" ? "yellow" : noticeTone === "green" ? "green" : "dim");
                    break;
                }
                case "customize":
                case "customization":
                    showCustomize();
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
                case "account": {
                    const msg = await doAccount(rest);
                    say(msg, noticeTone === "red" ? "red" : noticeTone === "green" ? "green" : "dim");
                    break;
                }
                case "signup":
                case "website":
                case "guide":
                case "docs":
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
            if (historyOpen) {
                applyHistory();
                return;
            }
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
            if (line.startsWith("/")) {
                void dispatch(line).then(() => render());
                return;
            }
            void handleFreeform(line);
        }
        async function handleFreeform(line) {
            try {
                if (await fileExists(line)) {
                    await doRun([line]);
                    render();
                    return;
                }
            }
            catch {
                /* ignore */
            }
            await runUtterance(line, voiceEnabled);
            render();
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
                    else if (key === "h")
                        openHistory();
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
                    if (historyOpen)
                        continue;
                    leader = true;
                    notice = "Ctrl+X …";
                    noticeTone = "dim";
                    render();
                    continue;
                }
                if (c === "\u0010") {
                    buf = buf.slice(1);
                    if (historyOpen)
                        continue;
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
                if ((menu || historyOpen) && c !== "\u001b" && c !== "\r" && c !== "\n" && c !== "\u0003") {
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
                        verifiedAt: typeof p.verifiedAt === "string" ? p.verifiedAt : undefined,
                        keyName: typeof p.keyName === "string" ? p.keyName : undefined,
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
        async function readUiState() {
            try {
                const raw = await readFile(stateFile(), "utf8");
                const p = JSON.parse(raw);
                if (!p || typeof p !== "object")
                    return {};
                const next = {};
                if ("onboarded" in p)
                    next.onboarded = Boolean(p.onboarded);
                const style = normalizeVoiceStyle(p.voiceStyle);
                if (style)
                    next.voiceStyle = style;
                return next;
            }
            catch {
                return {};
            }
        }
        async function writeUiState() {
            try {
                await mkdir(join(homedir(), ".aevora"), { recursive: true });
                await writeFile(stateFile(), JSON.stringify(uiState, null, 2));
            }
            catch {
                /* best effort */
            }
        }
        async function loadUiState() {
            uiState = await readUiState();
            if (uiState.voiceStyle)
                voiceStyle = uiState.voiceStyle;
        }
        async function setVoiceStyle(style) {
            voiceStyle = style;
            uiState = { ...uiState, voiceStyle: style };
            await writeUiState();
        }
        async function markOnboarded() {
            uiState = { ...uiState, onboarded: true };
            await writeUiState();
        }
        function signupUrl() {
            const raw = process.env.AEVORA_SITE_URL || process.env.AEVORA_SIGNUP_URL || DEFAULT_SITE_URL;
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
        function apiBaseUrl() {
            const raw = (process.env.AEVORA_API_URL ?? "").trim();
            if (!raw)
                return "";
            try {
                const u = new URL(raw);
                if (u.protocol !== "http:" && u.protocol !== "https:")
                    return "";
                return u.toString().replace(/\/+$/, "");
            }
            catch {
                return "";
            }
        }
        async function verifyAccountKey(base, token) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 8000);
            try {
                const res = await fetch(`${base}/api/keys/verify`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Accept: "application/json" },
                    body: JSON.stringify({ token }),
                    signal: controller.signal,
                });
                const data = (await res.json().catch(() => null));
                if (res.ok && data?.valid === true) {
                    return {
                        status: "valid",
                        email: typeof data.user?.email === "string" && data.user.email ? data.user.email : undefined,
                        keyName: typeof data.key?.name === "string" && data.key.name ? data.key.name : undefined,
                    };
                }
                if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
                    return { status: "invalid", error: data?.error || "API key was rejected" };
                }
                return { status: "unreachable", error: `AEVORA API answered HTTP ${res.status}` };
            }
            catch (err) {
                const aborted = err instanceof Error && err.name === "AbortError";
                return { status: "unreachable", error: aborted ? "AEVORA API timed out" : "Could not reach AEVORA API" };
            }
            finally {
                clearTimeout(timer);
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
                notice = "Set AEVORA_SITE_URL to open the official AEVORA website";
                noticeTone = "yellow";
                return;
            }
            openBrowser(url);
            notice = "Opening the official AEVORA website (guide + signup)";
            noticeTone = "dim";
        }
        async function doAccount(args) {
            const sub = (args[0] ?? "status").toLowerCase();
            if (sub === "login") {
                const token = (args[1] ?? "").trim();
                if (!token) {
                    const msg = "usage: /account login <key> — optional; create a login key at /signup";
                    notice = msg;
                    noticeTone = "red";
                    return msg;
                }
                const base = apiBaseUrl();
                if (!base) {
                    account = { token, at: new Date().toISOString() };
                    await saveAccount();
                    const msg = "Account connected (saved locally — set AEVORA_API_URL to validate keys)";
                    notice = msg;
                    noticeTone = "green";
                    return msg;
                }
                const result = await verifyAccountKey(base, token);
                if (result.status === "valid") {
                    const now = new Date().toISOString();
                    account = {
                        token,
                        email: result.email,
                        at: now,
                        verifiedAt: now,
                        keyName: result.keyName,
                    };
                    await saveAccount();
                    const msg = result.email
                        ? `Account connected — ${result.email}`
                        : "Account connected";
                    notice = msg;
                    noticeTone = "green";
                    return msg;
                }
                if (result.status === "invalid") {
                    const msg = `Account not connected: ${result.error}`;
                    notice = msg;
                    noticeTone = "red";
                    return msg;
                }
                const msg = `Account not connected: ${result.error} — key was not saved`;
                notice = msg;
                noticeTone = "red";
                return msg;
            }
            if (sub === "logout") {
                account = null;
                await saveAccount();
                notice = "Account disconnected";
                noticeTone = "yellow";
                return notice;
            }
            if (sub === "signup" || sub === "create" || sub === "open") {
                openSignup();
                return notice || "Opening the official AEVORA website.";
            }
            if (sub === "sync") {
                notice = "Sync is coming soon — account keys and status already use AEVORA_API_URL";
                noticeTone = "yellow";
                return notice;
            }
            if (account) {
                const parts = ["Account: connected"];
                if (account.email)
                    parts.push(account.email);
                if (account.keyName)
                    parts.push(account.keyName);
                if (!account.verifiedAt)
                    parts.push("not validated yet (set AEVORA_API_URL)");
                notice = parts.join(" — ");
                noticeTone = account.verifiedAt ? "green" : "yellow";
            }
            else {
                notice = "Account: not connected (optional) — /signup opens the official website";
                noticeTone = "dim";
            }
            return notice;
        }
        async function initAccount() {
            await loadAccount();
            if (account)
                return;
            const onboarded = Boolean(uiState.onboarded);
            if (!onboarded) {
                const url = signupUrl();
                if (url) {
                    openBrowser(url);
                    notice = "Welcome! Opening the official site — press Ctrl+X v to talk. No account needed.";
                    noticeTone = "green";
                    await markOnboarded();
                }
                else {
                    notice = `First run — official site & guide: ${SITE_LABEL} (voice: Ctrl+X v, no account needed)`;
                    noticeTone = "yellow";
                }
                return;
            }
            notice = 'No account connected (optional) — say "guide" or /signup for the website';
            noticeTone = "dim";
        }
        async function loadInitial() {
            await loadUiState();
            await loadHistory();
            if (historyState.chats.length > 0) {
                const n = historyState.chats.length;
                say(`${n} saved chat${n === 1 ? "" : "s"} — /history or Ctrl+X h to browse & resume`, "dim");
            }
            say(customizeSummary(), "dim");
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
        say(`Voice: Ctrl+X v  ·  Official site & guide: ${SITE_LABEL}`, "dim");
        render();
        void loadInitial();
    });
}
