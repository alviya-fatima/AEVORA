import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import {
  parseLocalIntent,
  parseTimerIntent,
  parseDurationMs,
  formatSpokenDuration,
  dangerousReason,
  isBlockedCommand,
  runShellCommand,
  summarizeOutput,
  knownFolder,
} from "../dist/actions.js";
import { parseBrainStep, buildBrainPrompt, resolveBrain } from "../dist/brain.js";
import { Assistant, composeLocalReply } from "../dist/assistant.js";
import {
  DEFAULT_VOICE_STYLE,
  normalizeVoiceStyle,
  elevenLabsApiKey,
  voiceProfile,
  voiceStatus,
  buildElevenLabsRequest,
  pcmToWav,
  synthesizeElevenLabs,
} from "../dist/voice.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const isWindows = process.platform === "win32";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "aevora-voice-"));
}

function fakeBrain(steps) {
  const queue = [...steps];
  const prompts = [];
  return {
    name: "fake",
    label: "Fake Brain",
    prompts,
    async decide(prompt) {
      prompts.push(prompt);
      const step = queue.shift();
      if (!step) throw new Error("fake brain ran out of steps");
      return step;
    },
  };
}

test("parseTimerIntent understands timers and reminders", () => {
  const t1 = parseTimerIntent("set a timer for 5 minutes");
  assert.ok(t1);
  assert.equal(t1.ms, 5 * 60_000);

  const t2 = parseTimerIntent("remind me in 90 seconds to check the oven");
  assert.ok(t2);
  assert.equal(t2.ms, 90_000);
  assert.equal(t2.label, "check the oven");

  const t3 = parseTimerIntent("remind me to call mom in 2 hours");
  assert.ok(t3);
  assert.equal(t3.ms, 2 * 3_600_000);
  assert.equal(t3.label, "call mom");

  assert.equal(parseTimerIntent("tell me a story"), null);
});

test("duration helpers", () => {
  assert.equal(parseDurationMs("1 hour 30 minutes"), 90 * 60_000);
  assert.equal(formatSpokenDuration(90_000), "1 minute 30 seconds");
  assert.equal(formatSpokenDuration(1000), "1 second");
});

test("local intents: time, date, math, weather-free basics", async () => {
  const cwd = tempDir();
  const time = await parseLocalIntent("what time is it", cwd);
  assert.equal(time?.kind, "local");
  assert.ok(time.intent.command);

  const date = await parseLocalIntent("what's the date today", cwd);
  assert.equal(date?.kind, "local");
  assert.match(date.intent.reply ?? "", /\{out\}/);

  const math = await parseLocalIntent("what is 12 * (3 + 4)", cwd);
  assert.equal(math?.kind, "local");
  assert.equal(math.intent.reply, "12 * (3 + 4) is 84.");
  assert.equal(math.intent.command, undefined);

  const unknown = await parseLocalIntent("tell me a joke", cwd);
  assert.equal(unknown, null);
});

test("local intents: system info and media commands", async () => {
  const cwd = tempDir();
  for (const phrase of [
    "battery",
    "what's my battery",
    "how's the battery level",
    "my ip",
    "who am i",
    "disk space",
    "what's my disk space",
    "ram",
    "how much memory do i have",
    "what's my ram",
    "take a screenshot",
    "volume up",
    "lock the computer",
  ]) {
    const res = await parseLocalIntent(phrase, cwd);
    assert.equal(res?.kind, "local", phrase);
    assert.ok(res.intent.command, phrase);
  }
  const lock = await parseLocalIntent("lock the computer", cwd);
  assert.equal(lock.intent.confirm, undefined);

  const shutdown = await parseLocalIntent("shut down", cwd);
  assert.ok(shutdown?.intent.confirm);
  assert.equal(shutdown.intent.reply, undefined);
  assert.ok(shutdown.intent.doneReply);
});

test("local intents: opening apps, sites and folders", async () => {
  const cwd = tempDir();
  const site = await parseLocalIntent("open youtube", cwd);
  assert.equal(site?.kind, "local");
  assert.match(site.intent.command ?? "", /https:\/\/www\.youtube\.com/);
  assert.equal(site.intent.detach, true);

  const folder = await parseLocalIntent("open downloads", cwd);
  assert.equal(folder?.kind, "local");
  assert.ok((folder.intent.command ?? "").includes(knownFolder("downloads")));
});

test("local intents: file create, append, read, list and confirmed delete", async () => {
  const cwd = tempDir();
  const create = await parseLocalIntent("create file hello.txt", cwd);
  assert.equal(create?.kind, "local");
  assert.match(create.intent.command ?? "", /New-Item -ItemType File/);

  const write = await parseLocalIntent("write first line to notes.txt", cwd);
  assert.equal(write?.kind, "local");
  assert.match(write.intent.command ?? "", /Set-Content/);

  writeFileSync(join(cwd, "notes.txt"), "existing content\n", "utf8");
  const read = await parseLocalIntent("read file notes.txt", cwd);
  assert.equal(read?.kind, "local");
  assert.match(read.intent.command ?? "", /Get-Content/);

  const list = await parseLocalIntent("list files", cwd);
  assert.equal(list?.kind, "local");
  assert.match(list.intent.command ?? "", /Get-ChildItem/);

  const missing = await parseLocalIntent("delete nothing-here.txt", cwd);
  assert.equal(missing?.kind, "local");
  assert.equal(missing.intent.command, undefined);
  assert.match(missing.intent.reply ?? "", /couldn't find/i);

  const del = await parseLocalIntent("delete notes.txt", cwd);
  assert.equal(del?.kind, "local");
  assert.ok(del.intent.confirm, "delete must require confirmation");
  assert.ok(del.intent.doneReply);
  assert.match(del.intent.command ?? "", /Remove-Item/);
});

test("local intents: explicit shell and raw commands", async () => {
  const cwd = tempDir();
  const shell = await parseLocalIntent("run git status", cwd);
  assert.equal(shell?.kind, "local");
  assert.equal(shell.intent.command, "git status");

  const explicit = await parseLocalIntent("shell command Write-Output hi", cwd);
  assert.equal(explicit?.kind, "local");
  assert.equal(explicit.intent.command, "Write-Output hi");

  const natural = await parseLocalIntent("run the tests", cwd);
  assert.equal(natural, null, "natural language should go to the brain, not the shell");
});

test("safe vs dangerous vs blocked commands", () => {
  assert.equal(dangerousReason("git status"), null);
  assert.equal(dangerousReason("Get-ChildItem"), null);
  assert.match(dangerousReason("Remove-Item -Recurse -Force C:\\Users\\x\\tmp") ?? "", /deletes/);
  assert.match(dangerousReason("git push --force origin main") ?? "", /git/);
  assert.match(dangerousReason("Stop-Computer") ?? "", /shuts down|restarts/);

  assert.match(isBlockedCommand("format c:") ?? "", /blocked/);
  assert.match(isBlockedCommand("Remove-Item -Recurse -Force C:\\") ?? "", /critical/);
  assert.match(isBlockedCommand("Remove-Item -Recurse -Force $HOME") ?? "", /profile/);
  assert.equal(isBlockedCommand("Remove-Item notes.txt"), null);
});

test("summarizeOutput trims, dedupes and caps lines", () => {
  assert.equal(summarizeOutput("a\n\nb\nb\nc\nd\ne"), "a; b; c; d; …");
  assert.equal(summarizeOutput("  \n "), "");
});

test("composeLocalReply fills {out} and handles failures", () => {
  const ok = (stdout, exitCode = 0) => ({
    command: "x",
    exitCode,
    signal: null,
    stdout,
    stderr: "",
    timedOut: false,
    durationMs: 1,
  });
  assert.equal(composeLocalReply({ reply: "It's {out}." }, ok("3:45 PM\n")), "It's 3:45 PM.");
  assert.equal(composeLocalReply({ reply: "", emptyReply: "Nothing." }, ok("")), "Nothing.");
  assert.equal(composeLocalReply({ reply: "Done." }, ok("whatever")), "Done.");
  assert.equal(composeLocalReply({ reply: "Done." }, { ...ok("", 1), stderr: "boom" }), "boom");
});

test("runShellCommand captures output and exit codes", { skip: !isWindows }, async () => {
  const cwd = tempDir();
  const ok = await runShellCommand("Write-Output hello", { cwd });
  assert.equal(ok.exitCode, 0);
  assert.match(ok.stdout, /hello/);

  const fail = await runShellCommand("Write-Output nope; exit 3", { cwd });
  assert.equal(fail.exitCode, 3);

  const thrown = await runShellCommand("throw 'boom'", { cwd });
  assert.equal(thrown.exitCode, 1);
  assert.match(thrown.stdout, /boom/);

  const slow = await runShellCommand("Start-Sleep -Seconds 5", { cwd, timeoutMs: 400 });
  assert.equal(slow.timedOut, true);
});

test("parseBrainStep reads JSON, aliases, fences and prose", () => {
  assert.deepEqual(parseBrainStep('{"reply":"hi","command":null,"final":true}'), {
    reply: "hi",
    command: null,
    final: true,
  });
  assert.deepEqual(parseBrainStep('Sure!\n```json\n{"say":"ok","cmd":"Get-Date","done":false}\n```'), {
    reply: "ok",
    command: "Get-Date",
    final: false,
  });
  const fenced = parseBrainStep("Here you go:\n```powershell\nGet-Date\n```");
  assert.equal(fenced?.command, "Get-Date");
  assert.equal(fenced?.final, false);
  const prose = parseBrainStep("Just a plain answer.");
  assert.equal(prose?.reply, "Just a plain answer.");
  assert.equal(prose?.command, null);
  assert.equal(prose?.final, true);
  assert.equal(parseBrainStep(""), null);
});

test("buildBrainPrompt embeds history and environment", () => {
  const prompt = buildBrainPrompt("how big is the disk", {
    cwd: "C:\\work",
    localTime: "now",
    isWindows: true,
    history: [
      { command: "Get-PSDrive", exitCode: 0, stdout: "C: 100 GB free", stderr: "", timedOut: false },
      { command: "format c:", exitCode: 1, stdout: "", stderr: "blocked: nope", timedOut: false, blocked: true },
    ],
  });
  assert.match(prompt, /how big is the disk/);
  assert.match(prompt, /C:\\work/);
  assert.match(prompt, /\$ Get-PSDrive/);
  assert.match(prompt, /C: 100 GB free/);
  assert.match(prompt, /blocked: nope/);
  assert.match(prompt, /JSON/);
});

test("resolveBrain respects AEVORA_BRAIN=off", () => {
  assert.equal(resolveBrain({ AEVORA_BRAIN: "off" }), null);
  assert.equal(resolveBrain({ AEVORA_BRAIN: "none" }), null);
});

test("resolveBrain picks API keys via env", () => {
  const brain = resolveBrain({ OPENAI_API_KEY: "sk-test", AEVORA_BRAIN: "auto", PATH: "" });
  assert.ok(brain);
  assert.equal(brain.name, "api");
  assert.match(brain.label, /gpt-4o-mini/);
});

test("Assistant runs local intents, timers and TUI commands", async () => {
  const cwd = tempDir();
  const status = [];
  const timers = [];
  const replies = [];
  const assistant = new Assistant(null, {
    onStatus: (s) => status.push(s),
    onTimer: (t) => timers.push(t),
    onTuiCommand: (text) => (text.toLowerCase() === "help" ? "help reply" : null),
    getCwd: () => cwd,
  });

  assert.equal(await assistant.handle("help"), "help reply");
  assert.equal(await assistant.handle("what is 2 + 2"), "2 + 2 is 4.");
  assert.equal(await assistant.handle("set a timer for 3 minutes"), "Timer set for 3 minutes.");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 180_000);

  const math = await assistant.handle("what's 10 times 10");
  assert.equal(math, "10 times 10 is 100.");

  const noBrain = await assistant.handle("tell me a story about dragons");
  assert.match(noBrain, /brain/i);
  assert.ok(replies.length === 0);
  assert.ok(status.length >= 0);
});

test("Assistant brain loop executes commands and feeds output back", async () => {
  const cwd = tempDir();
  const brain = fakeBrain([
    { reply: "", command: "Write-Output 42", final: false },
    { reply: "The output was 42.", command: null, final: true },
  ]);
  const commands = [];
  const outputs = [];
  const assistant = new Assistant(brain, {
    onCommand: (c) => commands.push(c),
    onOutput: (r) => outputs.push(r.stdout.trim()),
    getCwd: () => cwd,
  });
  const reply = await assistant.handle("What number did you print?");
  assert.equal(reply, "The output was 42.");
  assert.deepEqual(commands, ["Write-Output 42"]);
  assert.deepEqual(outputs, ["42"]);
  assert.equal(brain.prompts.length, 2);
  assert.match(brain.prompts[1], /Command history/);
  assert.match(brain.prompts[1], /42/);
});

test("Assistant brain blocks catastrophic commands and lets the brain adapt", () => {
  const cwd = tempDir();
  const brain = fakeBrain([
    { reply: "", command: "format c:", final: false },
    { reply: "I can't format the drive, sorry.", command: null, final: true },
  ]);
  const commands = [];
  const assistant = new Assistant(brain, {
    onCommand: (c) => commands.push(c),
    onOutput: () => {},
    getCwd: () => cwd,
  });
  return assistant.handle("format my c drive").then((reply) => {
    assert.equal(reply, "I can't format the drive, sorry.");
    assert.deepEqual(commands, [], "blocked commands must never run");
    assert.match(brain.prompts[1], /blocked/);
  });
});

test("Assistant confirmation flow for dangerous brain commands", async () => {
  const cwd = tempDir();
  const brain = fakeBrain([
    { reply: "", command: "Remove-Item -Force nothing.txt", final: false },
    { reply: "", command: "Remove-Item -Force nothing.txt", final: false },
    { reply: "Removed.", command: null, final: true },
  ]);
  const commands = [];
  const assistant = new Assistant(brain, {
    onCommand: (c) => commands.push(c),
    onOutput: () => {},
    getCwd: () => cwd,
  });

  const ask = await assistant.handle("Run this deletion: Remove-Item -Force nothing.txt");
  assert.match(ask, /confirm/i);
  assert.equal(assistant.hasPendingConfirmation, true);
  assert.deepEqual(commands, []);

  const cancelled = await assistant.handle("cancel");
  assert.equal(cancelled, "Cancelled.");
  assert.equal(assistant.hasPendingConfirmation, false);
  assert.deepEqual(commands, []);

  const ask2 = await assistant.handle("Run this deletion: Remove-Item -Force nothing.txt");
  assert.match(ask2, /confirm/i);
  const done = await assistant.handle("confirm");
  assert.equal(done, "Removed.");
  assert.deepEqual(commands, ["Remove-Item -Force nothing.txt"]);
});

test("Assistant local delete asks for confirmation before running", async () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, "temp.txt"), "x", "utf8");
  const commands = [];
  const assistant = new Assistant(null, {
    onCommand: (c) => commands.push(c),
    onOutput: () => {},
    getCwd: () => cwd,
  });
  const ask = await assistant.handle("delete temp.txt");
  assert.match(ask, /deletes temp\.txt/);
  assert.deepEqual(commands, []);
  const done = await assistant.handle("yes");
  assert.match(done, /Deleted temp\.txt/);

  const runner = await parseLocalIntent("delete temp.txt", cwd);
  if (isWindows) {
    const res = await runShellCommand(runner.intent.command, { cwd });
    assert.equal(res.exitCode, 0);
    assert.equal(existsSync(join(cwd, "temp.txt")), false);
  } else {
    rmSync(join(cwd, "temp.txt"), { force: true });
  }
  assert.deepEqual(commands.length, 1);
});

test("Assistant strips the wake word before routing", async () => {
  const cwd = tempDir();
  const assistant = new Assistant(null, { getCwd: () => cwd });
  assert.equal(await assistant.handle("Aevora, what is 3 * 3"), "3 * 3 is 9.");
});

test("normalizeVoiceStyle accepts male/female aliases", () => {
  assert.equal(normalizeVoiceStyle("female"), "female");
  assert.equal(normalizeVoiceStyle(" F "), "female");
  assert.equal(normalizeVoiceStyle("Woman"), "female");
  assert.equal(normalizeVoiceStyle("male"), "male");
  assert.equal(normalizeVoiceStyle("M"), "male");
  assert.equal(normalizeVoiceStyle("man"), "male");
  assert.equal(normalizeVoiceStyle("robot"), null);
  assert.equal(normalizeVoiceStyle(undefined), null);
  assert.equal(normalizeVoiceStyle(42), null);
  assert.equal(DEFAULT_VOICE_STYLE, "female");
});

test("voice profiles map styles to ElevenLabs voices and env overrides", () => {
  const female = voiceProfile("female", {});
  assert.equal(female.voiceId, "EXAVITQu4vr4xnSDxMaL");
  assert.equal(female.voiceName, "Sarah");
  assert.equal(female.modelId, "eleven_flash_v2_5");
  assert.equal(female.outputFormat, "pcm_24000");
  assert.equal(female.sampleRate, 24000);

  const male = voiceProfile("male", {});
  assert.equal(male.voiceId, "JBFqnCBsd6RMkjVDRZzb");
  assert.equal(male.voiceName, "George");

  const custom = voiceProfile("male", { ELEVENLABS_VOICE_ID: "voice_custom", ELEVENLABS_MODEL: "eleven_multilingual_v2" });
  assert.equal(custom.voiceId, "voice_custom");
  assert.equal(custom.voiceName, "Custom");
  assert.equal(custom.modelId, "eleven_multilingual_v2");

  assert.equal(elevenLabsApiKey({}), "");
  assert.equal(elevenLabsApiKey({ ELEVEN_API_KEY: "legacy" }), "legacy");
  assert.equal(elevenLabsApiKey({ ELEVENLABS_API_KEY: "primary", ELEVEN_API_KEY: "legacy" }), "primary");

  const fallback = voiceStatus("female", {});
  assert.equal(fallback.provider, "system");
  assert.match(fallback.label, /system female voice/);

  const remote = voiceStatus("male", { ELEVENLABS_API_KEY: "k" });
  assert.equal(remote.provider, "elevenlabs");
  assert.match(remote.label, /ElevenLabs George \(male\)/);
});

test("buildElevenLabsRequest targets the style voice with PCM output", () => {
  const profile = voiceProfile("female", {});
  const req = buildElevenLabsRequest("Hello there", profile, "secret-key");
  assert.equal(
    req.url,
    "https://api.elevenlabs.io/v1/text-to-speech/EXAVITQu4vr4xnSDxMaL?output_format=pcm_24000",
  );
  assert.equal(req.headers["xi-api-key"], "secret-key");
  assert.equal(req.headers["Content-Type"], "application/json");
  const body = JSON.parse(req.body);
  assert.equal(body.text, "Hello there");
  assert.equal(body.model_id, "eleven_flash_v2_5");
  assert.ok(body.voice_settings && typeof body.voice_settings.stability === "number");
});

test("pcmToWav wraps 16-bit mono PCM in a valid RIFF header", () => {
  const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]);
  const wav = pcmToWav(pcm, 24000);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.toString("ascii", 12, 16), "fmt ");
  assert.equal(wav.readUInt16LE(20), 1, "PCM format");
  assert.equal(wav.readUInt16LE(22), 1, "mono");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.readUInt32LE(4), 36 + pcm.length + 1, "odd data gets a pad byte");
  assert.ok(wav.subarray(44, 44 + pcm.length).equals(pcm));
  assert.equal(wav.length, 44 + pcm.length + 1);
});

test("synthesizeElevenLabs posts text and returns a WAV buffer", async () => {
  const pcm = Buffer.from([0, 0, 1, 0, 2, 0, 3, 0]);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength);
      },
      async text() {
        return "";
      },
    };
  };
  const wav = await synthesizeElevenLabs("Hi AEVORA", "male", {
    env: { ELEVENLABS_API_KEY: "test-key" },
    fetchImpl,
  });
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /JBFqnCBsd6RMkjVDRZzb\?output_format=pcm_24000$/);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["xi-api-key"], "test-key");
  assert.equal(JSON.parse(calls[0].init.body).text, "Hi AEVORA");
});

test("synthesizeElevenLabs surfaces missing key and HTTP failures", async () => {
  await assert.rejects(
    () => synthesizeElevenLabs("hello", "female", { env: {}, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" }) }),
    /ELEVENLABS_API_KEY/,
  );
  await assert.rejects(
    () =>
      synthesizeElevenLabs("hello", "female", {
        env: { ELEVENLABS_API_KEY: "bad" },
        fetchImpl: async () => ({ ok: false, status: 401, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "invalid api key" }),
      }),
    /HTTP 401/,
  );
  await assert.rejects(
    () =>
      synthesizeElevenLabs("hello", "female", {
        env: { ELEVENLABS_API_KEY: "k" },
        fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" }),
      }),
    /empty audio/,
  );
  await assert.rejects(
    () =>
      synthesizeElevenLabs("hello", "female", {
        env: { ELEVENLABS_API_KEY: "k" },
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    /offline/,
  );
});
