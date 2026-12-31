# AEVORA Council

AEVORA Council is a local, parent-planned collection of small AEVORA models:
one general model plus 19 topic specialists for 20 baby nodes. A configured
LLM acts as the parent node and routes each user request to one or more child
nodes like an n8n workflow. When the parent is unavailable, Council falls back
to a deterministic exact-question and keyword router. Every child is the same
from-scratch character-level transformer used by [`aevora-mini`](aevora-mini.md),
with optional Supermemory integration.

## What it is

| Property | Value |
| --- | --- |
| Model id / engine | `aevora-council` |
| Parent planner | Configured AEVORA LLM engine with local fallback |
| Child nodes | 20 baby nodes: 1 general + 19 specialists |
| General model | `aevora-mini` weights (242,688 parameters) |
| Specialists | 19 separate NPZ checkpoints (78,272 to 79,360 parameters each) |
| Total parameters | 1,736,640 across 20 child models (parent not counted) |
| Specialist architecture | character-level decoder-only transformer |
| Layers / heads / width | 2 layers, 4 heads, `d_model=64`, `d_ff=128` |
| Context | 96 characters |
| Weights | `src/openjarvis/engine/aevora_mini_weights.npz` and `src/openjarvis/engine/aevora_council/*.npz` (about 6.28 MiB total) |
| Child inference | NumPy only, CPU, no network, no PyTorch at runtime |
| Parent inference | Configured LLM engine (for example Grok, Ollama, or cloud) |
| Weights license | Apache-2.0 |

The baby nodes are:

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
| `aevora-council/docs` | Documentation map and guides |
| `aevora-council/deploy` | Docker, Render, systemd, and ports |
| `aevora-council/testing` | Pytest, Vitest, Ruff, and CI checks |
| `aevora-council/security` | GuardrailsEngine, scanners, and audits |
| `aevora-council/frontend` | React UI, settings, and voice controls |
| `aevora-council/research` | Deep Research, sources, and citations |
| `aevora-council/workflows` | Parent routing and child dispatch |
| `aevora-council/troubleshooting` | Common setup and runtime failures |

## How routing works

Council is request-triggered. There is no scheduler, watcher, or background
loop: child nodes run only inside a user request.

1. **Forced specialist bypass.** A model id such as
   `aevora-council/voice` skips the parent and answers directly with that tiny
   model.
2. **Parent planning.** Unless `AEVORA_COUNCIL_PARENT=0`, the configured parent
   LLM receives the latest request, recent conversation, optional recalled
   memories, and a catalog of all 20 child nodes. It returns strict JSON:
   `{"calls":[{"node":"<node>","request":"<child task>"}]}`.
3. **Child dispatch.** Unknown or duplicate nodes are ignored and calls are
   capped at three by default. One planned child answers directly. Multiple
   children run concurrently as a fan-out; the parent then synthesizes their
   answers. If synthesis fails, Council concatenates the child answers.
4. **Local fallback.** If the parent is disabled, unavailable, returns
   invalid/empty JSON, or all planned children fail, Council checks for an exact
   normalized match against trained Q&A questions in weight metadata (general
   first, then each specialist), then scores specialist keywords with
   word-boundary matching, and finally falls back to `general`.

The parent is auto-selected from the configured LLM engine. `aevora-council`
and `aevora-mini` are never chosen as parents, which avoids recursion. Parent
transport errors or invalid plans pause parent planning for 60 seconds and use
the local router meanwhile.

Key response fields:

- `specialist`: the chosen child node, or `council` for a multi-child answer.
- `specialists`: list of successful child node names.
- `routed_by`: `parent`, `local`, or `forced`.
- `routing_score`: `100.0` for exact-question local routing, a positive keyword
  score, or `0.0` for parent-planned and forced routes.
- `child_calls`: per-node records with `node`, `request`, `status`, response
  character count, and an error type when a child failed.
- `memory_recalled`: number of recalled memory facts.

You can still bypass the parent by naming a specialist directly, for example
`model: "aevora-council/voice"`. Forced specialists answer their own trained
questions and should be used with in-domain prompts.

## Parent configuration

The parent planner is enabled automatically when a usable configured LLM is
available. Overrides:

- `AEVORA_COUNCIL_PARENT=0` disables the parent and uses only local routing.
- `AEVORA_COUNCIL_PARENT_ENGINE` forces a specific engine key (for example
  `ollama` or `grok`).
- `AEVORA_COUNCIL_PARENT_MODEL` forces a specific parent model id.
- `AEVORA_COUNCIL_MAX_CALLS` sets the fan-out cap (default `3`, allowed `1` to
  `5`).

Parent planning uses one LLM call; a fan-out response adds one synthesis call.
Expect two calls at most per request when parent planning succeeds.

## What it can and cannot do

- All 251 specialist Q&A pairs answer exactly when their own specialist is
  forced.
- The general model reliably answers its 36 trained project Q&A pairs. Its
  four held-out validation pairs are not reliable.
- The parent can choose the wrong node, split a request unnecessarily, or
  return a malformed plan; those cases fall back to local exact/keyword routing.
- Unseen phrasing is matched by keywords only when local fallback is used, and
  the selected tiny model can still produce incoherent text.
- Child nodes have no world knowledge, tools, reasoning, or live data. They are
  separate small memorization-oriented models, not fine-tuned frontier models.
  Use Grok, Ollama, the cloud engine, or another general engine for real coding
  and open-ended work.

## Supermemory: memory, not training

Supermemory integration is optional and best-effort:

- Set `AEVORA_COUNCIL_MEMORY=0` to disable memory.
- Memory is enabled if a memory store is injected by code, if
  `AEVORA_COUNCIL_MEMORY=1` (or `true`, `yes`, `on`, `local`), or if
  `SUPERMEMORY_API_KEY` / `SUPERMEMORY_KEY` is set.
- When enabled, Council recalls up to three memories. Recalled facts are
  included in the parent planner and synthesis context and appended to the
  local keyword-routing text; tiny child prompts do not receive them.
- Council calls `ingest_exchange(user_text, assistant_text)` after the final
  non-empty response, including streamed responses. Intermediate child answers
  are not ingested.
- Without a Supermemory key, the store falls back to its local JSONL mirror. If
  memory recall or ingestion fails, inference still returns normally.

**Supermemory does not train the council.** It stores and retrieves facts and
can influence routing, but no weights are updated, no gradients are computed,
and the small models do not "advance" or become more capable automatically.
Retrieval memory is not model learning.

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

When Council is the configured default, parent auto-resolution skips it and
looks for the next healthy non-Council engine. Set
`AEVORA_COUNCIL_PARENT_ENGINE` and `AEVORA_COUNCIL_PARENT_MODEL` to pin one
explicitly.

It works through the OpenAI-compatible server (`model: "aevora-council"`) and
appears in `/v1/models` with these IDs:

- `aevora-council`
- `aevora-council/general`
- `aevora-council/<specialist>` for each of the 19 specialists above

Runtime overrides:

- `AEVORA_COUNCIL_WEIGHTS` points at a different directory of specialist NPZs.
- `AEVORA_MINI_WEIGHTS` overrides the general model weights.
- `AEVORA_COUNCIL_MEMORY` controls Supermemory integration.
- `AEVORA_COUNCIL_PARENT`, `AEVORA_COUNCIL_PARENT_ENGINE`,
  `AEVORA_COUNCIL_PARENT_MODEL`, and `AEVORA_COUNCIL_MAX_CALLS` control parent
  planning.

Aliases for the council model id are `council`, `aevora-specialists`, and
`aevora-mini-council`.

## Retraining

PyTorch is fetched only for training:

```sh
uv run --with torch python scripts/train_aevora_council.py --steps 500
```

The default writes all 19 specialist NPZs atomically to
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
