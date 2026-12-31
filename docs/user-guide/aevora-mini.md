# AEVORA Mini

AEVORA Mini is a tiny, genuinely local language model that trains from scratch on
the AEVORA repository and runs inside AEVORA's inference engine layer. For the
routed multi-model variant, see [`aevora-council.md`](aevora-council.md).

## What it is

| Property | Value |
| --- | --- |
| Model id / engine | `aevora-mini` |
| Architecture | character-level decoder-only transformer |
| Parameters | 242,688 |
| Layers / heads / width | 3 layers, 4 heads, `d_model=96`, `d_ff=192` |
| Context | 96 characters |
| Vocabulary | 114 characters (including Q&A control tokens) |
| Weights | `src/openjarvis/engine/aevora_mini_weights.npz` (about 0.9 MB) |
| Inference | NumPy only, CPU, no network, no PyTorch at runtime |
| Weights license | Apache-2.0 |

The weights were trained by `scripts/train_aevora_mini.py` on the README,
selected docs and source files, plus 40 short project Q&A pairs. The final
run used 1,000 optimizer steps with PyTorch CPU as a training-only dependency.
PyTorch is **not** required to run the model.

## What it can and cannot do

AEVORA Mini is a real trained model, not a wrapper around another provider. It
is also not a frontier assistant:

- It reliably completes the 36 project Q&A pairs in its training split, such
  as "What is AEVORA?", "Who are you?", "How do I start AEVORA?", and "What is
  Supermemory used for?".
- Its training data is tiny, its context is 96 characters, and it has no
  retrieval, tools, world knowledge, or reasoning ability. Unseen prompts can
  produce incoherent text. Four Q&A pairs are held out from training for
  validation.
- Use Grok, Ollama, the cloud engine, or another general engine for real
  coding, analysis, and open-ended conversation.

## Usage

Pick the engine and model for a chat session:

```sh
uv run aevora chat -e aevora-mini -m aevora-mini
```

Or make it the default in `~/.aevora/config.toml`:

```toml
[engine]
default = "aevora-mini"

[intelligence]
default_model = "aevora-mini"
```

It can also be selected through the OpenAI-compatible server (`model:
"aevora-mini"`) and appears in engine discovery when `/v1/models` is queried.
The default engine is unchanged; AEVORA Mini is opt-in.

## Retraining

PyTorch is fetched only for the training command:

```sh
uv run --with torch python scripts/train_aevora_mini.py
```

Training on CPU takes several minutes. The script writes compressed NumPy
weights atomically and records architecture, vocabulary, corpus size, and loss
metadata inside the NPZ file. To experiment without replacing the shipped
weights, pass `--output path/to/other.npz`.

Override the weights path at runtime with `AEVORA_MINI_WEIGHTS`.

## Tests

```sh
uv run pytest tests/engine/test_aevora_mini.py -q
```
