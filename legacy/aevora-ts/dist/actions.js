import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve as resolvePath } from "node:path";
const isWindows = process.platform === "win32";
const MAX_CAPTURE = 128 * 1024;
export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
function capAppend(current, chunk) {
    if (current.length >= MAX_CAPTURE)
        return current;
    const next = current + chunk.toString("utf8");
    if (next.length > MAX_CAPTURE)
        return next.slice(0, MAX_CAPTURE) + "\n…(output truncated)";
    return next;
}
function killTree(pid, child) {
    if (isWindows) {
        try {
            const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
                windowsHide: true,
                stdio: "ignore",
            });
            killer.on("error", () => {
                try {
                    child.kill();
                }
                catch {
                    /* ignore */
                }
            });
        }
        catch {
            try {
                child.kill();
            }
            catch {
                /* ignore */
            }
        }
        return;
    }
    try {
        child.kill("SIGKILL");
    }
    catch {
        /* ignore */
    }
}
function powershellScript(command) {
    return [
        "$ProgressPreference = 'SilentlyContinue'",
        "$ErrorActionPreference = 'Stop'",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "try {",
        command,
        "  if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
        "} catch {",
        "  [Console]::Out.WriteLine($_.Exception.Message)",
        "  exit 1",
        "}",
    ].join("\n");
}
function powershellArgs(command) {
    return [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        Buffer.from(powershellScript(command), "utf16le").toString("base64"),
    ];
}
/**
 * Run a shell command non-interactively and capture its output.
 * On Windows the command runs in Windows PowerShell; elsewhere in /bin/sh.
 */
export function runShellCommand(command, options = {}) {
    const cwd = options.cwd ?? process.cwd();
    const timeoutMs = options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
    const started = Date.now();
    if (options.detach) {
        try {
            if (isWindows) {
                spawn("powershell.exe", powershellArgs(command), {
                    cwd,
                    detached: true,
                    stdio: "ignore",
                    windowsHide: true,
                }).unref();
            }
            else {
                spawn("/bin/sh", ["-c", command], { cwd, detached: true, stdio: "ignore" }).unref();
            }
            return Promise.resolve({
                command,
                exitCode: 0,
                signal: null,
                stdout: "",
                stderr: "",
                timedOut: false,
                durationMs: Date.now() - started,
            });
        }
        catch (err) {
            return Promise.resolve({
                command,
                exitCode: null,
                signal: null,
                stdout: "",
                stderr: "",
                timedOut: false,
                durationMs: Date.now() - started,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return new Promise((resolveResult) => {
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let settled = false;
        let child;
        let timer;
        const finish = (exitCode, signal, error) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolveResult({
                command,
                exitCode,
                signal,
                stdout,
                stderr,
                timedOut,
                durationMs: Date.now() - started,
                error,
            });
        };
        try {
            child = isWindows
                ? spawn("powershell.exe", powershellArgs(command), {
                    cwd,
                    windowsHide: true,
                    stdio: ["ignore", "pipe", "pipe"],
                })
                : spawn("/bin/sh", ["-c", command], {
                    cwd,
                    windowsHide: true,
                    stdio: ["ignore", "pipe", "pipe"],
                });
        }
        catch (err) {
            resolveResult({
                command,
                exitCode: null,
                signal: null,
                stdout: "",
                stderr: "",
                timedOut: false,
                durationMs: Date.now() - started,
                error: err instanceof Error ? err.message : String(err),
            });
            return;
        }
        timer = setTimeout(() => {
            timedOut = true;
            if (child.pid !== undefined)
                killTree(child.pid, child);
            else {
                try {
                    child.kill();
                }
                catch {
                    /* ignore */
                }
            }
            const forced = setTimeout(() => finish(null, null), 4000);
            forced.unref?.();
        }, timeoutMs);
        child.stdout?.on("data", (chunk) => {
            stdout = capAppend(stdout, chunk);
        });
        child.stderr?.on("data", (chunk) => {
            stderr = capAppend(stderr, chunk);
        });
        child.on("error", (err) => finish(null, null, err.message));
        child.on("close", (code, signal) => finish(code, signal));
    });
}
function psQuote(value) {
    return "'" + value.replace(/'/g, "''") + "'";
}
function unwrapQuotes(value) {
    const t = value.trim();
    const q = t[0];
    if ((q === '"' || q === "'") &&
        t.length >= 2 &&
        t[t.length - 1] === q &&
        t.indexOf(q, 1) === t.length - 1) {
        return t.slice(1, -1).trim();
    }
    return t;
}
export function knownFolder(kind) {
    const home = homedir();
    if (kind === "home")
        return home;
    const oneDrive = process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial;
    const canonical = {
        desktop: "Desktop",
        documents: "Documents",
        downloads: "Downloads",
        pictures: "Pictures",
        music: "Music",
        videos: "Videos",
    };
    const name = canonical[kind];
    const candidates = [];
    if (oneDrive && kind !== "downloads")
        candidates.push(join(oneDrive, name));
    candidates.push(join(home, name));
    for (const candidate of candidates) {
        if (existsSync(candidate))
            return candidate;
    }
    return candidates[0] ?? join(home, name);
}
function resolveUserPath(input, cwd) {
    let p = unwrapQuotes(input);
    if (!isWindows)
        p = p.replace(/\\/g, "/");
    if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
        p = join(homedir(), p.slice(1));
    }
    return isAbsolute(p) ? resolvePath(p) : resolvePath(cwd, p);
}
function isDirectory(path) {
    try {
        return statSync(path).isDirectory();
    }
    catch {
        return false;
    }
}
const LOCATION_WORDS = [
    { re: /^(?:my\s+|the\s+)?desktop(?:\s+folder)?$/i, kind: "desktop", label: "Desktop" },
    { re: /^(?:my\s+|the\s+)?(?:documents?|docs)(?:\s+folder)?$/i, kind: "documents", label: "Documents" },
    { re: /^(?:my\s+|the\s+)?downloads?(?:\s+folder)?$/i, kind: "downloads", label: "Downloads" },
    { re: /^(?:my\s+|the\s+)?(?:pictures?|photos)(?:\s+folder)?$/i, kind: "pictures", label: "Pictures" },
    { re: /^(?:my\s+|the\s+)?music(?:\s+folder)?$/i, kind: "music", label: "Music" },
    { re: /^(?:my\s+|the\s+)?videos?(?:\s+folder)?$/i, kind: "videos", label: "Videos" },
    {
        re: /^(?:my\s+|the\s+)?(?:home|home folder|home directory|user folder|user directory)$/i,
        kind: "home",
        label: "Home",
    },
];
function resolveLocationWord(text, cwd) {
    const t = text.trim().replace(/[.!?]+$/g, "").toLowerCase();
    if (/^(?:(?:the\s+)?(?:current|this)\s+(?:folder|directory|dir)|here)$/.test(t)) {
        return { dir: cwd, label: "current folder" };
    }
    for (const item of LOCATION_WORDS) {
        if (item.re.test(t))
            return { dir: knownFolder(item.kind), label: item.label };
    }
    return null;
}
function resolveDirTarget(text, cwd) {
    if (!text || !text.trim())
        return { dir: cwd, label: "current folder" };
    const t = unwrapQuotes(text.trim().replace(/[.!?]+$/g, ""));
    const known = resolveLocationWord(t, cwd);
    if (known)
        return known;
    return { dir: resolveUserPath(t, cwd), label: t };
}
function joinTarget(dir, target) {
    return isAbsolute(target) ? resolvePath(target) : resolvePath(dir, target);
}
function splitTargetAndLocation(text, cwd) {
    const trimmed = text.trim();
    const re = /\s+(?:in|on|inside|from)\s+/gi;
    const positions = [];
    let m;
    while ((m = re.exec(trimmed)))
        positions.push(m.index);
    for (let i = positions.length - 1; i >= 0; i--) {
        const idx = positions[i];
        const sep = trimmed.slice(idx).match(/^\s+(?:in|on|inside|from)\s+/i);
        if (!sep)
            continue;
        const target = trimmed.slice(0, idx).trim();
        const locRaw = trimmed
            .slice(idx + sep[0].length)
            .replace(/^(?:the|my)\s+/i, "")
            .trim();
        if (!target || !locRaw)
            continue;
        const known = resolveLocationWord(locRaw, cwd);
        if (known)
            return { target, dir: known.dir, dirLabel: known.label, hadLocation: true };
        const dirPath = resolveUserPath(locRaw, cwd);
        if (isDirectory(dirPath)) {
            return { target, dir: dirPath, dirLabel: locRaw, hadLocation: true };
        }
        if (locRaw.startsWith("~") || locRaw.startsWith(".") || /^[A-Za-z]:[\\/]/.test(locRaw)) {
            return { target, dir: dirPath, dirLabel: locRaw, hadLocation: true };
        }
    }
    return { target: trimmed, dir: cwd, dirLabel: "current folder", hadLocation: false };
}
/* ------------------------------------------------------------------ */
/* Safety                                                              */
/* ------------------------------------------------------------------ */
/**
 * Returns a short spoken reason when a command is destructive enough that the
 * user should confirm it before it runs. Returns null when it looks safe.
 */
export function dangerousReason(command) {
    const c = command.replace(/\s+/g, " ").trim().toLowerCase();
    if (!c)
        return null;
    if (/\b(?:shutdown|shutdown\.exe|restart-computer|stop-computer)\b/.test(c)) {
        return "shuts down or restarts the computer";
    }
    if (/\b(?:format-volume|format|diskpart|clear-disk|initialize-disk|remove-partition)\b/.test(c)) {
        return "modifies or wipes disks";
    }
    if (/\b(?:remove-item|ri|rm|del|erase|rmdir|rd)\b/.test(c)) {
        if (/(?:^|\s)(?:-recurse|-r|-rf|-fr|--recursive|\/s)(?=\s|$)/.test(c) ||
            /\brm\s+-[a-z]*[rf]/.test(c) ||
            /\brd\s+\/s\b/.test(c)) {
            return "permanently deletes files or folders";
        }
        return "deletes files or folders";
    }
    if (/\b(?:reg\s+delete|remove-itemproperty|regedit)\b/.test(c)) {
        return "changes the Windows registry";
    }
    if (/\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f|push\s+(?:.*\s)?(?:-f|--force))\b/.test(c)) {
        return "can discard git work or rewrite remote history";
    }
    if (/\b(?:stop-process|taskkill)\b/.test(c)) {
        return "stops running processes";
    }
    if (/\b(?:invoke-expression|iex)\b/.test(c) || /\|\s*(?:sh|bash|iex)\b/.test(c)) {
        return "runs code built or downloaded from text";
    }
    return null;
}
/**
 * Hard-blocked commands that should never run from the assistant, even after
 * confirmation (disk wipes, deleting system or profile roots, etc.).
 */
export function isBlockedCommand(command) {
    const c = command.replace(/\s+/g, " ").trim().toLowerCase();
    if (!c)
        return null;
    if (/\b(?:format-volume|clear-disk|initialize-disk|diskpart)\b/.test(c) || /\bformat\s+[a-z]:/.test(c)) {
        return "disk formatting and partitioning are blocked";
    }
    if (/\b(?:cipher\s+\/w|bcdedit|vssadmin\s+delete|wevtutil\s+cl|wbadmin\s+delete)\b/.test(c)) {
        return "that command can wipe system data";
    }
    if (/(?:remove-item|del|erase|rmdir|rd|rm)\b[^|;]*(?:[a-z]:\\?(?:\s|$|["'])|['"]?c:\\\*|\\windows\\system32|\/etc\b|\/usr\b|\/bin\b|\/boot\b|\/dev\/)/.test(c)) {
        return "that would delete critical system or drive contents";
    }
    if (/(?:remove-item|del|erase|rmdir|rd|rm)\b[^|;]*(?:~[\\/]?\s*$|\$home\b|%userprofile%|c:\\users\\[a-z0-9._-]+[\\/]?\s*$|c:\\users[\\/]?\s*$)/.test(c)) {
        return "that would delete your user profile";
    }
    if (/\brm\s+-[a-z]*r[a-z]*f\b[^|;]*\s(?:\/(?:\s|$)|~\/?(?:\s|$)|\*)/.test(c)) {
        return "that would delete critical files";
    }
    return null;
}
/* ------------------------------------------------------------------ */
/* Timers                                                              */
/* ------------------------------------------------------------------ */
export function parseDurationMs(text) {
    const unitMs = {
        second: 1000,
        sec: 1000,
        minute: 60_000,
        min: 60_000,
        hour: 3_600_000,
        hr: 3_600_000,
        day: 86_400_000,
        week: 7 * 86_400_000,
    };
    const re = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)\b/gi;
    let total = 0;
    let found = false;
    let m;
    while ((m = re.exec(text))) {
        const value = Number(m[1]);
        if (!Number.isFinite(value))
            continue;
        const head = m[2].toLowerCase()[0];
        let key;
        if (head === "s")
            key = "second";
        else if (head === "m")
            key = "minute";
        else if (head === "h")
            key = "hour";
        else if (head === "d")
            key = "day";
        else
            key = "week";
        total += value * unitMs[key];
        found = true;
    }
    if (!found) {
        const bare = text.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
        if (bare)
            return Number(bare[1]) * 60_000;
        return null;
    }
    return Math.round(total);
}
export function formatSpokenDuration(ms) {
    const totalSec = Math.max(1, Math.round(ms / 1000));
    const parts = [];
    const units = [
        ["day", 86_400],
        ["hour", 3_600],
        ["minute", 60],
        ["second", 1],
    ];
    let rest = totalSec;
    for (const [unit, secs] of units) {
        const count = Math.floor(rest / secs);
        if (count > 0) {
            parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
            rest -= count * secs;
        }
    }
    return parts.slice(0, 2).join(" ");
}
export function parseTimerIntent(rawText) {
    const text = rawText.trim().replace(/[.!?]+$/g, "");
    const patterns = [
        /^(?:please\s+)?(?:set|start)\s+(?:a\s+|the\s+)?timer\s+(?:for\s+)?(.+?)(?:\s+(?:to|called)\s+(.+))?$/i,
        /^(?:please\s+)?timer\s+(?:for\s+)?(.+?)(?:\s+(?:to|called)\s+(.+))?$/i,
        /^(?:please\s+)?(?:remind\s+me|set\s+(?:a\s+)?reminder|reminder)\s+in\s+(.+?)(?:\s+to\s+(.+))?$/i,
        /^(?:please\s+)?(?:remind\s+me|reminder)\s+to\s+(.+?)\s+in\s+(.+)$/i,
    ];
    for (let i = 0; i < patterns.length; i++) {
        const m = text.match(patterns[i]);
        if (!m)
            continue;
        if (i === 3) {
            const label = m[1].trim();
            const ms = parseDurationMs(m[2]);
            if (!ms)
                continue;
            return {
                ms,
                label,
                reply: `Okay, I'll remind you to ${label} in ${formatSpokenDuration(ms)}.`,
            };
        }
        const ms = parseDurationMs(m[1]);
        if (!ms)
            continue;
        const label = m[2]?.trim();
        return {
            ms,
            label,
            reply: label
                ? `Timer set: ${label} in ${formatSpokenDuration(ms)}.`
                : `Timer set for ${formatSpokenDuration(ms)}.`,
        };
    }
    return null;
}
/* ------------------------------------------------------------------ */
/* Shared text helpers                                                 */
/* ------------------------------------------------------------------ */
const FILE_LIKE_RE = /^[~.\w\\/:-]*\.[A-Za-z0-9]{1,8}$|^[~.\w\\/:-]+[\\/][\w .\\/-]+$/;
function looksLikeFilename(target) {
    const t = target.trim();
    return FILE_LIKE_RE.test(t);
}
function stripFraming(text) {
    let t = text.trim();
    t = t.replace(/^["'`](.*)["'`]$/s, "$1");
    return t.trim();
}
/* ------------------------------------------------------------------ */
/* Math evaluator                                                      */
/* ------------------------------------------------------------------ */
function tryMath(input) {
    let expr = input.trim().replace(/[?!.]+$/g, "");
    expr = expr
        .replace(/^(?:what(?:'s| is)|whats|calculate|compute|evaluate|solve|math)\s*/i, "")
        .replace(/\bequals?\b|\bwhat is\b/gi, "")
        .trim();
    if (!expr || expr.length > 200)
        return null;
    expr = expr
        .replace(/\bplus\b/gi, "+")
        .replace(/\bminus\b/gi, "-")
        .replace(/\b(?:times|multiplied by|x)\b/gi, "*")
        .replace(/\b(?:divided by|over)\b/gi, "/")
        .replace(/\bmod\b/gi, "%")
        .replace(/\^/g, "**")
        .replace(/\bpi\b/gi, String(Math.PI))
        .replace(/\bsqrt\b/gi, "√")
        .replace(/,/g, "");
    if (!/[0-9]/.test(expr))
        return null;
    if (!/^[0-9+\-*/%().\s√eE]+$/.test(expr))
        return null;
    if (!/[+\-*/%√]/.test(expr))
        return null;
    try {
        const value = evalMath(expr);
        if (!Number.isFinite(value))
            return null;
        const rounded = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
        let spoken = input.trim().replace(/[?!.]+$/g, "");
        spoken = spoken.replace(/^(?:hey\s+)?(?:what(?:'s| is)|whats|calculate|compute|evaluate|solve|math)\s+/i, "").trim();
        return { reply: `${spoken} is ${rounded}.`, expr };
    }
    catch {
        return null;
    }
}
function evalMath(source) {
    let i = 0;
    const s = source.replace(/\s+/g, "");
    const peek = () => s[i] ?? "";
    const eat = (ch) => {
        if (s[i] === ch) {
            i++;
            return true;
        }
        return false;
    };
    function parseExpr() {
        let value = parseTerm();
        for (;;) {
            if (eat("+"))
                value += parseTerm();
            else if (eat("-"))
                value -= parseTerm();
            else
                return value;
        }
    }
    function parseTerm() {
        let value = parseFactor();
        for (;;) {
            if (eat("*"))
                value *= parseFactor();
            else if (eat("/")) {
                const d = parseFactor();
                if (d === 0)
                    throw new Error("division by zero");
                value /= d;
            }
            else if (eat("%"))
                value %= parseFactor();
            else
                return value;
        }
    }
    function parseFactor() {
        let base = parseUnary();
        if (eat("**"))
            base = Math.pow(base, parseFactor());
        return base;
    }
    function parseUnary() {
        if (eat("+"))
            return parseUnary();
        if (eat("-"))
            return -parseUnary();
        if (eat("√"))
            return Math.sqrt(parseUnary());
        return parsePrimary();
    }
    function parsePrimary() {
        if (eat("(")) {
            const v = parseExpr();
            if (!eat(")"))
                throw new Error("unbalanced");
            return v;
        }
        const start = i;
        while (/[0-9.]/.test(peek()))
            i++;
        if (i > start)
            return Number(s.slice(start, i));
        if (eat("e"))
            return Math.E;
        throw new Error("unexpected token");
    }
    const result = parseExpr();
    if (i !== s.length)
        throw new Error("trailing input");
    return result;
}
/* ------------------------------------------------------------------ */
/* Open / launch                                                       */
/* ------------------------------------------------------------------ */
const SITE_ALIASES = {
    youtube: "https://www.youtube.com",
    google: "https://www.google.com",
    gmail: "https://mail.google.com",
    github: "https://github.com",
    twitter: "https://twitter.com",
    x: "https://x.com",
    reddit: "https://www.reddit.com",
    wikipedia: "https://www.wikipedia.org",
    netflix: "https://www.netflix.com",
    spotify: "https://open.spotify.com",
    whatsapp: "https://web.whatsapp.com",
    instagram: "https://www.instagram.com",
    facebook: "https://www.facebook.com",
    linkedin: "https://www.linkedin.com",
    amazon: "https://www.amazon.com",
    stackoverflow: "https://stackoverflow.com",
    openai: "https://chat.openai.com",
    chatgpt: "https://chat.openai.com",
    claude: "https://claude.ai",
    gemini: "https://gemini.google.com",
    maps: "https://maps.google.com",
    translate: "https://translate.google.com",
    outlook: "https://outlook.live.com",
    drive: "https://drive.google.com",
};
const APP_ALIASES = {
    notepad: "notepad.exe",
    "vs code": "code.cmd",
    vscode: "code.cmd",
    "visual studio code": "code.cmd",
    calculator: "calc.exe",
    calc: "calc.exe",
    paint: "mspaint.exe",
    cmd: "cmd.exe",
    "command prompt": "cmd.exe",
    terminal: "wt.exe",
    powershell: "powershell.exe",
    explorer: "explorer.exe",
    "file explorer": "explorer.exe",
    "task manager": "taskmgr.exe",
    settings: "ms-settings:",
    "control panel": "control.exe",
    snipping: "snippingtool.exe",
    "snipping tool": "snippingtool.exe",
    spotify: "spotify.exe",
    discord: "discord.exe",
    chrome: "chrome.exe",
    edge: "msedge.exe",
    firefox: "firefox.exe",
    word: "winword.exe",
    excel: "excel.exe",
    powerpoint: "powerpnt.exe",
    outlook: "outlook.exe",
    "media player": "wmplayer.exe",
    mediaplayer: "wmplayer.exe",
    vlc: "vlc.exe",
};
function looksLikeUrl(text) {
    return /^(?:https?:\/\/|www\.)\S+$/i.test(text.trim());
}
function normalizeUrl(text) {
    const t = text.trim();
    if (/^https?:\/\//i.test(t))
        return t;
    return "https://" + t.replace(/^www\./i, "www.");
}
function commandExistsInPath(cmd) {
    if (!isWindows)
        return true;
    const p = process.env.PATH ?? "";
    const exts = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";");
    const hasExt = exts.some((ext) => cmd.toLowerCase().endsWith(ext.toLowerCase()));
    for (const dir of p.split(";")) {
        if (!dir)
            continue;
        if (hasExt) {
            if (existsSync(join(dir, cmd)))
                return true;
        }
        else {
            for (const ext of exts) {
                if (existsSync(join(dir, cmd + ext)))
                    return true;
            }
        }
    }
    return false;
}
function parseOpenTarget(rawAfterOpen, cwd) {
    let target = unwrapQuotes(rawAfterOpen.trim().replace(/[.!?]+$/g, ""));
    if (!target)
        return null;
    target = target
        .replace(/^(?:the\s+|my\s+)?(?:folder|directory|dir)\s+/i, "")
        .replace(/^(?:the\s+|my\s+)?/, "");
    // URL
    if (looksLikeUrl(target)) {
        const url = normalizeUrl(target);
        return {
            command: isWindows ? `Start-Process ${psQuote(url)}` : `xdg-open ${JSON.stringify(url)}`,
            reply: `Opening ${url}.`,
            detach: true,
        };
    }
    // Folder shortcuts
    const loc = resolveLocationWord(target, cwd);
    if (loc) {
        return openPath(loc.dir, loc.label);
    }
    // "folder X" / "file X" / existing path
    const directPath = resolveUserPath(target, cwd);
    if (target !== "." && target !== ".." && existsSync(directPath)) {
        return openPath(directPath, target);
    }
    // Site aliases (with optional search or path)
    const key = target.toLowerCase();
    if (SITE_ALIASES[key]) {
        return openUrl(SITE_ALIASES[key], key);
    }
    const parts = target.split(/\s+/);
    if (parts.length >= 2) {
        const first = parts[0].toLowerCase();
        if (SITE_ALIASES[first]) {
            const rest = parts.slice(1).join(" ");
            const url = rest.startsWith("/")
                ? SITE_ALIASES[first].replace(/\/$/, "") + rest
                : SITE_ALIASES[first].replace(/\/$/, "") + "/search?q=" + encodeURIComponent(rest);
            return openUrl(url, target);
        }
    }
    if (key.endsWith(".com") || key.endsWith(".org") || key.endsWith(".net") || key.endsWith(".io")) {
        return openUrl(normalizeUrl(key), key);
    }
    // App aliases
    const appKey = target.toLowerCase().replace(/\s+app$/i, "");
    const appCmd = APP_ALIASES[appKey];
    if (appCmd) {
        if (appCmd.endsWith(":") || commandExistsInPath(appCmd) || !isWindows) {
            return openApp(appCmd, appKey);
        }
        if (isWindows) {
            const fallback = `Start-Process ${psQuote(appCmd)}`;
            return { command: fallback, reply: `Opening ${appKey}.`, detach: true };
        }
    }
    // Short single-word app names (notepad, chrome...) — try PATH, then fail politely.
    if (/^[a-z][\w.-]*$/i.test(target) && isWindows) {
        for (const ext of [".exe", ".cmd", ".bat"]) {
            if (commandExistsInPath(target + ext))
                return openApp(target + ext, target);
        }
        return {
            command: `Start-Process ${psQuote(target)}`,
            reply: `Trying to open ${target}.`,
            detach: true,
        };
    }
    return null;
}
function openPath(path, label) {
    return {
        command: isWindows ? `Start-Process ${psQuote(path)}` : `xdg-open ${JSON.stringify(path)}`,
        reply: `Opening ${label}.`,
        detach: true,
    };
}
function openUrl(url, label) {
    return {
        command: isWindows ? `Start-Process ${psQuote(url)}` : `xdg-open ${JSON.stringify(url)}`,
        reply: `Opening ${label}.`,
        detach: true,
    };
}
function openApp(cmd, label) {
    if (isWindows) {
        return { command: `Start-Process ${psQuote(cmd)}`, reply: `Opening ${label}.`, detach: true };
    }
    return { command: cmd, reply: `Opening ${label}.`, detach: true };
}
/* ------------------------------------------------------------------ */
/* File operations                                                     */
/* ------------------------------------------------------------------ */
function parseCreateFolder(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:create|make|new)\s+(?:a\s+)?(?:new\s+)?(?:folder|directory|dir)\s+(?:called\s+|named\s+)?(.+)$/i);
    if (!m)
        return null;
    const rest = m[1].trim().replace(/[.!?]+$/g, "");
    const { target, dir } = splitTargetAndLocation(rest, cwd);
    const name = unwrapQuotes(target);
    if (!name)
        return null;
    const dest = joinTarget(dir, name);
    const dirOnly = existsSync(dest) && isDirectory(dest);
    return {
        command: `New-Item -ItemType Directory -Force -Path ${psQuote(dest)} | Out-Null`,
        reply: dirOnly ? `${name} already exists.` : `Created folder ${basename(dest)}.`,
        emptyReply: "Nothing to report.",
    };
}
function parseCreateFile(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:create|make|new|touch)\s+(?:a\s+)?(?:new\s+)?(?:text\s+|empty\s+)?file\s+(?:called\s+|named\s+)?(.+?)(?:\s+(?:with\s+(?:content|text)\s+|containing\s+|saying\s+)(.+))?$/i);
    if (!m)
        return null;
    const targetRaw = m[1].trim().replace(/[.!?]+$/g, "");
    const content = m[2] !== undefined ? stripFraming(m[2]) : "";
    const { target, dir } = splitTargetAndLocation(targetRaw, cwd);
    const name = unwrapQuotes(target);
    if (!name || !looksLikeFilename(name))
        return null;
    const dest = joinTarget(dir, name);
    const parent = resolvePath(dest, "..");
    const prelude = existsSync(parent) ? "" : `New-Item -ItemType Directory -Force -Path ${psQuote(parent)} | Out-Null; `;
    const body = content ? `Set-Content -LiteralPath ${psQuote(dest)} -Value ${psQuote(content)} -Encoding UTF8` : `New-Item -ItemType File -Force -Path ${psQuote(dest)} | Out-Null`;
    return {
        command: prelude + body,
        reply: content ? `Created ${basename(dest)}.` : `Created empty file ${basename(dest)}.`,
    };
}
function parseWriteFile(text, cwd) {
    const m = text.match(/^(?:please\s+)?(append|write|put|add|save)\s+(.+?)\s+(?:to|in|into|onto)\s+(?:the\s+)?(?:file\s+)?(.+)$/i);
    if (!m)
        return null;
    const mode = m[1].toLowerCase();
    const content = stripFraming(m[2].replace(/^(?:this\s+)?(?:text|content|line)\s+/i, ""));
    const targetRaw = m[3].trim().replace(/[.!?]+$/g, "");
    if (!content)
        return null;
    const { target, dir } = splitTargetAndLocation(targetRaw, cwd);
    const name = unwrapQuotes(target);
    const dest = joinTarget(dir, name);
    if (!targetRaw)
        return null;
    const exists = existsSync(dest);
    if (!looksLikeFilename(name) && !exists)
        return null;
    if (mode === "append" || mode === "add") {
        return {
            command: `Add-Content -LiteralPath ${psQuote(dest)} -Value ${psQuote(content)} -Encoding UTF8`,
            reply: `Appended to ${basename(dest)}.`,
        };
    }
    return {
        command: `Set-Content -LiteralPath ${psQuote(dest)} -Value ${psQuote(content)} -Encoding UTF8`,
        reply: `Wrote to ${basename(dest)}.`,
    };
}
function parseReadFile(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:(?:read|show|open|display|view|cat)\s+(?:me\s+)?(?:the\s+)?(?:contents?\s+of\s+)?(?:file\s+)?)(.+)$/i);
    if (!m)
        return null;
    const raw = unwrapQuotes(m[1].trim().replace(/[.!?]+$/g, ""));
    if (!raw)
        return null;
    const { target, dir } = splitTargetAndLocation(raw, cwd);
    const name = unwrapQuotes(target);
    if (!looksLikeFilename(name) || /[?!]$/.test(raw))
        return null;
    const dest = joinTarget(dir, name);
    if (!existsSync(dest))
        return { reply: `I couldn't find ${name}.` };
    return {
        command: `Get-Content -LiteralPath ${psQuote(dest)} -TotalCount 80 -Encoding UTF8`,
        reply: `Reading ${basename(dest)}.`,
    };
}
function parseListFiles(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:list|show|what(?:'s| is)?)\s+(?:me\s+)?(?:the\s+)?(?:files|folders|contents|files and folders|everything)\s*(?:in|of|inside|on)?\s*(.*)$/i);
    if (!m)
        return null;
    const locRaw = m[1].trim().replace(/[.!?]+$/g, "");
    if (!locRaw && !/files|folders|contents|everything/i.test(text))
        return null;
    const { dir, label } = resolveDirTarget(locRaw || undefined, cwd);
    if (!existsSync(dir))
        return { reply: `I couldn't find ${label}.` };
    return {
        command: `Get-ChildItem -LiteralPath ${psQuote(dir)} | Select-Object -First 60 Name, Length | Format-Table -AutoSize | Out-String -Width 200`,
        reply: `Here's what's in ${label}.`,
        emptyReply: `${label} is empty.`,
    };
}
function parseSearchFiles(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:search(?:\s+for)?|find|look\s+for|locate)\s+(?:the\s+)?(?:file|files|folder|folders)?\s*(?:called\s+|named\s+)?(?:["']?(.+?)["']?)(?:\s+(?:in|under|inside|on)\s+(.+))?$/i);
    if (!m)
        return null;
    const pattern = unwrapQuotes(m[1].trim().replace(/[.!?]+$/g, ""));
    if (!pattern)
        return null;
    const locRaw = m[2]?.trim();
    const { dir, label } = resolveDirTarget(locRaw, cwd);
    if (!existsSync(dir))
        return { reply: `I couldn't find ${label}.` };
    const pat = pattern.includes("*") ? pattern : `*${pattern}*`;
    return {
        command: `Get-ChildItem -LiteralPath ${psQuote(dir)} -Recurse -Depth 3 -ErrorAction SilentlyContinue -Filter ${psQuote(pat)} | Select-Object -First 30 -ExpandProperty FullName`,
        reply: `Searching for ${pattern} in ${label}.`,
        emptyReply: `No matches for ${pattern} in ${label}.`,
    };
}
const PROTECTED_NAMES = new Set([
    "desktop",
    "documents",
    "downloads",
    "pictures",
    "music",
    "videos",
    "home",
    "windows",
    "system32",
    "program files",
    "users",
]);
function parseDelete(text, cwd) {
    const m = text.match(/^(?:please\s+)?(?:delete|remove|erase|get\s+rid\s+of|trash)\s+(?:the\s+)?(.*)$/i);
    if (!m)
        return null;
    let rest = m[1].trim().replace(/[.!?]+$/g, "");
    if (!rest)
        return null;
    // Ignore non-file uses: "delete the last line", "remove duplicates" handled elsewhere/brain.
    const { target, dir } = splitTargetAndLocation(rest, cwd);
    let name = unwrapQuotes(target.replace(/^(?:file|folder|directory|dir)\s+/i, ""));
    if (/^(?:all|everything|everything\s+in)\b/i.test(name)) {
        const parent = resolvePath(dir, "..");
        const base = basename(dir).toLowerCase();
        if (dir === cwd || dir === homedir() || PROTECTED_NAMES.has(base) || isProtectedRoot(dir)) {
            return { reply: "I won't delete that folder." };
        }
        return {
            command: `Remove-Item -LiteralPath ${psQuote(dir)} -Recurse -Force`,
            confirm: `deletes the folder ${basename(dir)} and everything inside it`,
            doneReply: `Deleted the folder ${basename(dir)}.`,
        };
    }
    if (!looksLikeFilename(name)) {
        // Maybe "delete foo.txt" where foo.txt matches pattern; otherwise let brain handle.
        if (!/\s/.test(name) && name.length > 0) {
            const candidate = joinTarget(dir, name);
            if (existsSync(candidate)) {
                return deleteIntent(candidate, dir, cwd);
            }
        }
        return null;
    }
    const dest = joinTarget(dir, name);
    if (!existsSync(dest))
        return { reply: `I couldn't find ${name}.` };
    return deleteIntent(dest, dir, cwd);
}
function isProtectedRoot(dir) {
    const normalized = resolvePath(dir).toLowerCase();
    const home = homedir().toLowerCase();
    if (normalized === home)
        return true;
    if (/^[a-z]:\\?$/.test(normalized + (normalized.endsWith("\\") ? "" : "\\")))
        return true;
    if (normalized === resolvePath(home, "..").toLowerCase())
        return true;
    return false;
}
function deleteIntent(dest, _dir, cwd) {
    const name = basename(dest);
    const lower = name.toLowerCase();
    if (dest === cwd || dest === homedir() || PROTECTED_NAMES.has(lower) || isProtectedRoot(dest)) {
        return { reply: `I won't delete ${name}.` };
    }
    const isDir = isDirectory(dest);
    const label = isDir ? `folder ${name}` : name;
    return {
        command: isDir
            ? `Remove-Item -LiteralPath ${psQuote(dest)} -Recurse -Force`
            : `Remove-Item -LiteralPath ${psQuote(dest)} -Force`,
        reply: `Delete ${label}?`,
        confirm: isDir ? `deletes the folder ${name} and everything inside it` : `deletes ${name}`,
        doneReply: isDir ? `Deleted the folder ${name}.` : `Deleted ${name}.`,
    };
}
/* ------------------------------------------------------------------ */
/* Clipboard, system controls, info, weather, search                   */
/* ------------------------------------------------------------------ */
function parseClipboard(text) {
    const low = text.trim().toLowerCase();
    if (/^(?:what(?:'s| is)?\s+(?:in|on)\s+(?:my\s+|the\s+)?clipboard|read\s+(?:my\s+|the\s+)?clipboard|show\s+(?:my\s+|the\s+)?clipboard)(?:[.!?]+)?$/.test(low)) {
        return {
            command: "Get-Clipboard -Raw",
            reply: "",
            emptyReply: "The clipboard is empty.",
        };
    }
    const m = text.match(/^(?:please\s+)?(?:copy|put)\s+(.+?)(?:\s+(?:to|into|onto)\s+(?:the\s+|my\s+)?clipboard)?[.!?]*$/i);
    if (!m)
        return null;
    const isCopy = /^(?:please\s+)?copy\b/i.test(text);
    const hasClip = /clipboard/i.test(text);
    if (!isCopy && !hasClip)
        return null;
    const content = stripFraming(m[1]);
    if (!content)
        return null;
    return {
        command: `Set-Clipboard -Value ${psQuote(content)}`,
        reply: `Copied "${content.length > 40 ? content.slice(0, 40) + "…" : content}" to the clipboard.`,
    };
}
function parseSystemControl(text) {
    const t = text.trim().replace(/[.!?]+$/g, "").toLowerCase();
    if (/^(?:cancel|abort)\s+(?:the\s+)?(?:shutdown|restart|sleep|hibernation)(?: please)?$/.test(t) || t === "shutdown cancel" || t === "cancel shutdown" || t === "shutdown -a") {
        return { command: "shutdown /a", reply: "Cancelled the pending shutdown." };
    }
    if (/^(?:lock|lock\s+the\s+(?:computer|pc|screen|workstation)|lock\s+(?:my\s+)?(?:computer|pc|screen|workstation))(?: now)?(?: please)?$/.test(t)) {
        return { command: "rundll32.exe user32.dll,LockWorkStation", reply: "Locking the computer." };
    }
    if (/^(?:sleep|hibernate|suspend)\s+(?:the\s+)?(?:computer|pc|laptop|system)?(?: now)?(?: please)?$/.test(t) || t === "go to sleep" || /^shut\s+down\s+(?:the\s+)?(?:computer|pc|laptop|system)(?:\s+now)?(?:\s+please)?$/.test(t)) {
        const hibernate = /hibernate/.test(t);
        if (isWindows) {
            return {
                command: hibernate ? "shutdown /h" : "rundll32.exe powrprof.dll,SetSuspendState 0,1,0",
                confirm: hibernate ? "hibernates the computer" : "puts the computer to sleep",
                doneReply: hibernate ? "Hibernating the computer." : "Putting the computer to sleep.",
            };
        }
        return {
            command: hibernate ? "systemctl hibernate" : "systemctl suspend",
            confirm: hibernate ? "hibernates the computer" : "suspends the computer",
            doneReply: hibernate ? "Hibernating the computer." : "Suspending the computer.",
        };
    }
    if (/^(?:restart|reboot)(?:\s+(?:the\s+)?(?:computer|pc|laptop|system))?(?:\s+now)?(?:\s+please)?$/.test(t) || t === "restart computer" || t === "reboot computer") {
        return {
            command: isWindows ? "Restart-Computer -Force" : "shutdown -r now",
            confirm: "restarts the computer",
            doneReply: "Restarting the computer.",
        };
    }
    if (/^(?:shut\s*down|power\s+off|turn\s+off)(?:\s+(?:the\s+)?(?:computer|pc|laptop|system))?(?:\s+now)?(?:\s+please)?$/.test(t)) {
        return {
            command: isWindows ? "Stop-Computer -Force" : "shutdown -h now",
            confirm: "shuts down the computer",
            doneReply: "Shutting down the computer.",
        };
    }
    return null;
}
function parseVolumeAndScreenshot(text) {
    const t = text.trim().replace(/[.!?]+$/g, "").toLowerCase();
    const up = /^(?:(?:turn\s+)?(?:the\s+)?(?:volume|sound)\s+up|increase\s+(?:the\s+)?(?:volume|sound)|volume\s+up|louder|turn\s+it\s+up)(?:\s+(?:a\s+bit|a\s+little|please))*$/.test(t);
    const down = /^(?:(?:turn\s+)?(?:the\s+)?(?:volume|sound)\s+down|decrease\s+(?:the\s+)?(?:volume|sound)|lower\s+(?:the\s+)?(?:volume|sound)|volume\s+down|quieter|turn\s+it\s+down)(?:\s+(?:a\s+bit|a\s+little|please))*$/.test(t);
    if (up || down) {
        const key = up ? 0xaf : 0xae;
        return {
            command: `1..5 | ForEach-Object { (New-Object -ComObject WScript.Shell).SendKeys([char]${key}) }`,
            reply: up ? "Turned the volume up." : "Turned the volume down.",
        };
    }
    if (/^(?:mute|unmute|toggle\s+mute|toggle\s+(?:the\s+)?sound)(?:\s+(?:the\s+)?(?:volume|sound|audio))?$/.test(t)) {
        return {
            command: "$w = New-Object -ComObject WScript.Shell; $w.SendKeys([char]173)",
            reply: "Toggled mute.",
        };
    }
    if (/^(?:take\s+a\s+screenshot|screenshot|grab\s+(?:a\s+)?screenshot|capture\s+(?:the\s+)?screen)(?:\s+(?:please|now))?$/.test(t)) {
        const dir = knownFolder("pictures");
        const file = join(dir, `screenshot-${Date.now()}.png`);
        const script = [
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
            "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen",
            "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
            "$g = [System.Drawing.Graphics]::FromImage($bmp)",
            "$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)",
            `$bmp.Save(${psQuote(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
            "$g.Dispose(); $bmp.Dispose()",
            `Write-Output ${psQuote(file)}`,
        ].join("; ");
        return {
            command: script,
            reply: "Screenshot saved to Pictures.",
            emptyReply: "Screenshot taken.",
        };
    }
    return null;
}
function parseSystemInfo(text) {
    const t = text.trim().replace(/[.!?]+$/g, "").toLowerCase();
    if (/^(?:what(?:'s| is)?\s+)?(?:my\s+)?(?:ip|ip\s+address)(?:\s+address)?$/.test(t) || t === "show my ip" || t === "check my ip" || t === "get my ip") {
        return {
            command: "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch 'Loopback' -and $_.IPAddress -notlike '169.254*' } | Select-Object -ExpandProperty IPAddress) -join ', '",
            reply: "Your IP address is {out}.",
        };
    }
    if (/^(?:(?:what(?:'s| is)|how(?:'s| is)|check|show|tell\s+me)\s+)?(?:the\s+|my\s+)?battery(?:\s+(?:level|status|percentage))?(?:\s+(?:right\s+)?now)?$/.test(t) ||
        t === "check battery" ||
        t === "check the battery") {
        return {
            command: "$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { $p = [math]::Round($b.EstimatedChargeRemaining); \"$p% remaining\" } else { 'No battery detected.' }",
            reply: "Battery: {out}.",
        };
    }
    if (/^(?:(?:what(?:'s| is)|how(?:'s| is)|check|show)\s+)?(?:the\s+|my\s+)?disk\s+space$/.test(t) ||
        /^(?:check\s+)?(?:free\s+)?(?:disk|drive|storage)\s+(?:space|usage)$/.test(t) ||
        /^check\s+(?:disk|drive)\s+space$/.test(t) ||
        /^how\s+much\s+(?:disk|storage|space)\s+(?:do\s+i\s+have|is\s+left|is\s+free)$/.test(t)) {
        return {
            command: "Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null } | ForEach-Object { \"{0}: {1:N1} GB free of {2:N1} GB\" -f $_.Name, ($_.Free/1GB), (($_.Used+$_.Free)/1GB) }",
            reply: "{out}",
            emptyReply: "I couldn't read disk usage.",
        };
    }
    if (/^(?:(?:what(?:'s| is)|how(?:'s| is)|check|show|tell\s+me)\s+)?(?:the\s+|my\s+)?(?:ram|memory)(?:\s+(?:usage|status|level))?$/.test(t) ||
        /^how\s+much\s+(?:ram|memory)(?:\s+(?:do\s+i\s+have|is\s+left|is\s+free|is\s+in\s+use))?$/.test(t)) {
        return {
            command: "$os = Get-CimInstance Win32_OperatingSystem; $total = [math]::Round($os.TotalVisibleMemorySize/1MB,1); $free = [math]::Round($os.FreePhysicalMemory/1MB,1); \"$free GB free of $total GB\"",
            reply: "Memory: {out}.",
        };
    }
    if (/^(?:who\s+am\s+i|what(?:'s| is)?\s+my\s+username|username|current\s+user)$/.test(t)) {
        return {
            command: "[System.Security.Principal.WindowsIdentity]::GetCurrent().Name",
            reply: "You are signed in as {out}.",
        };
    }
    if (/^(?:system\s+info|system\s+information|computer\s+info|about\s+(?:this\s+)?(?:computer|pc|system))$/.test(t)) {
        return {
            command: "$os = Get-CimInstance Win32_OperatingSystem; $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name; \"$($os.Caption) | $cpu | $([math]::Round($os.TotalVisibleMemorySize/1MB,1)) GB RAM | up $([math]::Round(((Get-Date)-$os.LastBootUpTime).TotalHours,1)) h\"",
            reply: "{out}",
            emptyReply: "I couldn't read system information.",
        };
    }
    return null;
}
async function fetchWeather(cityRaw) {
    const city = cityRaw.trim().replace(/[.!?]+$/g, "").replace(/^(?:in|for|at)\s+/i, "") || "";
    const url = `https://wttr.in/${encodeURIComponent(city || "")}?format=${encodeURIComponent("%l: %C %t, feels like %f, humidity %h, wind %w")}`;
    try {
        const res = await fetch(url, { headers: { "User-Agent": "curl/8.0 aevora" } });
        if (!res.ok)
            return { reply: `I couldn't get the weather for ${city || "your location"} right now.` };
        const body = (await res.text()).trim().replace(/\+/g, " ").replace(/\s+/g, " ");
        if (!body || /Unknown location|service unavailable/i.test(body)) {
            return { reply: `I couldn't find weather for ${city || "your location"}.` };
        }
        const cleaned = body.replace(/^([^:]+):\s*/, "$1: ").replace(/\s*,\s*/g, ", ");
        return { reply: `Weather — ${cleaned}.` };
    }
    catch {
        return { reply: "I couldn't reach the weather service." };
    }
}
function parseSearch(text) {
    const m = text.match(/^(?:please\s+)?(?:search(?:\s+the)?\s+(?:web|internet|online|google)|web\s+search|google|look\s+(?:it\s+)?up|search\s+for)\s+(.+)$/i);
    if (!m)
        return null;
    const query = m[1]
        .trim()
        .replace(/^(?:for|about)\s+/i, "")
        .replace(/[.!?]+$/g, "")
        .trim();
    if (!query)
        return null;
    if (/^(?:files?|folders?)\b/i.test(query))
        return null;
    const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    return {
        command: isWindows ? `Start-Process ${psQuote(url)}` : `xdg-open ${JSON.stringify(url)}`,
        reply: `Searching the web for ${query}.`,
        detach: true,
    };
}
/* ------------------------------------------------------------------ */
/* Shell command detection                                             */
/* ------------------------------------------------------------------ */
const RAW_COMMAND_WORDS = new Set([
    "git",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "bun",
    "node",
    "python",
    "python3",
    "pip",
    "pip3",
    "uv",
    "cargo",
    "rustc",
    "go",
    "dotnet",
    "java",
    "javac",
    "gcc",
    "g++",
    "clang",
    "make",
    "cmake",
    "docker",
    "docker-compose",
    "kubectl",
    "helm",
    "terraform",
    "gh",
    "aws",
    "az",
    "gcloud",
    "curl",
    "wget",
    "ping",
    "tracert",
    "traceroute",
    "nslookup",
    "ipconfig",
    "ifconfig",
    "netstat",
    "tasklist",
    "taskkill",
    "systeminfo",
    "hostname",
    "whoami",
    "where",
    "which",
    "dir",
    "ls",
    "ll",
    "cd",
    "pwd",
    "echo",
    "cat",
    "type",
    "mkdir",
    "rmdir",
    "copy",
    "xcopy",
    "robocopy",
    "move",
    "ren",
    "rename",
    "del",
    "rm",
    "rmi",
    "touch",
    "chmod",
    "chown",
    "find",
    "findstr",
    "grep",
    "sed",
    "awk",
    "sort",
    "uniq",
    "wc",
    "head",
    "tail",
    "code",
    "start",
    "start-process",
    "get-childitem",
    "get-content",
    "get-process",
    "get-service",
    "get-command",
    "get-date",
    "get-location",
    "get-help",
    "get-item",
    "get-itemproperty",
    "set-content",
    "add-content",
    "set-location",
    "new-item",
    "remove-item",
    "copy-item",
    "move-item",
    "rename-item",
    "select-string",
    "select-object",
    "where-object",
    "foreach-object",
    "format-table",
    "out-string",
    "out-file",
    "invoke-webrequest",
    "invoke-restmethod",
    "invoke-expression",
    "test-path",
    "test-connection",
    "stop-process",
    "start-process",
    "restart-service",
    "stop-service",
    "set-executionpolicy",
    "winget",
    "choco",
    "scoop",
    "shutdown",
    "restart-computer",
    "stop-computer",
    "explorer",
    "notepad",
    "calc",
    "mspaint",
    "cmd",
    "powershell",
    "pwsh",
    "bash",
    "sh",
    "vim",
    "nano",
    "open",
    "export",
    "source",
    "env",
    "printenv",
    "man",
    "tree",
    "du",
    "df",
    "ps",
    "top",
    "kill",
    "pkill",
    "journalctl",
    "systemctl",
    "apt",
    "apt-get",
    "brew",
    "pacman",
    "rustup",
    "grok",
    "codex",
    "gemini",
    "opencode",
]);
function looksLikeShellCommand(text) {
    const t = text.trim();
    if (!t)
        return false;
    if (/[|;&<>`]|\$\(/.test(t))
        return true;
    if (/^[A-Za-z]:\\/.test(t) || /^\.\.?[\\/]/.test(t) || /^~[\\/]/.test(t))
        return true;
    if (/\.(?:exe|cmd|bat|ps1|sh|com)\b/i.test(t))
        return true;
    const first = t.split(/\s+/)[0].toLowerCase().replace(/^.*[\\/]/, "");
    return RAW_COMMAND_WORDS.has(first);
}
function parseExplicitShell(text) {
    const prefixes = [
        /^(?:please\s+)?(?:shell|powershell|terminal|cmd|console)\s*[:\-]?\s*(?:command\s+)?(.+)$/i,
        /^(?:please\s+)?(?:run|execute|exec)\s+(?:the\s+)?(?:shell\s+|powershell\s+|terminal\s+|cmd\s+)?command\s*[:\-]?\s*(.+)$/i,
    ];
    for (const re of prefixes) {
        const m = text.trim().match(re);
        if (m) {
            const cmd = stripFraming(m[1]);
            if (cmd)
                return { command: cmd, reply: "" };
        }
    }
    const m2 = text.trim().match(/^(?:please\s+)?(?:run|execute|exec)\s+(.+)$/i);
    if (m2) {
        const cmd = stripFraming(m2[1]);
        if (cmd && looksLikeShellCommand(cmd))
            return { command: cmd, reply: "" };
    }
    if (looksLikeShellCommand(text)) {
        return { command: text.trim(), reply: "" };
    }
    return null;
}
/* ------------------------------------------------------------------ */
/* Output summary                                                      */
/* ------------------------------------------------------------------ */
export function summarizeOutput(output, maxLines = 4, maxChars = 360) {
    const lines = output
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+$/g, "").trim())
        .filter(Boolean);
    const unique = [];
    for (const line of lines) {
        if (unique[unique.length - 1] !== line)
            unique.push(line);
    }
    let text = unique.slice(0, maxLines).join("; ").replace(/\s{2,}/g, " ");
    if (unique.length > maxLines)
        text += "; …";
    if (text.length > maxChars)
        text = text.slice(0, maxChars).replace(/\s+\S*$/, "") + "…";
    return text;
}
/* ------------------------------------------------------------------ */
/* Main local intent parser                                            */
/* ------------------------------------------------------------------ */
const local = (intent) => ({ kind: "local", intent });
export async function parseLocalIntent(rawText, cwd) {
    const text = rawText.trim();
    if (!text)
        return null;
    // Timers first ("remind me in 5 minutes to ...").
    const timer = parseTimerIntent(text);
    if (timer)
        return { kind: "timer", timer };
    // Time & date.
    const t = text.replace(/[.!?]+$/g, "").toLowerCase();
    if (/^(?:hey\s+)?(?:what(?:'s| is)?\s+(?:the\s+)?time(?:\s+is\s+it)?|what\s+time\s+is\s+it|time|tell\s+me\s+(?:the\s+)?(?:current\s+)?time|current\s+time|what\s+time\s+do\s+we\s+have)(?:\s+(?:right\s+)?now)?$/.test(t)) {
        return local({
            command: isWindows ? 'Get-Date -Format "h:mm tt"' : 'date +"%-I:%M %p"',
            reply: "It's {out}.",
            emptyReply: "I couldn't read the clock.",
        });
    }
    if (/^(?:hey\s+)?(?:what(?:'s| is)?\s+(?:the\s+)?(?:date|today(?:'s\s+date)?)(?:\s+today)?|what\s+day\s+is\s+(?:it|today)|what(?:'s| is)?\s+today(?:'s)?\s+date|today(?:'s)?\s+date|date|tell\s+me\s+(?:the\s+)?(?:current\s+)?date|current\s+date)$/.test(t)) {
        return local({
            command: isWindows ? 'Get-Date -Format "dddd, MMMM d, yyyy"' : 'date +"%A, %B %-d, %Y"',
            reply: "Today is {out}.",
            emptyReply: "I couldn't read the date.",
        });
    }
    // Math.
    const math = tryMath(text);
    if (math)
        return local({ reply: math.reply });
    // Weather (network).
    const weatherM = text.match(/^(?:hey\s+)?(?:what(?:'s| is)|how(?:'s| is)?)?\s*(?:the\s+)?weather(?:\s+(?:like|report))?(?:\s+(?:today|now|outside))?(?:\s+(?:in|for|at)\s+(.+?))?[?.!]*$/i);
    if (weatherM && /weather/i.test(text)) {
        const city = (weatherM[1] ?? "").trim();
        return local(await fetchWeather(city));
    }
    // Clipboard.
    const clip = parseClipboard(text);
    if (clip)
        return local(clip);
    // System controls.
    const control = parseSystemControl(text);
    if (control)
        return local(control);
    // Volume & screenshots.
    const media = parseVolumeAndScreenshot(text);
    if (media)
        return local(media);
    // System info.
    const info = parseSystemInfo(text);
    if (info)
        return local(info);
    // Open / launch / go to.
    const openM = text.match(/^(?:please\s+)?(?:open|launch|go\s+to|visit)\s+(.+)$/i);
    if (openM) {
        const opened = parseOpenTarget(openM[1], cwd);
        if (opened)
            return local(opened);
    }
    // Create folder / file.
    const folder = parseCreateFolder(text, cwd);
    if (folder)
        return local(folder);
    const createFile = parseCreateFile(text, cwd);
    if (createFile)
        return local(createFile);
    // Write / append to file.
    const write = parseWriteFile(text, cwd);
    if (write)
        return local(write);
    // List files.
    const list = parseListFiles(text, cwd);
    if (list)
        return local(list);
    // Read file.
    const read = parseReadFile(text, cwd);
    if (read)
        return local(read);
    // Search files (only with file context) vs. web search.
    const fileContext = /\b(?:files?|folders?|director(?:y|ies))\b/i.test(text) || /\*|\?/.test(text);
    if (fileContext) {
        const searchFiles = parseSearchFiles(text, cwd);
        if (searchFiles)
            return local(searchFiles);
    }
    const web = parseSearch(text);
    if (web)
        return local(web);
    if (!fileContext) {
        const searchFiles = parseSearchFiles(text, cwd);
        if (searchFiles)
            return local(searchFiles);
    }
    // Delete.
    const del = parseDelete(text, cwd);
    if (del)
        return local(del);
    // Explicit shell / raw commands.
    const shell = parseExplicitShell(text);
    if (shell)
        return local(shell);
    return null;
}
