import { spawn } from "node:child_process";
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
let listenProc = null;
let speakProc = null;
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
export function stopListening() {
    if (listenProc) {
        try {
            listenProc.kill();
        }
        catch {
            /* ignore */
        }
        listenProc = null;
    }
}
export function stopSpeaking() {
    if (speakProc) {
        try {
            speakProc.kill();
        }
        catch {
            /* ignore */
        }
        speakProc = null;
    }
}
export function stopVoice() {
    stopListening();
    stopSpeaking();
}
export function listenOnce(timeoutMs = 8000) {
    if (!isWindows)
        return Promise.resolve(null);
    stopListening();
    const script = [
        "Add-Type -AssemblyName System.Speech",
        "$ErrorActionPreference = 'Stop'",
        "try {",
        "  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine",
        "  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
        "  $engine.SetInputToDefaultAudioDevice()",
        `  $result = $engine.Recognize([TimeSpan]::FromMilliseconds(${Math.max(1000, Math.floor(timeoutMs))}))`,
        "  if ($result -ne $null) { [Console]::Out.WriteLine($result.Text) }",
        "  $engine.Dispose()",
        "} catch {",
        "  [Console]::Error.WriteLine($_.Exception.Message)",
        "  exit 1",
        "}",
    ].join("\r\n");
    return new Promise((resolvePromise, rejectPromise) => {
        let out = "";
        let err = "";
        let settled = false;
        let proc;
        try {
            proc = spawn("powershell.exe", [
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encode(script),
            ], { windowsHide: true });
        }
        catch {
            resolvePromise(null);
            return;
        }
        listenProc = proc;
        const finish = (fn) => {
            if (settled)
                return;
            settled = true;
            if (listenProc === proc)
                listenProc = null;
            fn();
        };
        const hard = setTimeout(() => {
            try {
                proc.kill();
            }
            catch {
                /* ignore */
            }
            finish(() => resolvePromise(out.trim() || null));
        }, Math.max(2500, timeoutMs + 2500));
        proc.stdout?.setEncoding("utf8");
        proc.stdout?.on("data", (chunk) => {
            out += chunk;
        });
        proc.stderr?.setEncoding("utf8");
        proc.stderr?.on("data", (chunk) => {
            err += chunk;
        });
        proc.on("error", () => {
            clearTimeout(hard);
            finish(() => resolvePromise(null));
        });
        proc.on("close", (code) => {
            clearTimeout(hard);
            const text = out.trim();
            if (code === 0) {
                finish(() => resolvePromise(text || null));
                return;
            }
            const message = err.trim().split(/\r?\n/)[0] || "speech recognition failed";
            finish(() => rejectPromise(new Error(message)));
        });
    });
}
export function speak(text) {
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean)
        return;
    stopSpeaking();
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
            return;
        }
        speakProc = proc;
        proc.on("error", () => {
            if (speakProc === proc)
                speakProc = null;
        });
        proc.on("close", () => {
            if (speakProc === proc)
                speakProc = null;
        });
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
            return;
        }
        speakProc = proc;
        proc.on("error", () => {
            if (speakProc === proc)
                speakProc = null;
        });
        proc.on("close", () => {
            if (speakProc === proc)
                speakProc = null;
        });
        return;
    }
    let proc;
    try {
        proc = spawn("spd-say", ["-w", clean], { stdio: "ignore" });
    }
    catch {
        return;
    }
    speakProc = proc;
    proc.on("error", () => {
        if (speakProc === proc)
            speakProc = null;
        try {
            spawn("espeak", [clean], { stdio: "ignore" }).on("error", () => {
                /* ignore */
            });
        }
        catch {
            /* ignore */
        }
    });
    proc.on("close", () => {
        if (speakProc === proc)
            speakProc = null;
    });
}
