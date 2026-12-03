#!/usr/bin/env node
// `taskenv`: the agent's only way into a Harbor task's environment, copied onto the agent container's PATH. It speaks to
// the trial's bridge (intentic_harbor/bridge.py) over the Unix socket mounted at /run/taskenv/sock. Plain Node, no
// dependencies: it runs in the Intentic image and in the bare Claude Code image alike.
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";

const SOCKET = process.env.TASKENV_SOCKET ?? "/run/taskenv/sock";

const USAGE = `taskenv: run commands in the task environment, a separate machine from this one.

  taskenv run [--cwd DIR] [--timeout SEC] [COMMAND...]
      Runs COMMAND with bash there, or the script on stdin when no COMMAND is given (taskenv run <<'EOF' ... EOF).
      Prints its output and exits with its exit code. Default timeout 600 s, at most 3600 s.
  taskenv get REMOTE_FILE LOCAL_FILE     copy one file from the task environment to here
  taskenv put LOCAL_FILE REMOTE_FILE     copy one file from here to the task environment (its mode is kept)
`;

const fail = (message, code = 125) => {
    process.stderr.write(`taskenv: ${message}\n`);
    process.exit(code);
};

const call = (path, body, headers = {}) =>
    new Promise((resolve, reject) => {
        const req = request({ socketPath: SOCKET, path, method: "POST", headers: { "content-length": body.length, ...headers } }, (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        });
        req.on("error", reject);
        req.end(body);
    });

const flag = (args, name) => {
    const at = args.indexOf(name);
    if (at === -1) {
        return undefined;
    }
    const value = args[at + 1];
    if (value === undefined) {
        fail(`${name} needs a value`);
    }
    args.splice(at, 2);
    return value;
};

const run = async (args) => {
    const cwd = flag(args, "--cwd");
    const timeout = Number(flag(args, "--timeout") ?? 600);
    const command = args.length > 0 ? args.join(" ") : readFileSync(0, "utf8");
    if (command.trim() === "") {
        fail("nothing to run: give a command or a script on stdin");
    }
    const answer = await call("/run", Buffer.from(JSON.stringify({ command, cwd, timeout })), { "content-type": "application/json" });
    const result = JSON.parse(answer.body.toString("utf8"));
    if (answer.status !== 200) {
        fail(result.error ?? `bridge answered ${answer.status}`);
    }
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    process.exit(result.return_code);
};

const get = async ([remote, local]) => {
    if (remote === undefined || local === undefined) {
        fail("usage: taskenv get REMOTE_FILE LOCAL_FILE");
    }
    const answer = await call("/get", Buffer.from(JSON.stringify({ path: remote })), { "content-type": "application/json" });
    if (answer.status !== 200) {
        fail(JSON.parse(answer.body.toString("utf8")).error ?? `bridge answered ${answer.status}`, 1);
    }
    writeFileSync(local, answer.body);
};

const put = async ([local, remote]) => {
    if (local === undefined || remote === undefined) {
        fail("usage: taskenv put LOCAL_FILE REMOTE_FILE");
    }
    // Its mode and bytes through one descriptor, so both are the same file's.
    const fd = openSync(local, "r");
    const mode = (fstatSync(fd).mode & 0o7777).toString(8);
    const bytes = readFileSync(fd);
    closeSync(fd);
    const answer = await call(`/put?path=${encodeURIComponent(remote)}&mode=${mode}`, bytes, { "content-type": "application/octet-stream" });
    if (answer.status !== 200) {
        fail(JSON.parse(answer.body.toString("utf8")).error ?? `bridge answered ${answer.status}`, 1);
    }
};

const [verb, ...rest] = process.argv.slice(2);
const verbs = { run, get, put };
if (verb === undefined || !(verb in verbs)) {
    process.stdout.write(USAGE);
    process.exit(verb === undefined || verb === "--help" || verb === "-h" ? 0 : 2);
}
await verbs[verb](rest).catch((error) => fail(`the bridge is unreachable (${error.message})`));
