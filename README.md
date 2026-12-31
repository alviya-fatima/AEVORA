# AEVORA

**Personal AI, on your own hardware - adopted from [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) and customized for the AEVORA harness.**

AEVORA now ships the complete OpenJarvis local-first personal AI stack:
Python backend, 8 built-in agents (morning digest, deep research, code assistant,
orchestrator, ReAct, monitor, operative, simple chat), tools and MCP, model
manager, memory, skills, scheduler, channels (Slack/Telegram/WhatsApp/Discord...),
speech (STT + TTS incl. ElevenLabs), Rust extension, React web GUI and Tauri
desktop shell, docs and tests - rebranded and tuned as AEVORA.

Official AEVORA website (unchanged): https://alviya-fatima.github.io/AEVORA/
Create an account: https://alviya-fatima.github.io/AEVORA/signup.html
Account platform: https://use-aevora.com

## Quick start

Requires Python 3.11-3.13; [uv](https://docs.astral.sh/uv/) installs it for you.
Node 22+ is only needed for the browser/desktop GUI.

```sh
git clone https://github.com/alviya-fatima/AEVORA.git
cd AEVORA
uv sync --extra server    # add --extra dev for tests; --group desktop-native builds Rust core
uv run aevora --help      # or the upstream alias: uv run jarvis --help
uv run aevora init        # detect hardware + write ~/.aevora/config.toml
uv run aevora doctor      # check the install
uv run aevora             # open the terminal workspace (or: uv run aevora chat)
uv run aevora gui         # browser GUI (starts API server + frontend)
```

Presets (`uv run aevora init --preset morning-digest-minimal --force`,
`deep-research`, `code-assistant`, `scheduled-monitor`, `chat-simple`), skills,
memory, benchmarks and evals work exactly as in the upstream docs under
[`docs/`](docs/). The full upstream README is kept at
[`docs/upstream-README.md`](docs/upstream-README.md).

## What AEVORA changed

- **Command name:** `aevora` is the primary CLI (`jarvis` still works as an
  alias); `aevora-eval` / `openjarvis-eval` for evals.
- **Identity:** AEVORA startup banner, help text, and default assistant system
  prompt ("identify yourself as AEVORA").
- **AEVORA Mini (built-in tiny model):** `aevora-mini` is a real
  character-level transformer trained from scratch on AEVORA docs, source, and
  project Q&A pairs, with NumPy-only CPU inference and weights bundled in the
  package (`uv run aevora chat -e aevora-mini -m aevora-mini`). It is a small
  opt-in project model, not a general assistant; see
  [`docs/user-guide/aevora-mini.md`](docs/user-guide/aevora-mini.md).
- **AEVORA Council (parent-planned tiny specialists):** `aevora-council`
  combines the general model with 19 topic specialists for 20 local baby nodes
  (CLI, engines, memory, voice, agents, server, GUI, config, safety, codebase,
  channels, docs, deploy, testing, security, frontend, research, workflows,
  troubleshooting) in one engine
  (`uv run aevora chat -e aevora-council -m aevora-council`). A configured
  parent LLM plans one to three child calls per request n8n-style and
  synthesizes multi-child answers; when the parent is unavailable, routing
  falls back to exact trained-question match then weighted keyword score, with
  `aevora-council/<name>` to force a specialist. Optional Supermemory recall
  can inform routing and completed exchanges are ingested back; memory does
  not train the weights. See
  [`docs/user-guide/aevora-council.md`](docs/user-guide/aevora-council.md).
- **State directory:** defaults to `~/.aevora` (same folder the old AEVORA
  harness used). Override with `AEVORA_HOME` / `AEVORA_CONFIG`; legacy
  `OPENJARVIS_HOME` / `OPENJARVIS_CONFIG` remain supported.
- **Privacy:** the upstream OpenJarvis PostHog project key and host were removed
  and analytics stay off by default - no usage events go to Stanford's PostHog.
- **No upstream update nags:** the PyPI check no longer polls upstream
  `OpenJarvis`; opt out locally with `AEVORA_NO_UPDATE_CHECK=1`.
- **AEVORA voice styles:** ElevenLabs TTS defaults to the AEVORA female voice
  (Sarah) with `eleven_flash_v2_5` and the legacy harness delivery settings, and
  supports `AEVORA_VOICE_STYLE=female|male` (male = George), with
  `ELEVENLABS_API_KEY` (and optional `ELEVENLABS_VOICE_ID`). Set
  `WISPR_FLOW_API_KEY` to use Wispr Flow's context-aware speech-to-text instead
  of local Whisper (auto discovery prefers it when the key is present). The
  same two voice styles exist in the legacy harness `/voice` command.
- **GUI branding:** the web/desktop UI now says AEVORA (title, setup screen,
  chat placeholder, Tauri window/product name, package name `aevora-chat`).
  Internal identifiers (localStorage keys, API headers, deep-link scheme,
  Tauri identifier, desktop updater URL) stay upstream-compatible.
- **GitHub Pages:** `site/` and `.github/workflows/pages.yml` are AEVORA's
  existing website deploy; the upstream mkdocs Pages workflow was dropped so it
  cannot overwrite the AEVORA site.
- **Terminal workspace:** on an interactive terminal, bare `aevora` opens a
  full-screen prompt_toolkit workspace (header, scrollable conversation, status
  bar, `/help` slash commands, `!command` shell, tool confirmations). Session
  setup runs in a background thread; the classic streaming REPL stays available
  as `aevora chat` (also used for non-TTY input and `aevora --pick-model`).
- **Faster CLI startup:** Click commands are imported lazily, so `--version`
  and `--help` no longer import the full agent/tool stack (roughly 0.6s instead
  of 7-11s on Windows).
- **Optional Blood sample:** `infra/blood/` contains a small sample and runner
  for the experimental Blood language; AEVORA does not depend on or bundle it.
- **Chat attachments (any file type):** the Paperclip button in the chat input
  (or drag & drop onto the input) attaches up to 8 files per message, 25 MB
  each. Files are uploaded to `POST /v1/chat/attachments`, which extracts text
  from plain text, code, PDF, DOCX/XLSX/PPTX/ODT/EPUB and ZIP listings, sends
  images (base64) to vision-capable models, and notes binary files that have no
  readable text. Extracted text is folded into the message sent to every engine
  (including the agent loop and Deep Research); image payloads are kept in
  memory for follow-up turns instead of being persisted to localStorage.
- **Hands-free voice mode:** with Settings → Speech → Hands-free voice enabled
  (default true on browsers that support the Web Speech API), the microphone
  listener arms automatically; no `/voice` command or click is needed. Say
  **"AEVORA"** or **"Hey AEVORA"** (common recognizer spellings such as
  "Avora" or "Evora" also work) to turn voice mode on, or say **"AEVORA, what
  is the weather?"** to wake and run a command in one breath. Idle speech is
  ignored unless it includes the name. From then on speak normally; each reply
  is read aloud automatically via backend TTS or the browser's
  `speechSynthesis` fallback, and the microphone keeps listening for the next
  command. Say **"stop"** (or "stop listening", "AEVORA stop", "voice off",
  "stand by") to stop playback/generation and leave voice mode; the **Voice**
  pill next to Deep Research can still toggle it manually. Legacy "voice" wake
  phrases remain aliases. While AEVORA is streaming or speaking, only the
  standalone stop phrases are accepted so its own voice is not fed back as a
  command. The wake/stop parser lives in
  `frontend/src/lib/voice-wake.ts`; streaming and speaking share the hook
  `frontend/src/hooks/useVoiceMode.ts`. Chrome/Edge give the best speech
  recognition support; the first run asks for microphone permission.

## Legacy harness (archived)

The original zero-dependency TypeScript AEVORA CLI/TUI now lives in
[`legacy/aevora-ts/`](legacy/aevora-ts/) (MIT). The root `install.ps1` /
`install.sh` installers and the website still target this legacy TUI:

```powershell
irm https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.sh | bash
```

To run the legacy harness from a clone: `cd legacy/aevora-ts && npm install && npm test`.

## License & attribution

- Adopted code: (c) OpenJarvis Contributors, Apache License 2.0 - see
  [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). Modifications for AEVORA are
  described in `NOTICE`.
- Legacy TypeScript harness (`legacy/aevora-ts/`): MIT - see
  [`legacy/aevora-ts/LICENSE`](legacy/aevora-ts/LICENSE).
- The OpenJarvis website repo was **not** copied (it has no license); AEVORA's
  own website stays in `site/` / the `master` branch.

## Notes

- Desktop updater/release downloads and some docs links still point at upstream
  OpenJarvis releases/docs; they are reference-only until AEVORA publishes its
  own desktop builds.
- `CHANGELOG.md`, `docs/` (excluding `upstream-README.md`), `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md` and `mkdocs.yml` are upstream OpenJarvis docs kept for
  reference and attribution.
