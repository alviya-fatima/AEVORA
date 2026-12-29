import { test } from "node:test";
import assert from "node:assert/strict";

import {
  appendMessage,
  chatLabel,
  createChat,
  emptyHistory,
  findChats,
  MAX_CHATS,
  MAX_MESSAGES_PER_CHAT,
  MAX_MESSAGE_CHARS,
  MAX_TITLE_CHARS,
  normalizeHistory,
  renameChat,
  titleFromRequest,
  toConversation,
  upsertChat,
} from "../dist/history.js";
import { buildBrainPrompt } from "../dist/brain.js";
import { Assistant } from "../dist/assistant.js";

const at = (iso) => new Date(iso);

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

test("titleFromRequest cleans wake words, spacing and punctuation", () => {
  assert.equal(titleFromRequest("Hey Aevora, what's the weather in London?"), "what's the weather in London");
  assert.equal(titleFromRequest("aevora open downloads"), "open downloads");
  assert.equal(titleFromRequest("  what   is\tmy battery  "), "what is my battery");
  assert.equal(titleFromRequest('"list my files"'), "list my files");
  assert.equal(titleFromRequest("   "), "New chat");
  assert.equal(titleFromRequest("???"), "New chat");

  const long = titleFromRequest("please explain in great detail how the terminal chat history system works end to end");
  assert.ok(long.length <= MAX_TITLE_CHARS, `title too long: ${long.length}`);
  assert.ok(long.endsWith("…"));
  assert.equal(titleFromRequest("a".repeat(90)).length, MAX_TITLE_CHARS);
});

test("createChat + appendMessage auto-title from the first user request", () => {
  const chat = createChat("C:\\proj", at("2026-01-01T10:00:00.000Z"));
  assert.equal(chat.title, "");
  assert.equal(chat.cwd, "C:\\proj");
  assert.equal(chatLabel(chat), "New chat");

  const first = appendMessage(chat, "user", "hey aevora open downloads", at("2026-01-01T10:00:01.000Z"));
  assert.ok(first);
  assert.equal(chat.title, "open downloads");
  assert.equal(chat.updatedAt, "2026-01-01T10:00:01.000Z");

  appendMessage(chat, "command", "dir", at("2026-01-01T10:00:02.000Z"));
  appendMessage(chat, "output", "file1.txt", at("2026-01-01T10:00:03.000Z"));
  appendMessage(chat, "assistant", "Opening downloads.", at("2026-01-01T10:00:04.000Z"));
  assert.equal(chat.title, "open downloads");
  assert.equal(chat.messages.length, 4);

  appendMessage(chat, "user", "what else is in there?", at("2026-01-01T10:00:05.000Z"));
  assert.equal(chat.title, "open downloads", "later requests must not retitle the chat");
  assert.equal(chat.renamed, undefined);

  const before = chat.messages.length;
  assert.equal(appendMessage(chat, "user", "   ", at("2026-01-01T10:00:06.000Z")), null);
  assert.equal(chat.messages.length, before);
});

test("appendMessage clips huge messages and caps messages per chat", () => {
  const chat = createChat();
  appendMessage(chat, "user", "x".repeat(MAX_MESSAGE_CHARS * 2));
  assert.equal(chat.messages[0].text.length, MAX_MESSAGE_CHARS);
  assert.ok(chat.messages[0].text.endsWith("…"));

  const big = createChat();
  appendMessage(big, "user", "start");
  for (let i = 0; i < MAX_MESSAGES_PER_CHAT + 20; i++) appendMessage(big, "assistant", `reply ${i}`);
  assert.equal(big.messages.length, MAX_MESSAGES_PER_CHAT);
  assert.equal(big.messages[big.messages.length - 1].text, `reply ${MAX_MESSAGES_PER_CHAT + 19}`);
});

test("renameChat trims, caps and blocks auto-titling", () => {
  const chat = createChat();
  assert.equal(renameChat(chat, "   "), false);
  assert.equal(chat.renamed, undefined);

  assert.equal(renameChat(chat, "  My   shopping list  ", at("2026-01-02T00:00:00.000Z")), true);
  assert.equal(chat.title, "My shopping list");
  assert.equal(chat.renamed, true);
  assert.equal(chat.updatedAt, "2026-01-02T00:00:00.000Z");

  appendMessage(chat, "user", "buy milk", at("2026-01-02T00:00:01.000Z"));
  assert.equal(chat.title, "My shopping list");

  const long = "t".repeat(100);
  renameChat(chat, long);
  assert.equal(chat.title.length, 64);
});

test("upsertChat keeps most recent first, caps the list and tracks activeId", () => {
  const state = emptyHistory();
  const c1 = createChat(undefined, at("2026-01-01T00:00:00.000Z"));
  const c2 = createChat(undefined, at("2026-01-02T00:00:00.000Z"));
  c2.id = "c2";
  c1.id = "c1";
  upsertChat(state, c1);
  upsertChat(state, c2);
  assert.deepEqual(state.chats.map((c) => c.id), ["c2", "c1"]);
  assert.equal(state.activeId, "c2");

  appendMessage(c1, "user", "newer message", at("2026-01-03T00:00:00.000Z"));
  upsertChat(state, c1);
  assert.deepEqual(state.chats.map((c) => c.id), ["c1", "c2"], "touched chat moves to top");
  assert.equal(state.activeId, "c1");

  upsertChat(state, c1);
  assert.equal(state.chats.length, 2, "upsert must not duplicate a chat");

  for (let i = 0; i < MAX_CHATS + 10; i++) {
    const c = createChat(undefined, at("2026-02-01T00:00:00.000Z"));
    c.id = `bulk-${i}`;
    c.updatedAt = new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString();
    upsertChat(state, c);
  }
  assert.equal(state.chats.length, MAX_CHATS);
  assert.equal(state.chats[0].id, `bulk-${MAX_CHATS + 9}`);
  assert.ok(!state.chats.some((c) => c.id === "c1"));
});

test("normalizeHistory sanitizes corrupt or legacy files", () => {
  assert.deepEqual(normalizeHistory(null), emptyHistory());
  assert.deepEqual(normalizeHistory([{ at: "2026-01-01" }]), emptyHistory());
  assert.deepEqual(normalizeHistory("nope"), emptyHistory());

  const raw = {
    version: 1,
    activeId: "missing",
    chats: [
      {
        id: "b",
        title: "  Older   chat ",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        renamed: true,
        cwd: "C:\\work",
        messages: [
          { role: "user", text: "hello", at: "2026-01-01T00:00:01.000Z" },
          { role: "system", text: "drop me" },
          { role: "assistant", text: "   " },
          { role: "output", text: "out" },
          null,
        ],
      },
      {
        id: "a",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        messages: [],
      },
      { id: "b", title: "duplicate" },
      { id: "" },
      "garbage",
    ],
  };
  const state = normalizeHistory(raw);
  assert.equal(state.activeId, null);
  assert.deepEqual(state.chats.map((c) => c.id), ["a", "b"]);
  const b = state.chats[1];
  assert.equal(b.title, "Older chat");
  assert.equal(b.renamed, true);
  assert.equal(b.cwd, "C:\\work");
  assert.equal(b.messages.length, 2);
  assert.deepEqual(b.messages.map((m) => m.role), ["user", "output"]);

  const many = {
    version: 1,
    activeId: "x",
    chats: [
      {
        id: "x",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        messages: Array.from({ length: MAX_MESSAGES_PER_CHAT + 5 }, (_, i) => ({
          role: "user",
          text: `m${i}`,
        })),
      },
    ],
  };
  const normalized = normalizeHistory(many);
  assert.equal(normalized.activeId, "x");
  assert.equal(normalized.chats[0].messages.length, MAX_MESSAGES_PER_CHAT);
  assert.equal(normalized.chats[0].messages[0].text, "m5");
});

test("toConversation keeps only user/assistant turns and limits count", () => {
  const messages = [];
  for (let i = 1; i <= 10; i++) {
    messages.push({ role: "user", text: `user ${i}`, at: "t" });
    messages.push({ role: "command", text: `cmd ${i}`, at: "t" });
    messages.push({ role: "output", text: `out ${i}`, at: "t" });
    messages.push({ role: "assistant", text: `assistant ${i}`, at: "t" });
  }
  const turns = toConversation(messages);
  assert.equal(turns.length, 8);
  assert.equal(turns[0].text, "user 7");
  assert.equal(turns[7].text, "assistant 10");
  assert.ok(turns.every((t) => t.role === "user" || t.role === "assistant"));
  assert.deepEqual(toConversation(messages, 2).map((t) => t.text), ["user 10", "assistant 10"]);

  const [collapsed] = toConversation([{ role: "user", text: "  hello \n\n  world  ", at: "t" }], 1);
  assert.equal(collapsed.text, "hello world");
});

test("findChats matches by number, title substring or id", () => {
  const chats = [
    { id: "c_one", title: "Shopping list", messages: [] },
    { id: "c_two", title: "Disk cleanup", messages: [] },
  ];
  assert.equal(findChats(chats, "2")[0].id, "c_two");
  assert.equal(findChats(chats, "shop")[0].id, "c_one");
  assert.equal(findChats(chats, "C_TWO")[0].id, "c_two");
  assert.equal(findChats(chats, "missing").length, 0);
  assert.equal(findChats(chats, "").length, 2);
});

test("buildBrainPrompt includes prior conversation turns", () => {
  const prompt = buildBrainPrompt("and what about the second one?", {
    cwd: "C:\\proj",
    localTime: "now",
    history: [],
    isWindows: true,
    conversation: [
      { role: "user", text: "list my projects" },
      { role: "assistant", text: "You have alpha and beta." },
    ],
  });
  assert.match(prompt, /Earlier in this conversation/);
  assert.match(prompt, /User: list my projects/);
  assert.match(prompt, /Assistant: You have alpha and beta\./);
  assert.ok(prompt.indexOf("User: list my projects") < prompt.indexOf("User said:"));

  const withoutConversation = buildBrainPrompt("hello", {
    cwd: "C:\\proj",
    localTime: "now",
    history: [],
    isWindows: true,
  });
  assert.doesNotMatch(withoutConversation, /Earlier in this conversation/);
});

test("Assistant forwards prior chat turns to the brain without repeating the current request", async () => {
  const brain = fakeBrain([{ reply: "It stores chat transcripts in history dot json.", command: null, final: true }]);
  const conversation = [
    { role: "user", text: "where does aevora keep my chats?" },
    { role: "assistant", text: "In .aevora/history.json." },
    { role: "user", text: "tell me more about it" },
  ];
  const assistant = new Assistant(brain, {
    getConversation: () => conversation,
    getCwd: () => process.cwd(),
  });
  const reply = await assistant.handle("Hey Aevora, tell me more about it");
  assert.equal(reply, "It stores chat transcripts in history dot json.");
  assert.equal(brain.prompts.length, 1);
  const prompt = brain.prompts[0];
  assert.match(prompt, /Earlier in this conversation/);
  assert.match(prompt, /User: where does aevora keep my chats\?/);
  assert.match(prompt, /Assistant: In \.aevora\/history\.json\./);
  assert.doesNotMatch(prompt, /User: tell me more about it/);
  assert.match(prompt, /User said:\ntell me more about it/);
});

test("Assistant ignores broken conversation providers and caps turns", async () => {
  const brain = fakeBrain([{ reply: "ok", command: null, final: true }]);
  const assistant = new Assistant(brain, {
    getConversation: () => {
      throw new Error("boom");
    },
  });
  assert.equal(await assistant.handle("just checking this"), "ok");
  assert.doesNotMatch(brain.prompts[0], /Earlier in this conversation/);

  const many = [];
  for (let i = 1; i <= 12; i++) {
    many.push({ role: "user", text: `question ${i}` });
    many.push({ role: "assistant", text: `answer ${i}` });
  }
  const brain2 = fakeBrain([{ reply: "done", command: null, final: true }]);
  const assistant2 = new Assistant(brain2, { getConversation: () => many });
  await assistant2.handle("and now?");
  assert.match(brain2.prompts[0], /User: question 9/);
  assert.doesNotMatch(brain2.prompts[0], /User: question 8/);
  assert.match(brain2.prompts[0], /Assistant: answer 12/);
});
