import { formatDuration, indentBlock, padEnd } from "./util.js";
export class Reporter {
    theme;
    out;
    verbose;
    constructor(opts) {
        this.theme = opts.theme;
        this.out = opts.out;
        this.verbose = opts.verbose;
    }
    write(line) {
        this.out.write(line + "\n");
    }
    start(total) {
        this.write(this.theme.bold(`aevora · running ${total} task${total === 1 ? "" : "s"}`));
        this.write("");
    }
    startTask(name) {
        if (this.verbose)
            this.write(this.theme.dim(`… ${name}`));
    }
    result(result) {
        const { theme } = this;
        const badge = result.status === "passed"
            ? theme.green("✓ pass")
            : result.status === "skipped"
                ? theme.yellow("• skip")
                : theme.red("✗ fail");
        const duration = theme.dim(formatDuration(result.durationMs));
        this.write(`${badge}  ${result.name}  ${duration}`);
        const showBody = this.verbose || result.status === "failed";
        if (!showBody)
            return;
        for (const failure of result.failures) {
            this.write(theme.red(`    ↳ ${failure}`));
        }
        if (result.stdout.trim()) {
            this.write(theme.dim("    stdout:"));
            this.write(indentBlock(result.stdout.trimEnd(), "      "));
        }
        if (result.stderr.trim()) {
            this.write(theme.dim("    stderr:"));
            this.write(indentBlock(result.stderr.trimEnd(), "      "));
        }
    }
    summary(results) {
        const { theme } = this;
        const passed = results.filter((r) => r.status === "passed").length;
        const failed = results.filter((r) => r.status === "failed").length;
        const skipped = results.filter((r) => r.status === "skipped").length;
        const totalMs = results.reduce((sum, r) => sum + r.durationMs, 0);
        this.write("");
        this.write(theme.dim("─".repeat(48)));
        const parts = [];
        parts.push(theme.green(`${passed} passed`));
        if (failed > 0)
            parts.push(theme.red(`${failed} failed`));
        if (skipped > 0)
            parts.push(theme.yellow(`${skipped} skipped`));
        this.write(`${parts.join(theme.dim(" · "))}${theme.dim(`  (${formatDuration(totalMs)})`)}`);
        if (failed === 0) {
            this.write(theme.green(theme.bold("All checks passed.")));
        }
        else {
            this.write(theme.red(theme.bold("Some checks failed.")));
        }
        return { passed, failed, skipped };
    }
    static resultsTable(results, theme) {
        const width = Math.min(40, Math.max(...results.map((r) => r.name.length), 4));
        return results
            .map((r) => {
            const mark = r.status === "passed" ? theme.green("✓") : r.status === "skipped" ? theme.yellow("•") : theme.red("✗");
            return `${mark} ${padEnd(r.name, width)} ${formatDuration(r.durationMs)}`;
        })
            .join("\n");
    }
}
export function toJson(results) {
    return JSON.stringify({
        results: results.map((r) => ({
            name: r.name,
            status: r.status,
            exitCode: r.exitCode,
            signal: r.signal,
            durationMs: r.durationMs,
            timedOut: r.timedOut,
            failures: r.failures,
        })),
        summary: {
            passed: results.filter((r) => r.status === "passed").length,
            failed: results.filter((r) => r.status === "failed").length,
            skipped: results.filter((r) => r.status === "skipped").length,
        },
    }, null, 2);
}
