"""Train a tiny AEVORA character-level transformer from the project corpus.

This is a deliberately small, CPU-trainable language model (roughly a few
hundred thousand parameters), not a general-purpose assistant. It learns the
local AEVORA documentation/source style and a small set of project Q&A pairs,
then exports plain NumPy weights for ``openjarvis.engine.aevora_mini``.

Run with PyTorch available only in the training environment:

    uv run --with torch python scripts/train_aevora_mini.py
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "src" / "openjarvis" / "engine" / "aevora_mini_weights.npz"
USER_MARK = "\x01"
ASSISTANT_MARK = "\x02"
END_MARK = "\x03"

QA_PAIRS = [
    (
        "What is AEVORA?",
        "AEVORA is a local-first personal AI harness with agents, memory, and speech.",
    ),
    (
        "Who are you?",
        "I am AEVORA Mini, a tiny character-level model trained on AEVORA docs.",
    ),
    (
        "How do I start AEVORA?",
        "Install with uv sync --extra server, then run uv run aevora.",
    ),
    (
        "How do I chat with AEVORA?",
        "Run uv run aevora chat for the streaming chat REPL.",
    ),
    (
        "What is the default state directory?",
        "AEVORA stores state in ~/.aevora by default.",
    ),
    (
        "Which engine does AEVORA prefer by default?",
        "The grok engine, model grok-4.7, when installed.",
    ),
    (
        "What is Supermemory used for?",
        "Supermemory gives AEVORA long-term memory and recall.",
    ),
    (
        "What is Wispr Flow?",
        "Wispr Flow is cloud speech-to-text for voice input.",
    ),
    (
        "What is ElevenLabs used for?",
        "ElevenLabs provides cloud text-to-speech with AEVORA voices.",
    ),
    (
        "How do I check my installation?",
        "Run uv run aevora doctor to check your install.",
    ),
    (
        "Does AEVORA support attachments?",
        "Yes. Chat accepts up to eight files per message, 25 MB each.",
    ),
    (
        "How does hands-free voice mode work?",
        "Say voice or click the Voice pill; say stop to stop.",
    ),
    (
        "What agents ship with AEVORA?",
        "Orchestrator, ReAct, morning digest, deep research, and more.",
    ),
    (
        "Where are AEVORA docs?",
        "See docs/getting-started/configuration.md and docs/user-guide/cli.md",
    ),
    (
        "What is AEVORA Mini?",
        "AEVORA Mini is a tiny character-level transformer trained from scratch.",
    ),
    (
        "Does AEVORA Mini need a GPU?",
        "No. It runs NumPy inference on the CPU with about 243k parameters.",
    ),
    (
        "How do I choose the AEVORA Mini engine?",
        "Select engine aevora-mini with model aevora-mini.",
    ),
    (
        "What is the OpenAI-compatible server?",
        "It serves /v1/chat/completions and /v1/models over HTTP.",
    ),
    (
        "What is the AEVORA terminal workspace?",
        "A full-screen terminal UI with chat and tools.",
    ),
    (
        "How do I stop voice playback?",
        "Say stop, stop listening, voice off, or stand by.",
    ),
    (
        "What is the AEVORA GUI built with?",
        "React, TypeScript, and Vite, with an optional Tauri shell.",
    ),
    (
        "Can AEVORA run local models?",
        "Yes: Ollama, llama.cpp, vLLM, MLX, and built-in AEVORA Mini.",
    ),
    (
        "How do I report an AEVORA issue?",
        "Open a GitHub issue with your version, config, and logs.",
    ),
    (
        "What license does AEVORA use?",
        "AEVORA is licensed under Apache License 2.0.",
    ),
    (
        "Hello",
        "Hello. I am AEVORA Mini, a tiny local model for AEVORA questions.",
    ),
    (
        "Hi",
        "Hi. Ask me something about AEVORA.",
    ),
    (
        "What can you do?",
        "I answer simple questions about AEVORA from my tiny corpus.",
    ),
    (
        "What is the capital of France?",
        "I only know the AEVORA corpus, not general world knowledge.",
    ),
    (
        "Write a Python bubble sort.",
        "I am too small for reliable code. Use a larger coding engine.",
    ),
    (
        "Tell me a joke.",
        "I am a tiny AEVORA model, not a comedian.",
    ),
    (
        "How do I install AEVORA?",
        "Run uv sync --extra server, then uv run aevora init.",
    ),
    (
        "How do I configure Grok?",
        "Set GROK_CLI_PATH or let AEVORA find the grok binary.",
    ),
    (
        "What models does AEVORA support?",
        "Ollama, llama.cpp, vLLM, MLX, Grok, and AEVORA Mini.",
    ),
    (
        "Can AEVORA use OpenAI?",
        "Yes, through the cloud engine and OpenAI-compatible settings.",
    ),
    (
        "Thanks",
        "You are welcome.",
    ),
    (
        "Goodbye",
        "Goodbye. AEVORA is here when you need it.",
    ),
    (
        "What is the weather?",
        "I have no live data, tools, or internet in this tiny model.",
    ),
    (
        "What is AEVORA's license?",
        "AEVORA uses the Apache License 2.0.",
    ),
    (
        "Can AEVORA remember me?",
        "Yes. Enable Supermemory to store and recall long-term memories.",
    ),
    (
        "Which voice backends does AEVORA use?",
        "Wispr Flow for voice input and ElevenLabs for speech.",
    ),
]

DOC_PATHS = [
    "README.md",
    "docs/getting-started/configuration.md",
    "docs/getting-started/quickstart.md",
    "docs/user-guide/cli.md",
    "docs/architecture/overview.md",
    "src/openjarvis/core/config.py",
    "src/openjarvis/engine/grok_cli.py",
    "src/openjarvis/engine/aevora_mini.py",
    "src/openjarvis/memory/supermemory.py",
    "src/openjarvis/speech/wispr_flow.py",
    "src/openjarvis/speech/elevenlabs_tts.py",
    "src/openjarvis/server/routes.py",
    "src/openjarvis/cli/chat_cmd.py",
    "src/openjarvis/cli/workspace.py",
]


def _read_text(path: Path, limit: int) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore")[:limit]
    except OSError:
        return ""


def build_doc_stream(max_chars: int) -> str:
    chunks: list[str] = []
    total = 0
    for rel in DOC_PATHS:
        if total >= max_chars:
            break
        text = _read_text(ROOT / rel, min(120_000, max_chars - total))
        if text:
            chunks.append(text)
            total += len(text)
    if total < max_chars:
        docs_dir = ROOT / "docs"
        if docs_dir.is_dir():
            for path in sorted(docs_dir.rglob("*.md")):
                if total >= max_chars:
                    break
                if path.name in {"upstream-README.md"}:
                    continue
                text = _read_text(path, min(40_000, max_chars - total))
                if text:
                    chunks.append(text)
                    total += len(text)
    return "\n\n".join(chunks)[:max_chars]


class QADataset:
    """Aligned single-turn examples so questions always start at position 0."""

    def __init__(
        self,
        pairs: list[tuple[str, str]],
        stoi: dict[str, int],
        block_size: int,
    ) -> None:
        self.block_size = block_size
        self.pad_id = stoi[END_MARK]
        self.samples: list[list[int]] = []
        self.max_len = 0
        for question, answer in pairs:
            text = f"{USER_MARK}{question}{ASSISTANT_MARK}{answer}{END_MARK}"
            ids = [stoi[ch] for ch in text]
            if len(ids) > block_size + 1:
                raise ValueError(
                    f"Q&A pair is too long for ctx={block_size}: "
                    f"{question!r} ({len(ids)} chars including markers)"
                )
            self.max_len = max(self.max_len, len(ids))
            self.samples.append(ids)

    def batch(self, batch_size: int, generator: torch.Generator):
        picks = torch.randint(
            0, len(self.samples), (batch_size,), generator=generator
        ).tolist()
        xs: list[list[int]] = []
        ys: list[list[int]] = []
        for idx in picks:
            ids = self.samples[idx]
            pad_len = self.block_size + 1 - len(ids)
            xs.append(ids[:-1] + [self.pad_id] * pad_len)
            ys.append(ids[1:] + [-100] * pad_len)
        return torch.tensor(xs, dtype=torch.long), torch.tensor(ys, dtype=torch.long)


class Block(nn.Module):
    def __init__(self, d_model: int, n_head: int, d_ff: int, dropout: float) -> None:
        super().__init__()
        self.n_head = n_head
        self.head_dim = d_model // n_head
        self.dropout = dropout
        self.ln1 = nn.LayerNorm(d_model)
        self.q = nn.Linear(d_model, d_model, bias=False)
        self.k = nn.Linear(d_model, d_model, bias=False)
        self.v = nn.Linear(d_model, d_model, bias=False)
        self.proj = nn.Linear(d_model, d_model, bias=False)
        self.ln2 = nn.LayerNorm(d_model)
        self.fc1 = nn.Linear(d_model, d_ff, bias=False)
        self.fc2 = nn.Linear(d_ff, d_model, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        bsz, seq_len, d_model = x.shape
        h = self.ln1(x)
        shape = (bsz, seq_len, self.n_head, self.head_dim)
        q = self.q(h).view(shape).transpose(1, 2)
        k = self.k(h).view(shape).transpose(1, 2)
        v = self.v(h).view(shape).transpose(1, 2)
        attn = F.scaled_dot_product_attention(
            q,
            k,
            v,
            dropout_p=self.dropout if self.training else 0.0,
            is_causal=True,
        )
        y = attn.transpose(1, 2).contiguous().view(bsz, seq_len, d_model)
        x = x + self.proj(y)
        h = self.ln2(x)
        x = x + self.fc2(F.gelu(self.fc1(h), approximate="tanh"))
        return x


class MiniGPT(nn.Module):
    def __init__(
        self,
        vocab_size: int,
        *,
        d_model: int,
        n_layer: int,
        n_head: int,
        d_ff: int,
        ctx: int,
        dropout: float,
    ) -> None:
        super().__init__()
        self.ctx = ctx
        self.tok_emb = nn.Embedding(vocab_size, d_model)
        self.pos_emb = nn.Embedding(ctx, d_model)
        self.blocks = nn.ModuleList(
            [Block(d_model, n_head, d_ff, dropout) for _ in range(n_layer)]
        )
        self.ln_f = nn.LayerNorm(d_model)
        self.apply(self._init_weights)

    @staticmethod
    def _init_weights(module: nn.Module) -> None:
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    def forward(self, idx: torch.Tensor) -> torch.Tensor:
        _, seq_len = idx.shape
        pos = torch.arange(seq_len, device=idx.device)
        x = self.tok_emb(idx) + self.pos_emb(pos)
        for block in self.blocks:
            x = block(x)
        x = self.ln_f(x)
        return F.linear(x, self.tok_emb.weight)


class StreamDataset:
    def __init__(self, data: list[int], block_size: int) -> None:
        self.data = torch.tensor(data, dtype=torch.long)
        self.block_size = block_size

    def batch(self, batch_size: int, generator: torch.Generator):
        max_start = len(self.data) - self.block_size - 1
        if max_start < 1:
            raise ValueError(
                "Training stream is too short for the selected context size"
            )
        starts = torch.randint(0, max_start, (batch_size,), generator=generator)
        x = torch.stack([self.data[s : s + self.block_size] for s in starts.tolist()])
        y = torch.stack(
            [self.data[s + 1 : s + self.block_size + 1] for s in starts.tolist()]
        )
        return x, y


@torch.no_grad()
def estimate_loss(
    model: MiniGPT, datasets: list[StreamDataset | QADataset], block_size: int
) -> float:
    model.eval()
    losses: list[float] = []
    gen = torch.Generator().manual_seed(1234)
    for dataset in datasets:
        for _ in range(4):
            x, y = dataset.batch(16, gen)
            logits = model(x)
            loss = F.cross_entropy(
                logits.reshape(-1, logits.size(-1)), y.reshape(-1), ignore_index=-100
            )
            losses.append(float(loss))
    model.train()
    return sum(losses) / len(losses)


def lr_at(step: int, total_steps: int, max_lr: float) -> float:
    warmup = min(60, max(1, total_steps // 10))
    if step < warmup:
        return max_lr * (step + 1) / warmup
    progress = (step - warmup) / max(1, total_steps - warmup)
    return max_lr * (0.1 + 0.9 * 0.5 * (1.0 + math.cos(math.pi * progress)))


def export_weights(
    model: MiniGPT,
    state_dict: dict[str, torch.Tensor],
    meta: dict,
    output: Path,
) -> None:
    arrays = {
        key.replace(".", "_"): value.detach().cpu().numpy().astype(np.float32)
        for key, value in state_dict.items()
    }
    meta = dict(meta)
    meta["param_count"] = int(sum(v.numel() for v in state_dict.values()))
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_name(output.name + ".tmp.npz")
    np.savez_compressed(
        tmp,
        meta=np.array(json.dumps(meta, ensure_ascii=True)),
        **arrays,
    )
    tmp.replace(output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steps", type=int, default=1600)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--ctx", type=int, default=96)
    parser.add_argument("--d-model", type=int, default=96)
    parser.add_argument("--n-layer", type=int, default=3)
    parser.add_argument("--n-head", type=int, default=4)
    parser.add_argument("--d-ff", type=int, default=192)
    parser.add_argument("--dropout", type=float, default=0.1)
    parser.add_argument("--lr", type=float, default=3e-3)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--max-doc-chars", type=int, default=420_000)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)
    torch.set_num_threads(max(1, min(8, os.cpu_count() or 1)))

    docs = build_doc_stream(args.max_doc_chars)
    split = max(args.ctx + 2, int(len(docs) * 0.95))
    docs_train_text, docs_val_text = docs[:split], docs[split:]
    qa_split = min(len(QA_PAIRS) - 1, max(1, int(len(QA_PAIRS) * 0.9)))
    qa_text = "".join(
        f"{USER_MARK}{question}{ASSISTANT_MARK}{answer}{END_MARK}"
        for question, answer in QA_PAIRS
    )

    corpus = docs + qa_text
    vocab = sorted(set(corpus) | {USER_MARK, ASSISTANT_MARK, END_MARK})
    stoi = {ch: i for i, ch in enumerate(vocab)}

    def encode(text: str) -> list[int]:
        return [stoi[ch] for ch in text]

    docs_train = StreamDataset(encode(docs_train_text), args.ctx)
    docs_val = StreamDataset(encode(docs_val_text), args.ctx)
    qa_train = QADataset(QA_PAIRS[:qa_split], stoi, args.ctx)
    qa_val = QADataset(QA_PAIRS[qa_split:], stoi, args.ctx)

    model = MiniGPT(
        len(vocab),
        d_model=args.d_model,
        n_layer=args.n_layer,
        n_head=args.n_head,
        d_ff=args.d_ff,
        ctx=args.ctx,
        dropout=args.dropout,
    )
    param_count = sum(p.numel() for p in model.parameters())
    print(
        f"corpus={len(corpus):,} chars docs={len(docs):,} qa_pairs={len(QA_PAIRS)} "
        f"qa_train={len(qa_train.samples)} qa_val={len(qa_val.samples)} "
        f"max_qa_chars={max(qa_train.max_len, qa_val.max_len)} "
        f"vocab={len(vocab)} params={param_count:,}",
        flush=True,
    )

    optimizer = torch.optim.AdamW(
        model.parameters(), lr=args.lr, betas=(0.9, 0.95), weight_decay=0.05
    )
    gen = torch.Generator().manual_seed(args.seed)
    best_val = float("inf")
    best_step = 0
    start = time.perf_counter()

    for step in range(1, args.steps + 1):
        for group in optimizer.param_groups:
            group["lr"] = lr_at(step - 1, args.steps, args.lr)
        use_qa = step % 2 == 0
        x, y = (qa_train if use_qa else docs_train).batch(args.batch_size, gen)
        logits = model(x)
        loss = F.cross_entropy(
            logits.reshape(-1, logits.size(-1)), y.reshape(-1), ignore_index=-100
        )
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()

        if step == 1 or step % 200 == 0 or step == args.steps:
            val = estimate_loss(model, [docs_val, qa_val], args.ctx)
            elapsed = time.perf_counter() - start
            print(
                f"step {step:4d}/{args.steps} train={float(loss.detach()):.3f} "
                f"val={val:.3f} elapsed={elapsed:.1f}s",
                flush=True,
            )
            if val < best_val:
                best_val = val
                best_step = step

    meta = {
        "name": "AEVORA Mini",
        "model_id": "aevora-mini",
        "architecture": "char-level decoder-only transformer",
        "vocab": vocab,
        "d_model": args.d_model,
        "n_layer": args.n_layer,
        "n_head": args.n_head,
        "d_ff": args.d_ff,
        "ctx": args.ctx,
        "dropout": args.dropout,
        "steps": args.steps,
        "batch_size": args.batch_size,
        "seed": args.seed,
        "final_val_loss": val,
        "best_val_loss": best_val,
        "best_step": best_step,
        "corpus_chars": len(corpus),
        "qa_pairs": len(QA_PAIRS),
        "qa_questions": [question for question, _ in QA_PAIRS],
        "qa_train_examples": len(qa_train.samples),
        "qa_val_examples": len(qa_val.samples),
        "license": "Apache-2.0",
    }
    final_state = {
        key: value.detach().cpu() for key, value in model.state_dict().items()
    }
    export_weights(model, final_state, meta, args.output)
    print(
        f"saved {args.output} ({args.output.stat().st_size / 1024:.1f} KiB) "
        f"final_val={val:.3f} best_step={best_step} best_val={best_val:.3f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
