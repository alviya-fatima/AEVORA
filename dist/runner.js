import { spawn } from "node:child_process";
import { resolveTaskCwd } from "./config.js";
const MAX_CAPTURE_BYTES = 256 * 1024;
function capAppend(current, chunk) {
    if (current.length >= MAX_CAPTURE_BYTES)
        return current;
    const next = current + chunk.toString("utf8");
    if (next.length > MAX_CAPTURE_BYTES) {
        return next.slice(0, MAX_CAPTURE_BYTES) + "\n…(output truncated)";
    }
    return next;
}
function expectedCodes(task) {
    const value = task.expectExitCode ?? 0;
    return Array.isArray(value) ? value : [value];
}
function checkMatcher(label, matcher, actual, failures) {
    if (typeof matcher === "string") {
        if (!actual.includes(matcher)) {
            failures.push(`${label} did not contain ${JSON.stringify(matcher)}`);
        }
        return;
    }
    if (matcher.contains !== undefined && !actual.includes(matcher.contains)) {
        failures.push(`${label} did not contain ${JSON.stringify(matcher.contains)}`);
    }
    if (matcher.matches !== undefined && !new RegExp(matcher.matches).test(actual)) {
        failures.push(`${label} did not match /${matcher.matches}/`);
    }
}
function killTree(childPid, child) {
    if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/pid", String(childPid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
        });
        killer.on("error", () => child.kill("SIGKILL"));
        return;
    }
    try {
        child.kill("SIGKILL");
    }
    catch {
        /* ignore */
    }
}
export function runTask(config, task, index) {
    if (task.skip) {
        return Promise.resolve({
            name: task.name,
            index,
            status: "skipped",
            exitCode: null,
            signal: null,
            durationMs: 0,
            timedOut: false,
            stdout: "",
            stderr: "",
            failures: [],
        });
    }
    const timeoutMs = task.timeoutMs ?? config.timeoutMs;
    const cwd = resolveTaskCwd(config, task);
    const env = { ...process.env, ...(task.env ?? {}) };
    return new Promise((resolveResult) => {
        const started = Date.now();
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let settled = false;
        const child = spawn(task.command, {
            cwd,
            env,
            shell: config.shell ?? true,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
        });
        const timer = setTimeout(() => {
            timedOut = true;
            if (child.pid !== undefined)
                killTree(child.pid, child);
            else
                child.kill("SIGKILL");
        }, timeoutMs);
        child.stdout?.on("data", (chunk) => {
            stdout = capAppend(stdout, chunk);
        });
        child.stderr?.on("data", (chunk) => {
            stderr = capAppend(stderr, chunk);
        });
        const finish = (exitCode, signal) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            const durationMs = Date.now() - started;
            const failures = [];
            const wanted = expectedCodes(task);
            if (timedOut) {
                failures.push(`timed out after ${timeoutMs}ms`);
            }
            else if (exitCode === null || !wanted.includes(exitCode)) {
                failures.push(`exit code ${exitCode ?? "null"} (expected ${wanted.join(" or ")})`);
            }
            if (task.expectStdout !== undefined) {
                checkMatcher("stdout", task.expectStdout, stdout, failures);
            }
            if (task.expectStderr !== undefined) {
                checkMatcher("stderr", task.expectStderr, stderr, failures);
            }
            resolveResult({
                name: task.name,
                index,
                status: failures.length === 0 ? "passed" : "failed",
                exitCode,
                signal,
                durationMs,
                timedOut,
                stdout,
                stderr,
                failures,
            });
        };
        child.on("error", (err) => {
            stderr = capAppend(stderr, Buffer.from(`failed to launch: ${err.message}\n`));
            finish(null, null);
        });
        child.on("close", (code, signal) => finish(code, signal));
    });
}
export async function runTasks(config, tasks, options = {}) {
    const results = new Array(tasks.length);
    let nextIndex = 0;
    let aborted = false;
    const worker = async () => {
        while (true) {
            if (aborted)
                return;
            const index = nextIndex++;
            if (index >= tasks.length)
                return;
            const task = tasks[index];
            options.onStart?.(task, index);
            const result = await runTask(config, task, index);
            results[index] = result;
            options.onFinish?.(result);
            if (options.bail && result.status === "failed") {
                aborted = true;
                return;
            }
        }
    };
    const workerCount = Math.max(1, Math.min(config.concurrency, tasks.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results.filter((r) => r !== undefined);
}
