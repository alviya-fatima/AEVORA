"""Train the AEVORA Council: small topic-specialist AEVORA Mini models.

Each specialist is a separate character-level transformer trained from scratch
on a small slice of AEVORA documentation, source code, and project Q&A pairs.
The council router picks a specialist per question; the general specialist is
the existing ``aevora-mini`` model and is not retrained here.

PyTorch is only needed for training:

    uv run --with torch python scripts/train_aevora_council.py
    uv run --with torch python scripts/train_aevora_council.py --specialist cli
"""

from __future__ import annotations

import argparse
import os
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.train_aevora_mini import (  # noqa: E402
    ASSISTANT_MARK,
    END_MARK,
    USER_MARK,
    MiniGPT,
    QADataset,
    StreamDataset,
    estimate_loss,
    export_weights,
    lr_at,
)

DEFAULT_OUTPUT_DIR = ROOT / "src" / "openjarvis" / "engine" / "aevora_council"
DEFAULT_STEPS = 500
DEFAULT_MAX_DOC_CHARS = 24_000

SPECIALISTS: list[dict] = [
    {
        "name": "cli",
        "title": "CLI and terminal workspace",
        "description": "Install, initialize, chat, doctor, and terminal workspace.",
        "doc_paths": [
            "README.md",
            "docs/user-guide/cli.md",
            "src/openjarvis/cli/chat_cmd.py",
            "src/openjarvis/cli/workspace.py",
        ],
        "keywords": [
            ["start", 2],
            ["install", 2],
            ["installation", 2],
            ["init", 3],
            ["initialize", 3],
            ["doctor", 3],
            ["chat", 2],
            ["repl", 3],
            ["workspace", 3],
            ["terminal", 3],
            ["cli", 3],
            ["command", 2],
            ["commands", 2],
            ["check", 1],
            ["setup", 2],
        ],
        "qa": [
            ("How do I start AEVORA?", "Run uv run aevora to open the workspace."),
            (
                "How do I chat in AEVORA?",
                "Run uv run aevora chat for the streaming REPL.",
            ),
            (
                "How do I install AEVORA?",
                "Run uv sync --extra server in the repository.",
            ),
            (
                "How do I initialize config?",
                "Run uv run aevora init to write ~/.aevora/config.toml.",
            ),
            (
                "How do I check AEVORA?",
                "Run uv run aevora doctor to check the install.",
            ),
            (
                "How do I pick a model?",
                "Run aevora --pick-model or aevora chat --pick-model.",
            ),
            (
                "What is the terminal workspace?",
                "A full-screen terminal UI with chat and tools.",
            ),
            ("Where is CLI code?", "src/openjarvis/cli"),
            (
                "What is the aevora command?",
                "The primary CLI entry point for AEVORA.",
            ),
            (
                "How do I run AEVORA chat?",
                "Use uv run aevora chat, or aevora chat with options.",
            ),
            (
                "How do I check my installation?",
                "Run uv run aevora doctor to check the AEVORA install.",
            ),
        ],
    },
    {
        "name": "engines",
        "title": "Inference engines and models",
        "description": "Grok, Ollama, local engines, AEVORA Mini, and model choice.",
        "doc_paths": [
            "README.md",
            "docs/architecture/engine.md",
            "docs/getting-started/configuration.md",
            "src/openjarvis/engine/grok_cli.py",
            "docs/user-guide/aevora-mini.md",
        ],
        "keywords": [
            ["engine", 3],
            ["engines", 3],
            ["grok", 4],
            ["grok-4.7", 4],
            ["ollama", 4],
            ["llama.cpp", 4],
            ["vllm", 4],
            ["sglang", 4],
            ["mlx", 4],
            ["lm studio", 4],
            ["openai", 2],
            ["model", 2],
            ["models", 2],
            ["local model", 3],
            ["mini engine", 4],
        ],
        "qa": [
            (
                "What is the default engine?",
                "The grok engine with model grok-4.7 when installed.",
            ),
            (
                "Which engines does AEVORA support?",
                "Grok, Ollama, llama.cpp, vLLM, SGLang, MLX, and more.",
            ),
            (
                "How do I use Ollama?",
                "Run an Ollama server and select the ollama engine.",
            ),
            (
                "How do I select Grok?",
                "Install the Grok CLI or set the grok engine in config.",
            ),
            (
                "What is grok-4.7?",
                "The default Grok model used when the Grok CLI is found.",
            ),
            (
                "What is AEVORA Mini's engine?",
                "Its engine and model ids are both aevora-mini.",
            ),
            (
                "How do I pick a model?",
                "Use --pick-model or set engine and model in config.",
            ),
            ("Where is the Grok engine?", "src/openjarvis/engine/grok_cli.py"),
            (
                "Does AEVORA need the cloud?",
                "No. It is local-first and can use local engines.",
            ),
            (
                "What is the cloud engine?",
                "It routes requests through configured model providers.",
            ),
            (
                "Which engine does AEVORA prefer by default?",
                "The grok engine, model grok-4.7, when installed.",
            ),
            (
                "How do I choose the AEVORA Mini engine?",
                "Select engine aevora-mini with model aevora-mini.",
            ),
            (
                "Can AEVORA run local models?",
                "Yes: Ollama, llama.cpp, vLLM, MLX, and built-in AEVORA Mini.",
            ),
            (
                "How do I configure Grok?",
                "Set GROK_CLI_PATH or let AEVORA find the grok binary.",
            ),
            (
                "Can AEVORA use OpenAI?",
                "Yes, through the cloud engine and OpenAI-compatible settings.",
            ),
            (
                "What models does AEVORA support?",
                "Ollama, llama.cpp, vLLM, MLX, Grok, and AEVORA Mini.",
            ),
        ],
    },
    {
        "name": "memory",
        "title": "Memory and Supermemory",
        "description": "Long-term memory, Supermemory API, recall, facts, and profile.",
        "doc_paths": [
            "README.md",
            "docs/architecture/memory.md",
            "src/openjarvis/memory/supermemory.py",
            "src/openjarvis/memory/service.py",
        ],
        "keywords": [
            ["memory", 4],
            ["memories", 4],
            ["supermemory", 5],
            ["remember", 3],
            ["recall", 4],
            ["profile", 2],
            ["forget", 3],
            ["facts", 3],
            ["long-term", 4],
        ],
        "qa": [
            (
                "What is Supermemory?",
                "Supermemory gives AEVORA long-term memory and recall.",
            ),
            (
                "How do I enable Supermemory?",
                "Set SUPERMEMORY_API_KEY to enable it.",
            ),
            (
                "What is SUPERMEMORY_API_KEY?",
                "The API key for the Supermemory memory backend.",
            ),
            (
                "How do I recall memories?",
                "AEVORA uses Supermemory recall to find relevant facts.",
            ),
            (
                "Does Supermemory train the model?",
                "No. It stores memories; it does not train weights.",
            ),
            (
                "How do I clear memories?",
                "Use the memory CLI commands to clear stored facts.",
            ),
            (
                "What is the memory namespace?",
                "It is the Supermemory scope, defaulting to aevora.",
            ),
            (
                "Can AEVORA remember me?",
                "Yes. Supermemory stores and recalls long-term facts.",
            ),
            (
                "What is the profile?",
                "Supermemory's user profile of static and dynamic facts.",
            ),
            ("Where is Supermemory code?", "src/openjarvis/memory/supermemory.py"),
            (
                "What is the memory backend?",
                "Supermemory is the remote and local memory backend.",
            ),
            (
                "What is Supermemory used for?",
                "Supermemory gives AEVORA long-term memory and recall.",
            ),
        ],
    },
    {
        "name": "voice",
        "title": "Voice, speech, and TTS",
        "description": "Wispr Flow STT, ElevenLabs TTS, and hands-free voice.",
        "doc_paths": [
            "README.md",
            "src/openjarvis/speech/wispr_flow.py",
            "src/openjarvis/speech/elevenlabs_tts.py",
            "frontend/src/lib/voice-wake.ts",
            "frontend/src/hooks/useVoiceMode.ts",
        ],
        "keywords": [
            ["voice", 4],
            ["wispr", 5],
            ["wispr flow", 5],
            ["elevenlabs", 5],
            ["speech", 3],
            ["speak", 2],
            ["microphone", 3],
            ["tts", 4],
            ["stt", 4],
            ["hands-free", 4],
            ["read aloud", 3],
            ["audio", 2],
        ],
        "qa": [
            (
                "What is Wispr Flow?",
                "Wispr Flow is cloud speech-to-text for voice input.",
            ),
            (
                "What is ElevenLabs used for?",
                "ElevenLabs provides cloud text-to-speech for AEVORA.",
            ),
            (
                "How do I enable speech-to-text?",
                "Set WISPR_FLOW_API_KEY to use Wispr Flow.",
            ),
            (
                "How do I enable ElevenLabs TTS?",
                "Set ELEVENLABS_API_KEY in your environment.",
            ),
            (
                "How does hands-free voice work?",
                "Say voice to start; say stop to stop playback.",
            ),
            (
                "How do I stop voice playback?",
                "Say stop, voice off, or stand by.",
            ),
            (
                "What voices does AEVORA have?",
                "Use AEVORA_VOICE_STYLE=female or male.",
            ),
            (
                "Does AEVORA use local TTS?",
                "Yes, it can use local TTS or ElevenLabs.",
            ),
            (
                "What is the voice pill?",
                "The Voice button turns hands-free voice mode on or off.",
            ),
            ("Where is voice code?", "src/openjarvis/speech"),
            (
                "What is the wake word?",
                "Say voice to turn hands-free voice mode on.",
            ),
            (
                "Which voice backends does AEVORA use?",
                "Wispr Flow for voice input and ElevenLabs for speech.",
            ),
        ],
    },
    {
        "name": "agents",
        "title": "Agents, tools, skills, and MCP",
        "description": "Built-in agents, tools, presets, skills, and MCP.",
        "doc_paths": [
            "README.md",
            "docs/architecture/agents.md",
            "docs/architecture/skills.md",
        ],
        "keywords": [
            ["agent", 4],
            ["agents", 4],
            ["orchestrator", 4],
            ["react", 3],
            ["research", 2],
            ["morning digest", 4],
            ["monitor", 3],
            ["operative", 3],
            ["workflow", 2],
            ["tool", 3],
            ["tools", 3],
            ["preset", 3],
            ["skill", 3],
            ["skills", 3],
            ["mcp", 4],
            ["task", 1],
            ["tasks", 1],
        ],
        "qa": [
            (
                "What agents ship with AEVORA?",
                "Orchestrator, ReAct, morning digest, and code assistant.",
            ),
            (
                "What is the orchestrator agent?",
                "It plans work and coordinates tools and sub-agents.",
            ),
            (
                "What is the ReAct agent?",
                "It reasons and acts in a loop using available tools.",
            ),
            (
                "What is deep research?",
                "An agent that researches a topic using multiple sources.",
            ),
            (
                "What is morning digest?",
                "An agent that builds a morning briefing for you.",
            ),
            (
                "What is a tool?",
                "A function an agent can call to act or fetch data.",
            ),
            (
                "What is a preset?",
                "A starter configuration for an AEVORA workflow.",
            ),
            (
                "What is MCP?",
                "MCP connects AEVORA to external tool servers.",
            ),
            (
                "What are skills?",
                "Skills are reusable instructions and workflows for agents.",
            ),
            ("Where are agent files?", "src/openjarvis/agents"),
            (
                "What is the simple chat agent?",
                "A lightweight agent for plain conversation.",
            ),
        ],
    },
    {
        "name": "server",
        "title": "API server and attachments",
        "description": "FastAPI server, OpenAI-compatible API, streaming, uploads.",
        "doc_paths": [
            "README.md",
            "docs/deployment/api-server.md",
            "src/openjarvis/server/app.py",
            "src/openjarvis/server/routes.py",
        ],
        "keywords": [
            ["server", 4],
            ["api", 3],
            ["endpoint", 4],
            ["endpoints", 4],
            ["rest", 2],
            ["fastapi", 4],
            ["http", 3],
            ["/v1", 4],
            ["completions", 4],
            ["chat endpoint", 5],
            ["attachment", 4],
            ["attachments", 4],
            ["upload", 3],
            ["uploads", 3],
            ["openai-compatible", 4],
        ],
        "qa": [
            (
                "What is the AEVORA server?",
                "A FastAPI server with OpenAI-compatible endpoints.",
            ),
            (
                "Which chat endpoint exists?",
                "POST /v1/chat/completions serves chat completions.",
            ),
            (
                "How do I list models?",
                "Send GET /v1/models to the AEVORA server.",
            ),
            (
                "Does AEVORA support streaming?",
                "Yes, chat completions support server-sent events.",
            ),
            (
                "How do I upload attachments?",
                "POST files to /v1/chat/attachments.",
            ),
            (
                "What is the OpenAI-compatible API?",
                "It uses the standard chat completions request shape.",
            ),
            (
                "How do I start the server?",
                "Run uv run aevora serve to start the API server.",
            ),
            (
                "What is the model ID?",
                "Use aevora-mini or aevora-council in the model field.",
            ),
            (
                "How do I secure the server?",
                "Set an API key in server settings before exposing it.",
            ),
            ("Where is server code?", "src/openjarvis/server"),
            (
                "What is the models endpoint?",
                "GET /v1/models lists available models.",
            ),
            (
                "What is the OpenAI-compatible server?",
                "It serves /v1/chat/completions and /v1/models over HTTP.",
            ),
        ],
    },
    {
        "name": "gui",
        "title": "Browser and desktop GUI",
        "description": "React/Vite UI, Tauri shell, settings, chat input, voice pill.",
        "doc_paths": [
            "README.md",
            "frontend/src/lib/voice-wake.ts",
            "frontend/src/hooks/useVoiceMode.ts",
            "frontend/package.json",
        ],
        "keywords": [
            ["gui", 5],
            ["frontend", 4],
            ["desktop", 4],
            ["tauri", 4],
            ["browser", 3],
            ["react", 4],
            ["vite", 4],
            ["settings", 2],
            ["voice pill", 4],
            ["web ui", 4],
            ["interface", 2],
        ],
        "qa": [
            (
                "What is the GUI built with?",
                "React, TypeScript, and Vite, with an optional Tauri shell.",
            ),
            (
                "How do I open the GUI?",
                "Run uv run aevora gui to start the browser GUI.",
            ),
            (
                "Is there a desktop app?",
                "Yes, the Tauri desktop shell wraps the same web GUI.",
            ),
            (
                "Where are settings?",
                "Open Settings in the GUI to configure engines and voice.",
            ),
            (
                "How many attachments can I add?",
                "Up to eight files per message, 25 MB each.",
            ),
            (
                "How do I drag files into chat?",
                "Drag files onto the chat input to attach them.",
            ),
            (
                "What is the Voice pill?",
                "A button next to Deep Research that toggles voice mode.",
            ),
            (
                "What is the browser GUI?",
                "The React web interface served by AEVORA.",
            ),
            ("Where is GUI code?", "frontend/src"),
            (
                "Is the GUI optional?",
                "Yes, the GUI is optional and a separate frontend.",
            ),
        ],
    },
    {
        "name": "config",
        "title": "Configuration and environment",
        "description": "config.toml, state directory, environment variables, and keys.",
        "doc_paths": [
            "README.md",
            "docs/getting-started/configuration.md",
            "src/openjarvis/core/config.py",
        ],
        "keywords": [
            ["config", 4],
            ["configuration", 4],
            ["configure", 3],
            ["toml", 4],
            ["env", 2],
            ["environment", 3],
            ["environment variable", 4],
            ["directory", 2],
            ["state directory", 4],
            ["default path", 3],
            ["aevora_home", 4],
            ["aevora_config", 4],
            ["set key", 3],
            ["where is config", 4],
        ],
        "qa": [
            (
                "Where is the config file?",
                "AEVORA uses ~/.aevora/config.toml by default.",
            ),
            (
                "What is AEVORA_HOME?",
                "An environment variable that overrides the state directory.",
            ),
            (
                "What is AEVORA_CONFIG?",
                "An environment variable that overrides the config file path.",
            ),
            (
                "What is the default state directory?",
                "~/.aevora is the default state directory.",
            ),
            (
                "How do I set the engine?",
                "Set engine.default in ~/.aevora/config.toml.",
            ),
            (
                "How do I set the default model?",
                "Set intelligence.default_model in config.toml.",
            ),
            (
                "How do I disable auto config?",
                "Set AEVORA_DISABLE_AUTO_CONFIG=1.",
            ),
            (
                "What is GROK_CLI_PATH?",
                "It overrides the path to the Grok CLI binary.",
            ),
            (
                "How do I override weights?",
                "Set AEVORA_MINI_WEIGHTS to another NPZ file.",
            ),
            ("Where is config code?", "src/openjarvis/core/config.py"),
            (
                "How do I use config.toml?",
                "Put settings in ~/.aevora/config.toml.",
            ),
        ],
    },
    {
        "name": "safety",
        "title": "Privacy, safety, and limits",
        "description": "Secrets, analytics, license, privacy, and model limits.",
        "doc_paths": [
            "README.md",
            "docs/architecture/security.md",
            "LICENSE",
        ],
        "keywords": [
            ["secret", 5],
            ["secrets", 5],
            ["api key", 4],
            ["api keys", 4],
            ["security", 3],
            ["safe", 2],
            ["privacy", 4],
            ["private", 3],
            ["license", 4],
            ["analytics", 4],
            ["telemetry", 4],
            ["tracking", 4],
            ["password", 4],
            ["token", 3],
            ["weather", 5],
            ["news", 5],
            ["browse", 4],
            ["internet", 4],
            ["capital of france", 5],
            ["write code", 5],
            ["large language model", 4],
            ["live data", 5],
            ["bubble sort", 8],
            ["joke", 6],
        ],
        "qa": [
            (
                "Does AEVORA send analytics?",
                "No. Analytics are off by default in AEVORA.",
            ),
            (
                "Is AEVORA private?",
                "AEVORA is local-first, though cloud engines send data to providers.",
            ),
            (
                "Where should API keys go?",
                "Use environment variables or local config, never source code.",
            ),
            (
                "Should I commit secrets?",
                "No. Never commit API keys or tokens to the repository.",
            ),
            (
                "What license does AEVORA use?",
                "AEVORA is licensed under Apache License 2.0.",
            ),
            (
                "Is AEVORA open source?",
                "Yes, it is Apache-2.0 open source.",
            ),
            (
                "Does AEVORA track me?",
                "No analytics or tracking are sent to upstream by default.",
            ),
            (
                "How do I report a vulnerability?",
                "Use the repository security policy privately.",
            ),
            ("Where is security code?", "src/openjarvis/security"),
            (
                "What is the weather?",
                "I have no live data or tools in this local model.",
            ),
            (
                "What is today's news?",
                "I have no live data or internet access.",
            ),
            (
                "Can you browse the web?",
                "No. This tiny local council has no web access.",
            ),
            (
                "Can you write code?",
                "Not reliably. Use a full coding engine for real code.",
            ),
            (
                "What is the capital of France?",
                "I only know the AEVORA corpus, not general knowledge.",
            ),
            (
                "Are you a large language model?",
                "No. I am a tiny routed council of small models.",
            ),
            (
                "What is AEVORA's license?",
                "AEVORA uses the Apache License 2.0.",
            ),
            (
                "Write a Python bubble sort.",
                "I am too small for reliable code. Use a larger coding engine.",
            ),
            (
                "Tell me a joke.",
                "I am a tiny AEVORA model, not a comedian.",
            ),
        ],
    },
    {
        "name": "codebase",
        "title": "Repository, training, and tests",
        "description": "Python source layout, tests, linting, and training.",
        "doc_paths": [
            "README.md",
            "docs/architecture/overview.md",
            "scripts/train_aevora_mini.py",
            "scripts/train_aevora_council.py",
            "src/openjarvis/engine/aevora_mini.py",
            "tests/engine/test_aevora_mini.py",
        ],
        "keywords": [
            ["code", 3],
            ["source", 3],
            ["file", 2],
            ["files", 2],
            ["repository", 3],
            ["tests", 3],
            ["pytest", 4],
            ["python", 3],
            ["train", 3],
            ["training", 3],
            ["weights", 3],
            ["architecture", 3],
            ["git", 3],
            ["ruff", 4],
            ["lint", 4],
            ["language", 3],
            ["written", 3],
        ],
        "qa": [
            (
                "What language is AEVORA written in?",
                "Python backend, React and TypeScript frontend.",
            ),
            ("Where is the Grok engine?", "src/openjarvis/engine/grok_cli.py"),
            (
                "Where is Supermemory code?",
                "src/openjarvis/memory/supermemory.py",
            ),
            ("Where are the tests?", "Tests live in the tests directory."),
            (
                "How do I run tests?",
                "Run uv run pytest from the repository root.",
            ),
            (
                "How do I lint the code?",
                "Run uv run ruff check . from the repository root.",
            ),
            (
                "Where is AEVORA Mini?",
                "src/openjarvis/engine/aevora_mini.py and its training script.",
            ),
            (
                "How is AEVORA Mini trained?",
                "scripts/train_aevora_mini.py trains it with PyTorch.",
            ),
            (
                "What is in the weights file?",
                "A compressed NumPy archive with arrays and metadata.",
            ),
            (
                "What is the architecture?",
                "A local-first Python harness with engines, agents, and memory.",
            ),
            (
                "Where is AEVORA Mini code?",
                "src/openjarvis/engine/aevora_mini.py",
            ),
        ],
    },
    {
        "name": "channels",
        "title": "Messaging channels",
        "description": "Slack, Discord, Telegram, WhatsApp, and channel routing.",
        "doc_paths": [
            "README.md",
            "docs/architecture/channels.md",
            "src/openjarvis/channels/discord_channel.py",
            "src/openjarvis/channels/telegram.py",
            "src/openjarvis/channels/slack.py",
        ],
        "keywords": [
            ["channel", 4],
            ["channels", 4],
            ["slack", 4],
            ["discord", 4],
            ["telegram", 4],
            ["whatsapp", 4],
            ["messaging", 3],
            ["bot", 2],
        ],
        "qa": [
            (
                "What channels does AEVORA support?",
                "Slack, Discord, Telegram, and WhatsApp channels.",
            ),
            (
                "What is a channel?",
                "A connector that lets AEVORA talk on messaging platforms.",
            ),
            (
                "Can AEVORA use Slack?",
                "Yes, AEVORA has a Slack channel integration.",
            ),
            (
                "Can AEVORA use Discord?",
                "Yes, AEVORA includes a Discord channel.",
            ),
            (
                "Can AEVORA use Telegram?",
                "Yes, AEVORA has a Telegram channel.",
            ),
            (
                "What is the WhatsApp bridge?",
                "A Baileys bridge for the WhatsApp channel.",
            ),
            (
                "How do channels talk to agents?",
                "Channels route incoming messages to an AEVORA agent.",
            ),
            (
                "Are channels enabled by default?",
                "Channels are opt-in and need their own configuration.",
            ),
            ("Where are channel files?", "src/openjarvis/channels"),
            (
                "What is a channel connector?",
                "It connects an agent to an external messaging platform.",
            ),
        ],
    },
    {
        "name": "docs",
        "title": "Documentation and guides",
        "description": "Where AEVORA docs live and how to read them.",
        "doc_paths": [
            "README.md",
            "docs/index.md",
            "docs/getting-started/quickstart.md",
            "docs/user-guide/cli.md",
            "docs/user-guide/aevora-mini.md",
            "docs/user-guide/aevora-council.md",
        ],
        "keywords": [
            ["docs", 4],
            ["documentation", 4],
            ["guide", 3],
            ["guides", 3],
            ["readme", 4],
            ["mkdocs", 4],
            ["quickstart", 4],
            ["manual", 3],
        ],
        "qa": [
            (
                "Where are the user guides?",
                "User guides live in the docs/user-guide directory.",
            ),
            (
                "How do I preview the docs?",
                "Run uv run mkdocs serve to preview the documentation.",
            ),
            (
                "Where is the quickstart guide?",
                "docs/getting-started/quickstart.md",
            ),
            (
                "How do I read the AEVORA README?",
                "Open README.md in the repository root.",
            ),
            (
                "What docs cover AEVORA Mini?",
                "Read docs/user-guide/aevora-mini.md.",
            ),
            (
                "What docs cover AEVORA Council?",
                "Read docs/user-guide/aevora-council.md.",
            ),
            ("Where is the CLI guide?", "docs/user-guide/cli.md"),
            (
                "How do I learn the commands?",
                "Read the CLI guide in docs/user-guide/cli.md.",
            ),
            (
                "Where is the config reference?",
                "docs/getting-started/configuration.md",
            ),
            (
                "How do I get help with AEVORA?",
                "Run aevora --help or read the user guides in docs.",
            ),
            (
                "What is in the docs index?",
                "docs/index.md is the documentation home page.",
            ),
            (
                "How do I navigate docs online?",
                "Use the navigation sidebar in the docs site.",
            ),
        ],
    },
    {
        "name": "deploy",
        "title": "Deployment and operations",
        "description": "Docker, Render, server ports, and service setup.",
        "doc_paths": [
            "docs/deployment/docker.md",
            "docs/deployment/api-server.md",
            "docs/deployment/render.md",
            "docs/user-guide/system-access.md",
            "deploy/docker/docker-compose.yml",
            "render.yaml",
        ],
        "keywords": [
            ["deploy", 4],
            ["deployment", 4],
            ["docker", 4],
            ["compose", 4],
            ["container", 3],
            ["render", 4],
            ["render.yaml", 4],
            ["systemd", 4],
            ["blueprint", 4],
            ["production", 3],
            ["image", 3],
            ["port", 2],
        ],
        "qa": [
            (
                "How do I start Docker Compose?",
                "Run docker compose up -d in the deploy/docker directory.",
            ),
            (
                "What port does the Docker server use?",
                "The jarvis service listens on port 8000.",
            ),
            (
                "How do I deploy to Render?",
                "Apply the render.yaml Blueprint as a new Render service.",
            ),
            (
                "What port does Render use?",
                "The Render Blueprint pins the server to port 10000.",
            ),
            (
                "How do I build the Docker image?",
                "Run docker build -f deploy/docker/Dockerfile .",
            ),
            (
                "What API key does Docker need?",
                "Set OPENJARVIS_API_KEY before starting the container.",
            ),
            (
                "How do I run AEVORA as a service?",
                "Install the systemd unit from deploy/systemd.",
            ),
            (
                "Where is the Compose file?",
                "deploy/docker/docker-compose.yml",
            ),
            (
                "Where are deployment docs?",
                "docs/deployment has Docker, Render, and server guides.",
            ),
            (
                "How do I deploy AEVORA?",
                "Use deploy/docker or render.yaml and set an API key.",
            ),
            (
                "Does Render support persistent disks?",
                "No, the free Render Blueprint service uses no disk.",
            ),
            (
                "How do I fix Render port issues?",
                "Change PORT and --port together in render.yaml.",
            ),
            (
                "What runs with the Docker server?",
                "Docker Compose also starts an Ollama container.",
            ),
            (
                "How do I check Docker health?",
                "Request the /health endpoint on port 8000.",
            ),
        ],
    },
    {
        "name": "testing",
        "title": "Tests and quality checks",
        "description": "Pytest, Vitest, Ruff, CI, and build commands.",
        "doc_paths": [
            "pyproject.toml",
            "frontend/package.json",
            "tests/engine/test_aevora_council.py",
            ".github/workflows/ci.yml",
            ".github/workflows/frontend.yml",
            "scripts/security/audit_dependencies.py",
        ],
        "keywords": [
            ["test", 4],
            ["tests", 4],
            ["pytest", 4],
            ["vitest", 4],
            ["ruff", 4],
            ["lint", 3],
            ["format", 3],
            ["regression", 3],
            ["ci", 2],
            ["npm test", 4],
        ],
        "qa": [
            (
                "How do I run frontend tests?",
                "Run npm test in the frontend directory.",
            ),
            (
                "How do I build the frontend?",
                "Run npm run build in the frontend directory.",
            ),
            (
                "How do I run Ruff lint?",
                "Run uv run ruff check . in the repository root.",
            ),
            (
                "How do I check formatting?",
                "Run uv run ruff format --check . to verify formatting.",
            ),
            (
                "How do I run one pytest test?",
                "Run uv run pytest path/to/test_file.py::test_name.",
            ),
            (
                "What CI checks pull requests?",
                "GitHub Actions runs Python tests and frontend checks.",
            ),
            (
                "How do I run Mini tests?",
                "Run uv run pytest tests/engine/test_aevora_mini.py.",
            ),
            (
                "How do I run Council tests?",
                "Run uv run pytest tests/engine/test_aevora_council.py.",
            ),
            (
                "What framework runs frontend tests?",
                "The frontend uses Vitest for its tests.",
            ),
            ("What runs Python tests?", "Python tests use pytest."),
            (
                "Where are the Python tests?",
                "Python tests live in the tests directory.",
            ),
            (
                "How are tests run in CI?",
                "CI runs pytest and frontend checks on every pull request.",
            ),
            (
                "How do I lint Python code?",
                "Run uv run ruff check . to lint Python code.",
            ),
            (
                "How do I format Python code?",
                "Run uv run ruff format . to format Python code.",
            ),
            (
                "How do I run the Mini test file?",
                "Use pytest tests/engine/test_aevora_mini.py.",
            ),
        ],
    },
    {
        "name": "security",
        "title": "Security and guardrails",
        "description": "GuardrailsEngine, scanners, audits, and file policy.",
        "doc_paths": [
            "docs/architecture/security.md",
            "docs/user-guide/security.md",
            "docs/user-guide/data-boundary-scan.md",
            "src/openjarvis/security/__init__.py",
            "src/openjarvis/security/file_policy.py",
            "src/openjarvis/security/audit.py",
            "scripts/security/audit_dependencies.py",
        ],
        "keywords": [
            ["security", 4],
            ["guardrail", 4],
            ["guardrails", 4],
            ["secret", 4],
            ["secrets", 4],
            ["audit", 3],
            ["scanner", 4],
            ["sandbox", 4],
            ["ssrf", 4],
            ["policy", 2],
            ["pii", 4],
            ["injection", 3],
        ],
        "qa": [
            (
                "Is security scanning mandatory?",
                "No, security scanning is opt-in and composable.",
            ),
            (
                "What is GuardrailsEngine?",
                "A wrapper that scans inputs and outputs around any engine.",
            ),
            (
                "What modes does GuardrailsEngine support?",
                "WARN, REDACT, and BLOCK modes.",
            ),
            (
                "What is AuditLogger?",
                "It records security events in a local SQLite database.",
            ),
            (
                "What does SecretScanner do?",
                "It finds secrets such as API keys and tokens.",
            ),
            (
                "What is file_policy.py?",
                "It checks whether a file path is sensitive.",
            ),
            (
                "What is BoundaryGuard?",
                "It scans prompts and outputs for secrets, PII, and policy issues.",
            ),
            (
                "How do I audit dependencies?",
                "Run uv run python scripts/security/audit_dependencies.py.",
            ),
            (
                "How do I scan my host?",
                "Run aevora scan to check host security posture.",
            ),
            (
                "How do I run a data-boundary scan?",
                "Run aevora scan --data-boundaries.",
            ),
            (
                "What does the SSRF scanner check?",
                "ssrf.py checks URLs for server-side request forgery risks.",
            ),
            ("Where is the security module?", "src/openjarvis/security"),
            (
                "Does AEVORA sandbox subprocesses?",
                "Yes, subprocess_sandbox.py constrains subprocess execution.",
            ),
            (
                "Are prompts scanned before inference?",
                "Yes, GuardrailsEngine scans prompts before inference.",
            ),
            (
                "What does the PII scanner find?",
                "It detects personal data such as emails and phone numbers.",
            ),
        ],
    },
    {
        "name": "frontend",
        "title": "Web UI and voice controls",
        "description": "React UI, settings, voice mode, and chat input.",
        "doc_paths": [
            "frontend/package.json",
            "frontend/src/lib/voice-wake.ts",
            "frontend/src/hooks/useVoiceMode.ts",
            "frontend/src/lib/store.ts",
            "frontend/src/pages/SettingsPage.tsx",
            "frontend/src/components/Chat/InputArea.tsx",
        ],
        "keywords": [
            ["frontend", 4],
            ["ui", 3],
            ["react", 4],
            ["settings", 3],
            ["voice", 3],
            ["wake", 4],
            ["microphone", 4],
            ["chat", 2],
            ["button", 2],
            ["vite", 4],
            ["browser", 2],
        ],
        "qa": [
            (
                "What framework is the frontend built with?",
                "React, TypeScript, and Vite.",
            ),
            ("Where is the frontend code?", "frontend/src"),
            (
                "How do I start the frontend dev server?",
                "Run npm run dev in the frontend directory.",
            ),
            (
                "Which command builds the frontend?",
                "npm run build in the frontend directory.",
            ),
            (
                "What does the Settings page control?",
                "Theme, voice, wake-word, and app preferences.",
            ),
            (
                "How do I enable hands-free voice?",
                "Turn on Hands-free voice in Settings.",
            ),
            (
                "What wakes AEVORA voice mode?",
                "Say AEVORA or Hey AEVORA to activate voice mode.",
            ),
            (
                "Does voice mode need /voice?",
                "No, saying AEVORA wakes voice mode automatically.",
            ),
            (
                "How do I stop voice mode?",
                "Say stop listening or voice off.",
            ),
            (
                "What is useVoiceMode.ts?",
                "The React hook that manages voice mode state.",
            ),
            (
                "How does the mic button work?",
                "It toggles listening and shows mic status in chat.",
            ),
            (
                "Where are frontend tests?",
                "frontend/src/lib/voice-wake.test.ts",
            ),
            (
                "Which command runs frontend tests?",
                "npm test in the frontend directory.",
            ),
            (
                "What is voiceWakeEnabled?",
                "A stored setting that arms automatic voice wake detection.",
            ),
            (
                "What does InputArea.tsx do?",
                "It renders the chat input, voice pill, and mic button.",
            ),
            (
                "What is Zustand used for?",
                "Zustand stores frontend state such as chat and settings.",
            ),
            (
                "Where is the Settings page?",
                "frontend/src/pages/SettingsPage.tsx",
            ),
        ],
    },
    {
        "name": "research",
        "title": "Deep research and citations",
        "description": "Multi-hop document research with cited reports.",
        "doc_paths": [
            "docs/user-guide/deep-research.md",
            "docs/architecture/query-flow.md",
            "docs/getting-started/configuration.md",
            "src/openjarvis/agents/deep_research.py",
            "src/openjarvis/agents/research_loop.py",
        ],
        "keywords": [
            ["research", 4],
            ["deep research", 5],
            ["citation", 4],
            ["citations", 4],
            ["sources", 3],
            ["hops", 4],
            ["report", 3],
            ["indexed", 3],
            ["web_search", 4],
            ["multi-hop", 4],
        ],
        "qa": [
            (
                "How do I start Deep Research?",
                "Ask the deep_research agent or toggle Deep Research in chat.",
            ),
            (
                "What does Deep Research return?",
                "An answer with inline citations and a list of sources.",
            ),
            (
                "Which tools does Deep Research use?",
                "knowledge_search, scan_chunks, think, and web_search.",
            ),
            (
                "Does Deep Research search my documents?",
                "Yes, it searches your indexed local documents.",
            ),
            (
                "How do I add documents for research?",
                "Run aevora memory index PATH to index documents.",
            ),
            (
                "What is the Deep Research hop limit?",
                "Deep Research can reason across up to eight hops.",
            ),
            (
                "Can Deep Research search the web?",
                "Yes, web_search is a fallback when local sources are thin.",
            ),
            (
                "Where is DeepResearchAgent?",
                "src/openjarvis/agents/deep_research.py",
            ),
            (
                "Does Deep Research run in the background?",
                "No, it runs only when you ask a research question.",
            ),
            (
                "What is the research_loop module?",
                "It drives iterative search loops for deep research.",
            ),
            (
                "How do I read the Deep Research guide?",
                "docs/user-guide/deep-research.md",
            ),
            (
                "What is a cited research report?",
                "An answer that lists sources for every factual claim.",
            ),
            (
                "Does Deep Research use personal sources?",
                "Yes, it can search email, Slack, and documents.",
            ),
            (
                "How does Deep Research cite sources?",
                "It uses inline citations and ends with a Sources list.",
            ),
            (
                "Can I disable Deep Research?",
                "Yes, choose another agent instead of deep_research.",
            ),
        ],
    },
    {
        "name": "workflows",
        "title": "Request routing and orchestration",
        "description": "Parent planner dispatch and child node workflows.",
        "doc_paths": [
            "docs/architecture/query-flow.md",
            "docs/user-guide/aevora-council.md",
            "docs/user-guide/scheduler.md",
            "docs/deployment/api-server.md",
            "docs/user-guide/agents.md",
        ],
        "keywords": [
            ["workflow", 4],
            ["workflows", 4],
            ["route", 3],
            ["routing", 3],
            ["parent", 4],
            ["planner", 4],
            ["dispatch", 4],
            ["fan out", 4],
            ["fan-out", 4],
            ["multi-agent", 4],
            ["n8n", 4],
            ["orchestr", 3],
            ["scheduler", 3],
            ["schedule", 3],
            ["trigger", 3],
            ["pipeline", 3],
        ],
        "qa": [
            (
                "How does AEVORA route a request?",
                "The parent planner picks child nodes, then they answer.",
            ),
            (
                "What is n8n-style routing?",
                "A request-triggered parent dispatches work to child nodes.",
            ),
            (
                "What LLM plans Council requests?",
                "The configured engine plans child calls, with local fallback.",
            ),
            (
                "Can the parent call several nodes?",
                "Yes, it can dispatch up to three child calls at once.",
            ),
            (
                "Do Council nodes wake on a schedule?",
                "No, Council nodes run only inside a user request.",
            ),
            (
                "What happens if the parent fails?",
                "Council falls back to local exact and keyword routing.",
            ),
            (
                "How are child answers combined?",
                "The parent synthesizes multiple answers into one response.",
            ),
            (
                "Can I force one Council specialist?",
                "Yes, use aevora-council/<specialist> as the model.",
            ),
            (
                "What is a child node?",
                "A tiny AEVORA model that answers one specialist domain.",
            ),
            (
                "What starts a workflow?",
                "A chat request or API call to AEVORA starts it.",
            ),
            (
                "Does the parent answer directly?",
                "No, it plans child calls and can synthesize their answers.",
            ),
            (
                "How many child nodes exist?",
                "AEVORA Council has twenty tiny baby nodes.",
            ),
            (
                "What is the Council general node?",
                "It uses AEVORA Mini weights for general questions.",
            ),
            (
                "Are workflows stored in a database?",
                "No, routing happens live for each user request.",
            ),
        ],
    },
    {
        "name": "troubleshooting",
        "title": "Fixing common problems",
        "description": "Voice, server, model, and configuration failures.",
        "doc_paths": [
            "docs/getting-started/quickstart.md",
            "docs/getting-started/configuration.md",
            "docs/deployment/api-server.md",
            "docs/user-guide/cli.md",
            "docs/user-guide/aevora-council.md",
            "README.md",
        ],
        "keywords": [
            ["troubleshoot", 4],
            ["troubleshooting", 4],
            ["problem", 3],
            ["problems", 3],
            ["issue", 3],
            ["issues", 3],
            ["error", 3],
            ["errors", 3],
            ["fix", 4],
            ["failing", 3],
            ["fails", 3],
            ["broken", 4],
            ["refus", 3],
            ["stuck", 3],
            ["conflict", 3],
            ["401", 4],
            ["402", 4],
            ["blank", 3],
        ],
        "qa": [
            (
                "Why is voice recognition failing?",
                "Use Chrome or Edge and allow microphone access.",
            ),
            (
                "Why does the voice wake word not work?",
                "Use Chrome or Edge and allow microphone permission.",
            ),
            (
                "Why does the model output gibberish?",
                "Tiny models know only their corpus; use a larger engine.",
            ),
            (
                "How do I reset AEVORA config?",
                "Move ~/.aevora/config.toml aside, then run aevora init.",
            ),
            (
                "Where are AEVORA logs?",
                "Inspect terminal output or systemd or Docker logs.",
            ),
            (
                "Why is the server refusing to start?",
                "Install the server extra or check the startup error.",
            ),
            (
                "How do I fix a port conflict?",
                "Change the port or stop the process already using 8000.",
            ),
            (
                "Why does Grok return a 402 error?",
                "Grok credits are exhausted; top up or switch engines.",
            ),
            (
                "Why can't AEVORA find my model?",
                "Start the engine and choose a model it can serve.",
            ),
            (
                "How do I check my AEVORA setup?",
                "Run uv run aevora doctor to check your setup.",
            ),
            (
                "Why is the frontend blank?",
                "Run the dev server and check the browser console.",
            ),
            (
                "Why is the API returning 401?",
                "Set or check OPENJARVIS_API_KEY in the server environment.",
            ),
            (
                "Why does the frontend fail to connect?",
                "Start the API server and check its URL and port.",
            ),
            (
                "Why is training loss stuck high?",
                "Train longer or add more relevant training text.",
            ),
            (
                "Why does AEVORA ignore my question?",
                "Use a clearer question matching its trained domain.",
            ),
        ],
    },
]


def build_specialist_docs(paths: list[str], max_chars: int) -> str:
    chunks: list[str] = []
    total = 0
    for rel in paths:
        if total >= max_chars:
            break
        path = ROOT / rel
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        chunk = text[: min(12_000, max_chars - total)]
        if chunk:
            chunks.append(chunk)
            total += len(chunk)
    if total < 1_500 and (ROOT / "README.md").is_file():
        chunks.append(_read_limited(ROOT / "README.md", max_chars - total))
    text = "\n\n".join(chunks)
    if not text:
        text = "AEVORA local-first personal AI harness."
    while len(text) < 2_000:
        text = text + "\n\n" + text
    return text[:max_chars]


def _read_limited(path: Path, limit: int) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore")[:limit]
    except OSError:
        return ""


def train_specialist(
    spec: dict,
    output: Path,
    *,
    steps: int,
    batch_size: int,
    ctx: int,
    seed: int,
    max_doc_chars: int,
) -> None:
    torch.manual_seed(seed)
    np.random.seed(seed)
    random.seed(seed)

    docs = build_specialist_docs(spec["doc_paths"], max_doc_chars)
    split = max(ctx + 2, int(len(docs) * 0.95))
    docs_train_text, docs_val_text = docs[:split], docs[split:]

    qa_pairs: list[tuple[str, str]] = spec["qa"]
    qa_text = "".join(
        f"{USER_MARK}{question}{ASSISTANT_MARK}{answer}{END_MARK}"
        for question, answer in qa_pairs
    )
    corpus = docs + qa_text
    vocab = sorted(set(corpus) | {USER_MARK, ASSISTANT_MARK, END_MARK})
    stoi = {ch: i for i, ch in enumerate(vocab)}

    def encode(text: str) -> list[int]:
        return [stoi[ch] for ch in text]

    docs_train = StreamDataset(encode(docs_train_text), ctx)
    docs_val = StreamDataset(encode(docs_val_text), ctx)
    qa = QADataset(qa_pairs, stoi, ctx)

    model = MiniGPT(
        len(vocab),
        d_model=64,
        n_layer=2,
        n_head=4,
        d_ff=128,
        ctx=ctx,
        dropout=0.1,
    )
    param_count = sum(p.numel() for p in model.parameters())
    print(
        f"[{spec['name']}] docs={len(docs):,} qa={len(qa_pairs)} "
        f"max_qa={qa.max_len} vocab={len(vocab)} params={param_count:,}",
        flush=True,
    )

    optimizer = torch.optim.AdamW(
        model.parameters(), lr=3e-3, betas=(0.9, 0.95), weight_decay=0.05
    )
    gen = torch.Generator().manual_seed(seed)
    start = time.perf_counter()
    final_val = float("inf")
    final_qa_loss = float("inf")

    for step in range(1, steps + 1):
        for group in optimizer.param_groups:
            group["lr"] = lr_at(step - 1, steps, 3e-3)
        use_qa = step % 4 != 0
        x, y = (qa if use_qa else docs_train).batch(batch_size, gen)
        logits = model(x)
        loss = F.cross_entropy(
            logits.reshape(-1, logits.size(-1)), y.reshape(-1), ignore_index=-100
        )
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()

        if step == 1 or step % 200 == 0 or step == steps:
            final_val = estimate_loss(model, [docs_val], ctx)
            print(
                f"[{spec['name']}] step {step:4d}/{steps} "
                f"train={float(loss.detach()):.3f} docs_val={final_val:.3f} "
                f"elapsed={time.perf_counter() - start:.1f}s",
                flush=True,
            )
            if step == steps:
                with torch.no_grad():
                    qx, qy = qa.batch(64, torch.Generator().manual_seed(seed))
                    qlogits = model(qx)
                    final_qa_loss = float(
                        F.cross_entropy(
                            qlogits.reshape(-1, qlogits.size(-1)),
                            qy.reshape(-1),
                            ignore_index=-100,
                        ).detach()
                    )

    meta = {
        "name": f"AEVORA Council - {spec['title']}",
        "model_id": "aevora-council",
        "specialist": spec["name"],
        "title": spec["title"],
        "description": spec["description"],
        "keywords": spec["keywords"],
        "qa_questions": [question for question, _ in qa_pairs],
        "architecture": "char-level decoder-only transformer",
        "vocab": vocab,
        "d_model": 64,
        "n_layer": 2,
        "n_head": 4,
        "d_ff": 128,
        "ctx": ctx,
        "dropout": 0.1,
        "steps": steps,
        "batch_size": batch_size,
        "seed": seed,
        "final_docs_val_loss": final_val,
        "final_qa_train_loss": final_qa_loss,
        "corpus_chars": len(corpus),
        "qa_pairs": len(qa_pairs),
        "qa_train_examples": len(qa.samples),
        "license": "Apache-2.0",
    }
    final_state = {
        key: value.detach().cpu() for key, value in model.state_dict().items()
    }
    export_weights(model, final_state, meta, output)
    print(
        f"[{spec['name']}] saved {output} "
        f"({output.stat().st_size / 1024:.1f} KiB) qa_loss={final_qa_loss:.3f}",
        flush=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--specialist",
        default="all",
        choices=["all", *[spec["name"] for spec in SPECIALISTS]],
    )
    parser.add_argument("--steps", type=int, default=DEFAULT_STEPS)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--ctx", type=int, default=96)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--max-doc-chars", type=int, default=DEFAULT_MAX_DOC_CHARS)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    args = parser.parse_args()

    torch.set_num_threads(max(1, min(args.threads, os.cpu_count() or 1)))
    selected = (
        SPECIALISTS
        if args.specialist == "all"
        else [spec for spec in SPECIALISTS if spec["name"] == args.specialist]
    )
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for index, spec in enumerate(selected):
        train_specialist(
            spec,
            args.output_dir / f"{spec['name']}.npz",
            steps=args.steps,
            batch_size=args.batch_size,
            ctx=args.ctx,
            seed=args.seed + index * 17,
            max_doc_chars=args.max_doc_chars,
        )


if __name__ == "__main__":
    main()
