#!/usr/bin/env node
import { main } from "./cli.js";
import { startInteractive } from "./interactive.js";

const argv = process.argv.slice(2);

const forceInteractive = argv.includes("-i") || argv.includes("--interactive");
const wantsInteractive = forceInteractive || (argv.length === 0 && Boolean(process.stdin.isTTY));

const task = wantsInteractive ? startInteractive() : main(argv);

task
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`unexpected error: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exitCode = 1;
  });
