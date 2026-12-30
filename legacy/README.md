# AEVORA legacy TypeScript harness

This folder preserves the original zero-dependency AEVORA terminal harness
(`aevora` CLI + voice TUI + JSON check runner) that used to live at the repo
root. It was moved here when AEVORA adopted the full OpenJarvis stack.

- `src/`, `dist/` - TypeScript source and committed build output
- `test/` - `node --test` suite
- `examples/aevora.json` - sample check file
- `install.ps1`, `install.sh` - original per-folder installers (the repo-root
  installers now install this folder automatically)
- `README.md` - original harness documentation
- `LICENSE` - MIT (this legacy code)

Run it from a clone:

```sh
cd legacy/aevora-ts
npm install
npm test          # build + tests
node dist/index.js
```

The republished legacy behaviour is unchanged: `aevora` npm bin, ElevenLabs
`/voice female|male`, `~/.aevora/state.json`, and the AEVORA website links.
