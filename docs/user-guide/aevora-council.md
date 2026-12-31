# AEVORA Council

AEVORA Council is a local, routed collection of small AEVORA models: one
general model plus 11 topic specialists. It is a multi-model layer over the
same from-scratch character-level transformer used by
[`aevora-mini`](aevora-mini.md), with deterministic routing and optional
Supermemory integration.

## What it is

| Property | Value |
| --- | --- |
| Model id / engine | `aevora-council` |
| General model | `aevora-mini` weights (242,688 parameters) |
| Specialists | 11 separate NPZ checkpoints (78,272 to 79,360 parameters each) |
| Total parameters | 1,108,416 across 12 models |
| Specialist architecture | character-level decoder-only transformer |
| Layers / heads / width | 2 layers, 4 heads, `d_model=64`, `d_ff=128` |
| Context | 96 characters |
| Weights | `src/openjarvis/engine/aevora_mini_weights.npz` and `src/openjarvis/engine/aevora_council/*.npz` (about 4 MB total) |
| Inference | NumPy only, CPU, no network, no PyTorch at runtime |
| Weights license | Apache-2.0 |

The specialists are:

| Model id | Topic |
| --- | --- |
| `aevora-council/general` | General AEVORA Mini model |
| `aevora-council/cli` | CLI, install, doctor, and terminal workspace |
| `aevora-council/engines` | Inference engines and models |
| `aevora-council/memory` | Memory and Supermemory |
| `aevora-council/voice` | Voice, speech-to-text, and TTS |
| `aevora-council/agents` | Agents, tools, skills, and MCP |
| `aevora-council/server` | API server and attachments |
| `aevora-council/gui` | Browser and desktop GUI |
| `aevora-council/config` | Configuration and environment |
| `aevora-council/safety` | Privacy, safety, and limits |
| `aevora-council/codebase` | Repository, training, and tests |
| `aevora-council/channels` | Slack, Discord, Telegram, and WhatsApp |

## How routing works

For each request, the council:

1. Checks for an exact normalized match against the trained Q&A questions in
   the weight metadata. General-model questions are checked first, then each
   specialist.
2. Otherwise scores every specialist's metadata keywords with word-boundary
   matching and picks the highest positive score.
3. Falls back to `general` if nothing matches.

If optional memory recall is enabled, the top three recalled memory texts are
appended to the routing text only; they are not injected into the model
prompt.

You can bypass the router by naming a specialist directly, for example
`model: "aevora-council/voice"`. Forced specialists answer their own trained
questions and should be used with in-domain prompts.

## What it can and cannot do

- All 134 specialist Q&A pairs answer exactly when their own specialist is
  selected; most also route correctly by exact question match.
- The general model reliably answers its 36 trained project Q&A pairs. Its
  four held-out validation pairs are not reliable.
- Unseen phrasing is matched by keywords only, and the selected tiny model can
  still produce incoherent text. The council has no world knowledge, tools,
  reasoning, or live data.
- Each specialist is a separate small memorization-oriented model, not a
  fine-tuned frontier model. Use Grok, Ollama, the cloud engine, or another
  general engine for real coding and open-ended work.

## Supermemory: memory, not training

Supermemory integration is optional and best-effort:

- Set `AEVORA_COUNCIL_MEMORY=0` to disable memory.
- Memory is enabled if a memory store is injected by code, if
  `AEVORA_COUNCIL_MEMORY=1` (or `true`, `yes`, `on`, `local`), or if
  `SUPERMEMORY_API_KEY` / `SUPERMEMORY_KEY` is set.
- When enabled, the council recalls up to three memories for routing and calls
  `ingest_exchange(user_text, assistant_text)` after a non-empty response,
  including streamed responses. The response includes `specialist`,
  `routing_score`, and `memory_recalled` fields.
- Without a Supermemory key, the store falls back to its local JSONL mirror. If
  memory recall or ingestion fails, inference still returns normally.

**Supermemory does not train the council.** It stores and retrieves facts and
can influence which specialist is routed, but no weights are updated, no
gradients are computed, and the small models do not "advance" or become more
capable automatically. Retrieval memory is not model learning.

## Usage

```sh
uv run aevora chat -e aevora-council -m aevora-council
```

Or make it the default in `~/.aevora/config.toml`:

```toml
[engine]
default = "aevora-council"

[intelligence]
default_model = "aevora-council"
```

It works through the OpenAI-compatible server (`model: "aevora-council"`) and
appears in `/v1/models` with these IDs:

- `aevora-council`
- `aevora-council/general`
- `aevora-council/<specialist>` for each specialist above

Runtime overrides:

- `AEVORA_COUNCIL_WEIGHTS` points at a different directory of specialist NPZs.
- `AEVORA_MINI_WEIGHTS` overrides the general model weights.
- `AEVORA_COUNCIL_MEMORY` controls Supermemory integration.

Aliases for the council model id are `council`, `aevora-specialists`, and
`aevora-mini-council`.

## Retraining

PyTorch is fetched only for training:

```sh
uv run --with torch python scripts/train_aevora_council.py --steps 500
```

The default writes all 11 specialist NPZs atomically to
`src/openjarvis/engine/aevora_council/`. Useful options:

```sh
# One specialist to a temporary directory
uv run --with torch python scripts/train_aevora_council.py \
  --specialist voice --steps 500 --output-dir D:\aevora_council_out

# Train a different model first (the general model is not retrained here)
uv run --with torch python scripts/train_aevora_mini.py
```

Each specialist trains on a 24,000-character corpus assembled from relevant
README, docs, and source files plus its short Q&A set. The shipped run used 500
steps per specialist, with three of every four batches drawn from Q&A. Weight
metadata records the specialist name, title, description, routing keywords,
trained question list, architecture, and losses.

## Tests

```sh
uv run pytest tests/engine/test_aevora_council.py -q
```
