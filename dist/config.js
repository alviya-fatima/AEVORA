import { readFile } from "node:fs/promises";
import { dirname, resolve, isAbsolute } from "node:path";
export class ConfigError extends Error {
}
export class CommandError extends Error {
}
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CONCURRENCY = 1;
function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asNumber(value, field) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new ConfigError(`"${field}" must be a finite number`);
    }
    return value;
}
function asExitCode(value, field) {
    if (typeof value === "number" && Number.isInteger(value))
        return value;
    if (Array.isArray(value) && value.every((v) => typeof v === "number" && Number.isInteger(v))) {
        return value;
    }
    throw new ConfigError(`"${field}" must be an integer or an array of integers`);
}
function asMatcher(value, field) {
    if (typeof value === "string")
        return value;
    if (isObject(value)) {
        const matcher = {};
        if (value.contains !== undefined) {
            if (typeof value.contains !== "string") {
                throw new ConfigError(`"${field}.contains" must be a string`);
            }
            matcher.contains = value.contains;
        }
        if (value.matches !== undefined) {
            if (typeof value.matches !== "string") {
                throw new ConfigError(`"${field}.matches" must be a string`);
            }
            try {
                new RegExp(value.matches);
            }
            catch {
                throw new ConfigError(`"${field}.matches" is not a valid regular expression`);
            }
            matcher.matches = value.matches;
        }
        if (Object.keys(matcher).length === 0) {
            throw new ConfigError(`"${field}" must define "contains" and/or "matches"`);
        }
        return matcher;
    }
    throw new ConfigError(`"${field}" must be a string or an object`);
}
function parseTask(raw, index) {
    const where = `tasks[${index}]`;
    if (!isObject(raw))
        throw new ConfigError(`"${where}" must be an object`);
    if (typeof raw.name !== "string" || raw.name.trim() === "") {
        throw new ConfigError(`"${where}.name" must be a non-empty string`);
    }
    if (typeof raw.command !== "string" || raw.command.trim() === "") {
        throw new ConfigError(`"${where}.command" must be a non-empty string`);
    }
    const task = { name: raw.name, command: raw.command };
    if (raw.cwd !== undefined) {
        if (typeof raw.cwd !== "string")
            throw new ConfigError(`"${where}.cwd" must be a string`);
        task.cwd = raw.cwd;
    }
    if (raw.env !== undefined) {
        if (!isObject(raw.env) || Object.values(raw.env).some((v) => typeof v !== "string")) {
            throw new ConfigError(`"${where}.env" must be an object of string values`);
        }
        task.env = raw.env;
    }
    if (raw.expectExitCode !== undefined) {
        task.expectExitCode = asExitCode(raw.expectExitCode, `${where}.expectExitCode`);
    }
    if (raw.timeoutMs !== undefined) {
        const t = asNumber(raw.timeoutMs, `${where}.timeoutMs`);
        if (t <= 0)
            throw new ConfigError(`"${where}.timeoutMs" must be greater than 0`);
        task.timeoutMs = t;
    }
    if (raw.expectStdout !== undefined) {
        task.expectStdout = asMatcher(raw.expectStdout, `${where}.expectStdout`);
    }
    if (raw.expectStderr !== undefined) {
        task.expectStderr = asMatcher(raw.expectStderr, `${where}.expectStderr`);
    }
    if (raw.skip !== undefined) {
        if (typeof raw.skip !== "boolean")
            throw new ConfigError(`"${where}.skip" must be a boolean`);
        task.skip = raw.skip;
    }
    return task;
}
function parseConfig(raw, configPath) {
    if (!isObject(raw))
        throw new ConfigError("config root must be a JSON object");
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (raw.timeoutMs !== undefined) {
        timeoutMs = asNumber(raw.timeoutMs, "timeoutMs");
        if (timeoutMs <= 0)
            throw new ConfigError(`"timeoutMs" must be greater than 0`);
    }
    let concurrency = DEFAULT_CONCURRENCY;
    if (raw.concurrency !== undefined) {
        concurrency = asNumber(raw.concurrency, "concurrency");
        if (!Number.isInteger(concurrency) || concurrency < 1) {
            throw new ConfigError(`"concurrency" must be a positive integer`);
        }
    }
    let shell;
    if (raw.shell !== undefined) {
        if (typeof raw.shell !== "string")
            throw new ConfigError(`"shell" must be a string`);
        shell = raw.shell;
    }
    if (!Array.isArray(raw.tasks))
        throw new ConfigError(`"tasks" must be an array`);
    if (raw.tasks.length === 0)
        throw new ConfigError(`"tasks" must contain at least one task`);
    const tasks = raw.tasks.map((t, i) => parseTask(t, i));
    const baseDir = dirname(resolve(configPath));
    const config = {
        timeoutMs,
        concurrency,
        tasks,
        configPath: resolve(configPath),
        baseDir,
    };
    if (shell !== undefined)
        config.shell = shell;
    return config;
}
export async function loadConfig(configPath) {
    const absolute = resolve(configPath);
    let text;
    try {
        text = await readFile(absolute, "utf8");
    }
    catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new ConfigError(`could not read config "${configPath}": ${reason}`);
    }
    let data;
    try {
        data = JSON.parse(text);
    }
    catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new ConfigError(`config "${configPath}" is not valid JSON: ${reason}`);
    }
    return parseConfig(data, configPath);
}
/** Resolve a task's working directory against the config's base directory. */
export function resolveTaskCwd(config, task) {
    if (!task.cwd)
        return config.baseDir;
    return isAbsolute(task.cwd) ? task.cwd : resolve(config.baseDir, task.cwd);
}
