import type { TaskResult } from "./types.js";
import { formatDuration, indentBlock, padEnd } from "./util.js";
import type { Theme } from "./util.js";

export interface ReporterOptions {
  theme: Theme;
  out: NodeJS.WriteStream;
  verbose: boolean;
}

export class Reporter {
  private readonly theme: Theme;
  private readonly out: NodeJS.WriteStream;
  private readonly verbose: boolean;

  constructor(opts: ReporterOptions) {
    this.theme = opts.theme;
    this.out = opts.out;
    this.verbose = opts.verbose;
  }

  private write(line: string): void {
    this.out.write(line + "\n");
  }

  start(total: number): void {
    this.write(this.theme.bold(`term-harness · running ${total} task${total === 1 ? "" : "s"}`));
    this.write("");
  }

  startTask(name: string): void {
    if (this.verbose) this.write(this.theme.dim(`… ${name}`));
  }

  result(result: TaskResult): void {
    const { theme } = this;
    const badge =
      result.status === "passed"
        ? theme.green("✓ pass")
        : result.status === "skipped"
          ? theme.yellow("• skip")
          : theme.red("✗ fail");
    const duration = theme.dim(formatDuration(result.durationMs));
    this.write(`${badge}  ${result.name}  ${duration}`);

    const showBody = this.verbose || result.status === "failed";
    if (!showBody) return;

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

  summary(results: TaskResult[]): { passed: number; failed: number; skipped: number } {
    const { theme } = this;
    const passed = results.filter((r) => r.status === "passed").length;
    const failed = results.filter((r) => r.status === "failed").length;
    const skipped = results.filter((r) => r.status === "skipped").length;
    const totalMs = results.reduce((sum, r) => sum + r.durationMs, 0);

    this.write("");
    this.write(theme.dim("─".repeat(48)));

    const parts: string[] = [];
    parts.push(theme.green(`${passed} passed`));
    if (failed > 0) parts.push(theme.red(`${failed} failed`));
    if (skipped > 0) parts.push(theme.yellow(`${skipped} skipped`));
    this.write(`${parts.join(theme.dim(" · "))}${theme.dim(`  (${formatDuration(totalMs)})`)}`);

    if (failed === 0) {
      this.write(theme.green(theme.bold("All checks passed.")));
    } else {
      this.write(theme.red(theme.bold("Some checks failed.")));
    }

    return { passed, failed, skipped };
  }

  static resultsTable(results: TaskResult[], theme: Theme): string {
    const width = Math.min(40, Math.max(...results.map((r) => r.name.length), 4));
    return results
      .map((r) => {
        const mark =
          r.status === "passed" ? theme.green("✓") : r.status === "skipped" ? theme.yellow("•") : theme.red("✗");
        return `${mark} ${padEnd(r.name, width)} ${formatDuration(r.durationMs)}`;
      })
      .join("\n");
  }
}

export function toJson(results: TaskResult[]): string {
  return JSON.stringify(
    {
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
    },
    null,
    2,
  );
}
