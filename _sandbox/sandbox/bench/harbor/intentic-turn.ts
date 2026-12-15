#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { HISTORY_ROOT } from "@intentic/constants";
import { opt } from "../../src/opt.js";
import { docker, dockerOk, exec } from "../docker.js";
import type { Json } from "../ademark/score.js";
import { type AgentSummary, removeBox, startBox } from "../intentic-box.js";

// One Harbor trial's turn in a throwaway Intentic box, for the Python agent (intentic_harbor/agents.py) to call: boots the
// box with the trial's bridge socket mounted and `taskenv` on its PATH and prints `{"ready":true}`, then reads the prompt
// from stdin, sends it as a new chat, waits until the turn and every child it started have settled, copies the box's
// records into the trial's logs, removes the box, and prints one JSON line with what the run cost. The agent boots it in
// Harbor's setup phase and writes the prompt in its run phase, so the task's time limit covers the turn and not the boot,
// as it covers Claude Code's run and not its install.
//
// bun bench/harbor/intentic-turn.ts --name harbor-intentic-x --socket-dir /tmp/… --logs … < prompt.md
// Needs CLAUDE_CODE_OAUTH_TOKEN. Paths are on the docker engine's machine: never under this checkout's /work.

const IMAGE = "ghcr.io/intentic/sandbox:stable";
const SOCKET_MOUNT = "/run/taskenv";
const SHIM = "/usr/local/bin/taskenv";
const CAPTURE_CA = "/usr/local/share/ca-certificates/harbor-capture.pem";

// Claude Code's own session logs, read inside the box: every assistant message's usage by message id (a message with
// several content blocks is written as several lines, each with its usage as it then stood), and which model wrote it, so a turn
// the CLI moved onto another model after a safety stop shows it. Subagents' sessions and the daemon's side calls included.
const USAGE = `
const fs = require("fs"), path = require("path");
const roots = process.argv.slice(1).filter((root) => fs.existsSync(root));
const seen = new Map(); const sum = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, messages: 0, sessions: 0, compactions: 0, models: {} };
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".jsonl")) read(p); } };
const read = (file) => {
  let found = false;
  for (const line of fs.readFileSync(file, "utf8").split("\\n")) {
    if (line.includes('"subtype":"compact_boundary"')) sum.compactions += 1;
    if (!line.startsWith("{") || !line.includes('"usage"')) continue;
    let record; try { record = JSON.parse(line); } catch { continue; }
    const message = record.message; const usage = message?.usage;
    if (record.type !== "assistant" || !usage) continue;
    // Each kind at the most it reached for the message: a re-read adds only its growth (message-tally.ts's rule).
    const before = seen.get(message.id) ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const now = { input: usage.input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens ?? 0 };
    if (!seen.has(message.id)) { sum.messages += 1; sum.models[message.model] = (sum.models[message.model] ?? 0) + 1; }
    for (const kind of ["input", "cacheWrite", "cacheRead", "output"]) { const most = Math.max(before[kind], now[kind]); sum[kind] += most - before[kind]; before[kind] = most; }
    seen.set(message.id, before); found = true;
  }
  if (found) sum.sessions += 1;
};
for (const root of roots) walk(root);
process.stdout.write(JSON.stringify(sum));`;

// What the Python agent reads back: the run, or the error that ended it.
interface TurnReport {
    readonly done?: boolean;
    // Harbor's time limit came first: the turn and every child were stopped, and this is what they had spent by then.
    readonly stoppedAtLimit?: boolean;
    readonly wallMs?: number;
    readonly answer?: string | undefined;
    readonly version?: string;
    // Each experiment's switch and holdout as the box ran them (intentic-box.ts heldAtSwitch).
    readonly experiments?: Readonly<Record<string, Json>>;
    // Conversations the run held at the end, the lead and every child it spawned.
    readonly conversations?: number;
    readonly costUsd?: number;
    readonly usage?: Usage | undefined;
    readonly flagged?: number;
    readonly error?: string;
}

interface Usage {
    readonly input: number;
    readonly cacheWrite: number;
    readonly cacheRead: number;
    readonly output: number;
    readonly messages: number;
    readonly sessions: number;
    // Times Claude Code compacted a session's context to fit it in the window.
    readonly compactions: number;
    // Messages each model wrote.
    readonly models: Readonly<Record<string, number>>;
}

const { values } = parseArgs({
    options: {
        name: { type: "string" },
        image: { type: "string", default: IMAGE },
        "socket-dir": { type: "string" },
        shim: { type: "string", default: join(import.meta.dirname, "taskenv.mjs") },
        logs: { type: "string" },
        model: { type: "string", default: "claude-opus-5-5" },
        effort: { type: "string", default: "high" },
        "cap-ms": { type: "string", default: String(4 * 60 * 60 * 1000) },
        "quiet-ms": { type: "string", default: "15000" },
        dev: { type: "string" },
        // Hold a turn the provider's safety classifier stops for a person, Intentic's default for a chat, instead of going
        // on with the CLI's fallback model as a bare Claude Code does (AgentTurn.safeguardFallback).
        "ask-on-flag": { type: "boolean", default: false },
        // A docker network for the box, with the HTTP proxy that is its only way out (agents.py: a task without internet).
        network: { type: "string" },
        proxy: { type: "string" },
        // A certificate the box trusts, the request capture's (harbor-bench.ts --capture), whose proxy re-signs the TLS.
        ca: { type: "string" },
        // Sandbox settings pinned before the turn, as a JSON object (harbor-bench.ts --settings).
        settings: { type: "string" },
    },
});

// The options that take a value: a boolean flag is never required.
type ValueOption = { [K in keyof typeof values]-?: (typeof values)[K] extends string | undefined ? K : never }[keyof typeof values];

const required = (name: ValueOption): string => {
    const value = values[name];
    if (value === undefined || value === "") {
        throw new Error(`--${name} is required`);
    }
    return value;
};

const name = required("name");
const logs = required("logs");
const token = process.env["CLAUDE_CODE_OAUTH_TOKEN"];
if (token === undefined || token === "") {
    throw new Error("CLAUDE_CODE_OAUTH_TOKEN is not set");
}

// Copies what the box recorded into the trial's logs: the conversations' transcripts and Claude Code's session logs. The
// box's ~/.claude/projects is a link into its workspace's records, so it is followed (-L): copied as a link it names a
// path that, read on this machine, is this sandbox's own sessions.
// Harbor's time limit: agents.py sends SIGTERM, and the turn and everything it started are stopped and reported as
// they stand, rather than the box going with nothing said of what it spent.
let reachLimit: () => void = () => undefined;
const atLimit = new Promise<undefined>((resolve) => {
    reachLimit = () => resolve(undefined);
});
process.once("SIGTERM", () => reachLimit());

// NODE_USE_ENV_PROXY: the daemon's privacy gateway forwards Claude Code's model requests with Node's own fetch, which
// ignores the proxy variables without it. The image's entrypoint sets it from 2026-12-02 on; an older image needs it here.
const proxyEnv = (proxy: string | undefined): Record<string, string> =>
    proxy === undefined
        ? {}
        : {
              HTTPS_PROXY: proxy,
              https_proxy: proxy,
              HTTP_PROXY: proxy,
              http_proxy: proxy,
              NO_PROXY: "localhost,127.0.0.1,::1",
              no_proxy: "localhost,127.0.0.1,::1",
              NODE_USE_ENV_PROXY: "1",
          };

const collect = async (): Promise<void> => {
    await mkdir(logs, { recursive: true });
    await dockerOk(["cp", `${name}:${HISTORY_ROOT}/conversations`, join(logs, "conversations")]);
    await dockerOk(["cp", "-L", `${name}:/root/.claude/projects`, join(logs, "claude-projects")]);
};

// Until nothing in the box is busy, so the CLI has written its last usage to its session log, or `timeoutMs`.
const settled = async (fleet: () => Promise<AgentSummary[]>, timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        // allow(silent-catch): a missed poll is retried a second on, inside the same deadline.
        const agents = await fleet().catch((): AgentSummary[] => []);
        if (!agents.some((agent) => agent.status === "running" || agent.status === "stopping")) {
            return;
        }
        await sleep(1000);
    }
};

const main = async (): Promise<TurnReport> => {
    const box = await startBox({
        name,
        image: values.image,
        token,
        volumePrefix: name,
        mounts: [`${required("socket-dir")}:${SOCKET_MOUNT}`],
        files: [{ from: values.shim, to: SHIM }, ...(values.ca === undefined ? [] : [{ from: values.ca, to: CAPTURE_CA }])],
        dev: values.dev,
        settings: values.settings === undefined ? undefined : JSON.parse(values.settings),
        network: values.network,
        env: { ...proxyEnv(values.proxy), ...opt("NODE_EXTRA_CA_CERTS", values.ca === undefined ? undefined : CAPTURE_CA) },
    });
    await exec(name, ["chmod", "755", SHIM]);
    const version = (await docker(["image", "inspect", values.image, "--format", "{{index .RepoDigests 0}}"])).trim();
    process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
    // A stop before the prompt (the trial cancelled while it was being set up) ends the run, box and all.
    const prompt = await Promise.race([readAll(process.stdin), atLimit]);
    if (prompt === undefined) {
        throw new Error("stopped before the prompt arrived");
    }
    if (prompt.trim() === "") {
        throw new Error("no prompt arrived on stdin");
    }
    // Nobody is watching a bench run, as nobody watches a headless CLI's: the turn is told so, and its cards would wait.
    const conversationId = `harbor-${Date.now().toString(36)}`;
    const started = Date.now();
    const sent = box.sendTurn(conversationId, prompt, {
        model: values.model,
        effort: values.effort,
        capMs: Number(values["cap-ms"]),
        quietMs: Number(values["quiet-ms"]),
        unattended: true,
        safeguardFallback: values["ask-on-flag"] !== true,
    });
    const turn = await Promise.race([sent, atLimit]);
    if (turn === undefined) {
        // allow(silent-catch): the abandoned attach ends when the box goes, which is the only way it can end now.
        sent.catch(() => undefined);
        // allow(silent-catch): the box goes in a moment either way; a stop that fails only leaves the spend a little short.
        await box.daemon("POST", `/agents/${conversationId}/stop-family`, {}).catch(() => "");
        await settled(box.fleet, 30_000);
    }
    const fleet: AgentSummary[] = await box.fleet();
    // allow(silent-catch): a box with no session logs reports no token split; the daemon's own cost still stands.
    const usage: Usage | undefined = await exec(name, ["node", "-e", USAGE, "/root/.claude/projects", HISTORY_ROOT]).then((text) => JSON.parse(text), () => undefined);
    return {
        done: turn?.done ?? false,
        ...opt("stoppedAtLimit", turn === undefined ? true : undefined),
        wallMs: turn?.wallMs ?? Date.now() - started,
        answer: turn?.answer,
        version: values.dev === undefined ? version : `${version} + dev dists from ${values.dev}`,
        experiments: box.experiments,
        conversations: fleet.length,
        costUsd: fleet.reduce((sum, agent) => sum + (agent.costUsd ?? 0), 0),
        usage,
        // Conversations whose last turn the safety classifier held for a person (with --ask-on-flag, or a flag on the
        // fallback model too).
        flagged: fleet.filter((agent) => agent.failureCode === "safeguard-flagged").length,
    };
};

// The result goes out the moment the work has settled, so the agent's time ends with the work; copying the records and
// removing the box follow, while Harbor grades.
let result: TurnReport;
try {
    result = await main();
} catch (error) {
    result = { error: errorMessage(error) };
}
process.stdout.write(`${JSON.stringify(result)}\n`);
try {
    await collect();
    await writeFile(join(logs, "intentic-turn.json"), `${JSON.stringify(result, null, 2)}\n`);
} finally {
    await removeBox(name, name);
}
// A turn stopped at the limit leaves its attach stream's poll loop behind; nothing else is left to wait for.
process.exit(0);
