import { spawn } from "node:child_process";
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
const READY_MARK = "__AEVORA_READY__";
const ERROR_MARK = "__AEVORA_ERROR__";
let listener = null;
let speakProc = null;
let speakResolve = null;
function encode(script) {
    return Buffer.from(script, "utf16le").toString("base64");
}
export function voiceSupported() {
    return isWindows;
}
export function voiceBackend() {
    if (isWindows)
        return "Windows speech (System.Speech)";
    if (isMac)
        return "macOS say (text-to-speech only)";
    return "spd-say / espeak (text-to-speech only)";
}
function settleSpeak() {
    const resolve = speakResolve;
    speakResolve = null;
    if (resolve)
        resolve();
}
export function stopListening() {
    if (listener) {
        listener.stopped = true;
        try {
            listener.proc.kill();
        }
        catch {
            /* ignore */
        }
        listener = null;
    }
}
export function stopSpeaking() {
    if (speakProc) {
        const proc = speakProc;
        speakProc = null;
        try {
            proc.kill();
        }
        catch {
            /* ignore */
        }
    }
    settleSpeak();
}
export function stopVoice() {
    stopListening();
    stopSpeaking();
}
/**
 * Start a persistent dictation listener (Windows System.Speech) that keeps
 * recognizing phrases and streams each utterance to `onText`. Returns false
 * when the recognizer could not be launched at all.
 */
export function startVoiceListener(onText, onError) {
    if (!isWindows) {
        onError("speech recognition needs Windows speech (System.Speech)");
        return false;
    }
    stopListening();
    const script = [
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        "Add-Type -AssemblyName System.Speech",
        "try {",
        "  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine",
        "  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
        "  $engine.SetInputToDefaultAudioDevice()",
        `  [Console]::Out.WriteLine('${READY_MARK}')`,
        "  [Console]::Out.Flush()",
        "  while ($true) {",
        "    $result = $engine.Recognize([TimeSpan]::FromSeconds(20))",
        "    if ($result -ne $null -and $result.Text) {",
        "      [Console]::Out.WriteLine($result.Text)",
        "      [Console]::Out.Flush()",
        "    }",
        "  }",
        "} catch {",
        `  [Console]::Out.WriteLine('${ERROR_MARK}' + $_.Exception.Message)`,
        "  [Console]::Out.Flush()",
        "  exit 1",
        "}",
    ].join("\r\n");
    let proc;
    try {
        proc = spawn("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            encode(script),
        ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    }
    catch (err) {
        onError(err instanceof Error ? err.message : "failed to start speech recognition");
        return false;
    }
    const entry = { proc, stopped: false };
    listener = entry;
    let reported = false;
    let lineBuf = "";
    let errBuf = "";
    const fail = (message) => {
        if (reported || entry.stopped)
            return;
        reported = true;
        if (listener === entry)
            listener = null;
        onError(message);
    };
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk) => {
        lineBuf += chunk;
        let match = lineBuf.match(/\r?\n/);
        while (match && match.index !== undefined) {
            const line = lineBuf.slice(0, match.index).trim();
            lineBuf = lineBuf.slice(match.index + match[0].length);
            if (line) {
                if (line === READY_MARK) {
                    /* recognizer is live */
                }
                else if (line.startsWith(ERROR_MARK)) {
                    fail(line.slice(ERROR_MARK.length).trim() || "speech recognition failed");
                }
                else {
                    onText(line);
                }
            }
            match = lineBuf.match(/\r?\n/);
        }
    });
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk) => {
        errBuf += chunk;
    });
    proc.on("error", (err) => {
        fail(err.message);
    });
    proc.on("close", (code) => {
        if (listener === entry)
            listener = null;
        if (reported || entry.stopped)
            return;
        const lines = errBuf
            .replace(/#<\s*CLIXML/g, "")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        fail(lines[0] ?? `speech recognizer stopped (code ${code ?? "unknown"})`);
    });
    return true;
}
/**
 * Speak text out loud. The returned promise settles when the speech finishes
 * (or when playback is stopped / fails), so callers can wait before listening
 * again and avoid the recognizer hearing its own voice.
 */
export function speak(text) {
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean)
        return Promise.resolve();
    stopSpeaking();
    return new Promise((resolve) => {
        let settled = false;
        const guard = setTimeout(() => stopSpeaking(), Math.max(15000, Math.min(180000, clean.length * 120 + 5000)));
        speakResolve = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(guard);
            resolve();
        };
        const attach = (proc) => {
            speakProc = proc;
            const finish = () => {
                if (speakProc === proc) {
                    speakProc = null;
                    settleSpeak();
                }
            };
            proc.on("error", finish);
            proc.on("close", finish);
        };
        if (isWindows) {
            const script = [
                "Add-Type -AssemblyName System.Speech",
                "$ErrorActionPreference = 'SilentlyContinue'",
                "$text = [Console]::In.ReadToEnd()",
                "if ($text) {",
                "  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
                "  $s.Rate = 0",
                "  $s.Speak($text)",
                "  $s.Dispose()",
                "}",
            ].join("\r\n");
            let proc;
            try {
                proc = spawn("powershell.exe", [
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    encode(script),
                ], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
            }
            catch {
                settleSpeak();
                return;
            }
            attach(proc);
            try {
                proc.stdin?.end(clean);
            }
            catch {
                /* ignore */
            }
            return;
        }
        if (isMac) {
            let proc;
            try {
                proc = spawn("say", [clean], { stdio: "ignore" });
            }
            catch {
                settleSpeak();
                return;
            }
            attach(proc);
            return;
        }
        let proc;
        try {
            proc = spawn("spd-say", ["-w", clean], { stdio: "ignore" });
        }
        catch {
            try {
                attach(spawn("espeak", [clean], { stdio: "ignore" }));
            }
            catch {
                settleSpeak();
            }
            return;
        }
        speakProc = proc;
        proc.on("error", () => {
            if (speakProc !== proc)
                return;
            speakProc = null;
            try {
                attach(spawn("espeak", [clean], { stdio: "ignore" }));
            }
            catch {
                settleSpeak();
            }
        });
        proc.on("close", () => {
            if (speakProc === proc) {
                speakProc = null;
                settleSpeak();
            }
        });
    });
}
