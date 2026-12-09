export type ExitCodeExpectation = number | number[];

export interface OutputExpectation {
  contains?: string;
  matches?: string;
}

export type OutputMatcher = string | OutputExpectation;

export interface TaskConfig {
  /** Human readable name shown in the report. */
  name: string;
  /** Shell command to execute. */
  command: string;
  /** Working directory, relative to the config file. Defaults to the config directory. */
  cwd?: string;
  /** Extra environment variables merged over the current process env. */
  env?: Record<string, string>;
  /** Expected exit code(s). Defaults to 0. */
  expectExitCode?: ExitCodeExpectation;
  /** Per-task timeout in milliseconds. Overrides the top-level timeout. */
  timeoutMs?: number;
  /** Require the captured stdout to contain/match a value. */
  expectStdout?: OutputMatcher;
  /** Require the captured stderr to contain/match a value. */
  expectStderr?: OutputMatcher;
  /** Skip the task without running it. */
  skip?: boolean;
}

export interface HarnessConfig {
  /** Default timeout for every task in milliseconds. Defaults to 30000. */
  timeoutMs?: number;
  /** How many tasks to run in parallel. Defaults to 1 (sequential). */
  concurrency?: number;
  /** Override the shell used to run commands. Defaults to the platform shell. */
  shell?: string;
  tasks: TaskConfig[];
}

export interface ResolvedConfig {
  timeoutMs: number;
  concurrency: number;
  shell?: string;
  tasks: TaskConfig[];
  configPath: string;
  baseDir: string;
}

export type TaskStatus = "passed" | "failed" | "skipped";

export interface TaskResult {
  name: string;
  index: number;
  status: TaskStatus;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  failures: string[];
}
