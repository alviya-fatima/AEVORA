import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "dist", "index.js");
const fixture = (name) => resolve(here, "fixtures", name);

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
}

test("passing config exits 0", () => {
  const res = run([fixture("pass.json")]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /2 passed/);
});

test("failing config exits 1", () => {
  const res = run([fixture("fail.json")]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /1 failed/);
});

test("timeout is enforced", () => {
  const res = run([fixture("timeout.json")]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /timed out/);
});

test("bad config exits 2", () => {
  const res = run([fixture("bad-config.json")]);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /config error/);
});

test("missing config exits 2", () => {
  const res = run([resolve(here, "fixtures", "does-not-exist.json")]);
  assert.equal(res.status, 2, res.stdout + res.stderr);
});

test("--json emits parseable JSON", () => {
  const res = run([fixture("pass.json"), "--json"]);
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.summary.passed, 2);
  assert.equal(parsed.results.length, 2);
});

test("--list does not run tasks", () => {
  const res = run([fixture("pass.json"), "--list"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /prints hello/);
  assert.doesNotMatch(res.stdout, /2 passed/);
});

test("--filter selects tasks by name", () => {
  const res = run([fixture("pass.json"), "--filter", "hello", "--json"]);
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.results.length, 1);
  assert.equal(parsed.results[0].name, "prints hello");
});

test("--version prints a version", () => {
  const res = run(["--version"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("--help prints usage", () => {
  const res = run(["--help"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage:/);
});

test("unknown option exits 2", () => {
  const res = run(["--nope"]);
  assert.equal(res.status, 2);
});

test("no args (non-interactive) runs aevora.json in cwd", () => {
  const res = spawnSync(process.execPath, [cli], {
    cwd: fixture("default"),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /1 passed/);
});

test("interactive mode: help and quit", () => {
  const res = spawnSync(process.execPath, [cli, "-i"], {
    cwd: root,
    encoding: "utf8",
    input: "help\nquit\n",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /interactive harness/);
  assert.match(res.stdout, /Commands/);
  assert.match(res.stdout, /bye/);
});

test("interactive mode: init creates a config", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "aevora-"));
  const res = spawnSync(process.execPath, [cli, "-i"], {
    cwd: dir,
    encoding: "utf8",
    input: "init\nquit\n",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(existsSync(resolve(dir, "aevora.json")));
});

test("--mini forces the minimal line prompt", () => {
  const res = spawnSync(process.execPath, [cli, "--mini"], {
    cwd: root,
    encoding: "utf8",
    input: "version\nquit\n",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /interactive harness/);
  assert.match(res.stdout, /\d+\.\d+\.\d+/);
});
