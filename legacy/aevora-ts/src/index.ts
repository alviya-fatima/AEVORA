#!/usr/bin/env node
import { main } from "./cli.js";
import { startInteractive } from "./interactive.js";
import { startTui } from "./tui.js";

const argv = process.argv.slice(2);

const isTTY = Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
const wantsMini = argv.includes("--mini");
const forceInteractive = argv.includes("-i") || argv.includes("--interactive");

let task: Promise<number>;
if (wantsMini) {
  task = startInteractive();
} else if (forceInteractive) {
  task = isTTY ? startTui() : startInteractive();
} else if (argv.length === 0 && isTTY) {
  task = startTui();
} else {
  task = main(argv);
}

task
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`unexpected error: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exitCode = 1;
  });
