import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
const READY_MARK = "__AEVORA_READY__";
const ERROR_MARK = "__AEVORA_ERROR__";
export const DEFAULT_VOICE_STYLE = "female";
const ELEVENLABS_MODEL = "eleven_flash_v2_5";
const ELEVENLABS_OUTPUT_FORMAT = "pcm_24000";
const ELEVENLABS_SAMPLE_RATE = 24000;
const VOICE_STYLES = {
    female: {
        voiceId: "EXAVITQu4vr4xnSDxMaL",
        voiceName: "Sarah",
        sapiGender: "Female",
        macVoice: "Samantha",
        espeakVoice: "en+f3",
    },
    male: {
        voiceId: "JBFqnCBsd6RMkjVDRZzb",
        voiceName: "George",
        sapiGender: "Male",
        macVoice: "Alex",
        espeakVoice: "en+m3",
    },
};
let listener = null;
let speakProc = null;
let speakResolve = null;
let speakAbort = null;
let speakCleanup = null;
function encode(script) {
    return Buffer.from(script, "utf16le").toString("base64");
}
export function normalizeVoiceStyle(value) {
    if (typeof value !== "string")
        return null;
    const v = value.trim().toLowerCase();
    if (v === "female" || v === "f" || v === "woman" || v === "girl")
        return "female";
    if (v === "male" || v === "m" || v === "man" || v === "guy")
        return "male";
    return null;
}
export function elevenLabsApiKey(env = process.env) {
    const primary = (env.ELEVENLABS_API_KEY ?? "").trim();
    if (primary)
        return primary;
    return (env.ELEVEN_API_KEY ?? "").trim();
}
export function voiceProfile(style = DEFAULT_VOICE_STYLE, env = process.env) {
    const preset = VOICE_STYLES[style];
    const override = (env.ELEVENLABS_VOICE_ID ?? "").trim();
    return {
        style,
        voiceId: override || preset.voiceId,
        voiceName: override ? "Custom" : preset.voiceName,
        modelId: (env.ELEVENLABS_MODEL ?? "").trim() || ELEVENLABS_MODEL,
        outputFormat: ELEVENLABS_OUTPUT_FORMAT,
        sampleRate: ELEVENLABS_SAMPLE_RATE,
    };
}
export function voiceStatus(style = DEFAULT_VOICE_STYLE, env = process.env) {
    const profile = voiceProfile(style, env);
    if (elevenLabsApiKey(env)) {
        return {
            style,
            provider: "elevenlabs",
            voiceId: profile.voiceId,
            voiceName: profile.voiceName,
            model: profile.modelId,
            label: `ElevenLabs ${profile.voiceName} (${style})`,
        };
    }
    return {
        style,
        provider: "system",
        voiceId: profile.voiceId,
        voiceName: profile.voiceName,
        model: "system",
        label: `system ${style} voice (set ELEVENLABS_API_KEY for ElevenLabs)`,
    };
}
export function buildElevenLabsRequest(text, profile, apiKey) {
    return {
        url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(profile.voiceId)}?output_format=${profile.outputFormat}`,
        headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "audio/pcm",
        },
        body: JSON.stringify({
            text,
            model_id: profile.modelId,
            voice_settings: {
                stability: 0.45,
                similarity_boost: 0.75,
                style: 0.35,
                use_speaker_boost: true,
            },
        }),
    };
}
export function pcmToWav(pcm, sampleRate = ELEVENLABS_SAMPLE_RATE, channels = 1, bitsPerSample = 16) {
    const dataSize = pcm.length;
    const header = Buffer.alloc(44);
    const byteRate = (sampleRate * channels * bitsPerSample) / 8;
    const blockAlign = (channels * bitsPerSample) / 8;
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + dataSize + (dataSize % 2), 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(dataSize, 40);
    const pad = dataSize % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
    return Buffer.concat([header, pcm, pad]);
}
export async function synthesizeElevenLabs(text, style = DEFAULT_VOICE_STYLE, options = {}) {
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean)
        throw new Error("nothing to speak");
    const env = options.env ?? process.env;
    const apiKey = elevenLabsApiKey(env);
    if (!apiKey)
        throw new Error("ELEVENLABS_API_KEY is not configured");
    const profile = voiceProfile(style, env);
    const request = buildElevenLabsRequest(clean, profile, apiKey);
    const doFetch = options.fetchImpl ?? fetch;
    let response;
    try {
        response = await doFetch(request.url, {
            method: "POST",
            headers: request.headers,
            body: request.body,
            signal: options.signal,
        });
    }
    catch (err) {
        throw new Error(`ElevenLabs request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`ElevenLabs TTS failed (HTTP ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ""})`);
    }
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length === 0)
        throw new Error("ElevenLabs returned empty audio");
    return pcmToWav(raw, profile.sampleRate);
}
export function voiceSupported() {
    return isWindows;
}
export function voiceBackend(style = DEFAULT_VOICE_STYLE, env = process.env) {
    const status = voiceStatus(style, env);
    if (status.provider === "elevenlabs")
        return `${status.label} · ${status.model}`;
    if (isWindows)
        return "Windows speech (System.Speech)";
    if (isMac)
        return "macOS say (text-to-speech only)";
    return "spd-say / espeak (text-to-speech only)";
}
function settleSpeak() {
    speakAbort = null;
    const cleanup = speakCleanup;
    speakCleanup = null;
    if (cleanup) {
        try {
            cleanup();
        }
        catch {
            /* ignore */
        }
    }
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
    const abort = speakAbort;
    speakAbort = null;
    if (abort) {
        try {
            abort.abort();
        }
        catch {
            /* ignore */
        }
    }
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
function spawnPowerShell(script) {
    return spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encode(script)], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
}
function playAudioFile(file, attach) {
    try {
        if (isWindows) {
            const script = [
                "$ErrorActionPreference = 'Stop'",
                "$path = [Console]::In.ReadLine()",
                "if ($path) {",
                "  $player = New-Object System.Media.SoundPlayer($path)",
                "  $player.PlaySync()",
                "  $player.Dispose()",
                "}",
            ].join("\r\n");
            const proc = spawnPowerShell(script);
            attach(proc);
            try {
                proc.stdin?.end(file);
            }
            catch {
                /* ignore */
            }
            return true;
        }
        if (isMac) {
            attach(spawn("afplay", [file], { stdio: "ignore" }));
            return true;
        }
        try {
            attach(spawn("paplay", [file], { stdio: "ignore" }));
        }
        catch {
            attach(spawn("aplay", ["-q", file], { stdio: "ignore" }));
        }
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Speak text out loud. Uses ElevenLabs when ELEVENLABS_API_KEY (or
 * ELEVEN_API_KEY) is configured and falls back to the platform speech engine
 * otherwise or when the request fails. The returned promise settles when the
 * speech finishes (or when playback is stopped / fails), so callers can wait
 * before listening again and avoid the recognizer hearing its own voice.
 */
export function speak(text, style = DEFAULT_VOICE_STYLE) {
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
        const preset = VOICE_STYLES[style];
        const launchSystem = () => {
            if (settled)
                return;
            if (isWindows) {
                const script = [
                    "Add-Type -AssemblyName System.Speech",
                    "$ErrorActionPreference = 'SilentlyContinue'",
                    "$text = [Console]::In.ReadToEnd()",
                    "if ($text) {",
                    "  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
                    "  $s.Rate = 0",
                    `  try { $s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::${preset.sapiGender}) } catch {}`,
                    "  $s.Speak($text)",
                    "  $s.Dispose()",
                    "}",
                ].join("\r\n");
                let proc;
                try {
                    proc = spawnPowerShell(script);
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
                    proc = spawn("say", ["-v", preset.macVoice, clean], { stdio: "ignore" });
                }
                catch {
                    try {
                        proc = spawn("say", [clean], { stdio: "ignore" });
                    }
                    catch {
                        settleSpeak();
                        return;
                    }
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
                    attach(spawn("espeak", ["-v", preset.espeakVoice, clean], { stdio: "ignore" }));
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
                    attach(spawn("espeak", ["-v", preset.espeakVoice, clean], { stdio: "ignore" }));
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
        };
        const controller = new AbortController();
        speakAbort = controller;
        if (!elevenLabsApiKey()) {
            launchSystem();
            return;
        }
        void synthesizeElevenLabs(clean, style, { signal: controller.signal })
            .then(async (wav) => {
            if (settled || controller.signal.aborted)
                return;
            const dir = await mkdtemp(join(tmpdir(), "aevora-voice-"));
            if (settled || controller.signal.aborted) {
                void rm(dir, { recursive: true, force: true }).catch(() => { });
                return;
            }
            const file = join(dir, "speech.wav");
            speakCleanup = () => {
                void rm(dir, { recursive: true, force: true }).catch(() => { });
            };
            await writeFile(file, wav);
            if (settled || controller.signal.aborted)
                return;
            if (!playAudioFile(file, attach))
                launchSystem();
        })
            .catch(() => {
            if (settled || controller.signal.aborted)
                return;
            launchSystem();
        });
    });
}
