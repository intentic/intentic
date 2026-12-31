import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ScriptedStep } from "@intentic/fake-model";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { StartedTestContainer } from "testcontainers";
import { daemonUrl, startSandboxContainer, until } from "../harness/e2e-harness.js";
import { type Asked, FAULTS_DIR, goOf, MODEL_PORT } from "./held-agents-model.testing.js";

/* A real sandbox whose agents talk to a scripted model inside it, and whose daemon a test ends under them: what
 * held-agents.e2e.test.ts and held-engines.e2e.test.ts share. A case is a conversation whose prompt names its script. */

// Runs until the test lets it go (`letGo`), so it is under way when the daemon dies.
const GO = "@go@";
export const HELD_UP = `while [ ! -e ${GO} ]; do sleep 0.1; done`;

const idOf = (name: string): string => `held-${name}-aaaa`;

// Prints the daemon's pid and nothing else, whatever ends while it looks. A child of its bears its command line until it runs its
// own program, also with no daemon there any more: netd starts each daemon at the head of a process group, which no child is.
const DAEMON = `for p in $(ls /proc | grep '^[0-9]' | sort -n); do case "$(tr '\\0' ' ' 2>/dev/null < /proc/$p/cmdline)" in node\\ */opt/sandbox/dist/main.js*) [ "$(ps -o pgid= -p $p | tr -d ' ')" = $p ] && echo $p && break;; esac; done 2>/dev/null`;

export interface HeldBox {
    /** What a shell says inside the sandbox. */
    readonly inside: (script: string) => Promise<string>;
    /** Writes a file inside it, its folder made where there is none. */
    readonly put: (path: string, content: string) => Promise<unknown>;
    readonly call: <T>(method: string, path: string, body?: unknown) => Promise<T>;
    readonly start: (name: string, turn?: Record<string, unknown>) => Promise<unknown>;
    readonly steer: (name: string, text: string) => Promise<unknown>;
    /** Answers the card a turn has up. */
    readonly answer: (name: string, reply: Record<string, unknown>) => Promise<unknown>;
    readonly summary: (name: string) => Promise<{ readonly run?: string; readonly sessionId?: string; readonly status: string; readonly chat?: { readonly offers?: readonly { readonly kind: string; readonly id: string }[] } }>;
    readonly rows: (name: string) => Promise<readonly TranscriptRow[]>;
    /** Every request the model had of a turn, in order. */
    readonly asked: () => Promise<readonly Asked[]>;
    /** The held agent of each turn at work, by the turn: its pid and when it started. */
    readonly agents: () => Promise<Record<string, string>>;
    readonly letGo: (names: readonly string[]) => Promise<unknown>;
    /** The turns are each at their step, or past it, within a minute unless `withinMs` says otherwise. */
    readonly reached: (steps: Readonly<Record<string, number>>, withinMs?: number) => Promise<unknown>;
    readonly over: (names: readonly string[]) => Promise<unknown>;
    readonly record: (name: string) => string;
    readonly daemon: () => Promise<string>;
    /** Waits for another daemon than `dying` to be up. */
    readonly nextDaemon: (dying: string) => Promise<string>;
    /** What its daemons said in their log. */
    readonly logs: () => Promise<string>;
    readonly stop: () => Promise<unknown>;
}

export const startHeldBox = async (parts: string, scripts: Readonly<Record<string, readonly ScriptedStep[]>>): Promise<HeldBox> => {
    const model = await Bun.build({ entrypoints: [join(import.meta.dirname, "held-agents-model.testing.ts")], target: "node", format: "esm", conditions: ["@intentic/src"] });
    const container: StartedTestContainer = await startSandboxContainer(
        // A command waits here for as long as a daemon takes to come back, which is past what a shell call is given (bin/tmux-run).
        { INTENTIC_REBUILT_PARTS: parts, ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(MODEL_PORT)}`, ANTHROPIC_API_KEY: "fake", INTENTIC_RUN_SOFT_TIMEOUT_S: "110" },
        { namespaces: true },
    );
    const written = Object.entries(scripts).map(([name, script]) => [name, JSON.parse(JSON.stringify(script).replaceAll(GO, goOf(name)))]);
    await container.copyContentToContainer([
        { content: await model.outputs[0]!.text(), target: `${FAULTS_DIR}/model.mjs` },
        { content: JSON.stringify(Object.fromEntries(written)), target: `${FAULTS_DIR}/script.json` },
    ]);
    const inside = async (script: string): Promise<string> => (await container.exec(["bash", "-c", script])).output.trim();
    await inside(`nohup node ${FAULTS_DIR}/model.mjs > ${FAULTS_DIR}/model.log 2>&1 &`);
    // Answering before anything is told of it: the daemon asks a provider for its models as it is added, and the translator, which
    // Codex goes through, serves none of one that was not there yet.
    await until(async () => (await inside(`curl -s -o /dev/null http://127.0.0.1:${String(MODEL_PORT)}/v1/models && echo up`)) === "up" || undefined, "the model inside the sandbox");

    const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        const response = await fetch(`${daemonUrl(container)}${path}`, {
            method,
            headers: { "content-type": "application/json" },
            signal: AbortSignal.timeout(15_000),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const said = await response.text();
        if (!response.ok) {
            throw new Error(`${method} ${path}: ${String(response.status)} ${said}`);
        }
        return (response.headers.get("content-type")?.includes("json") === true ? JSON.parse(said) : said) as T;
    };
    const summary: HeldBox["summary"] = (name) => call("GET", `/agents/${idOf(name)}`);
    const rows: HeldBox["rows"] = async (name) => (await call<{ readonly messages: readonly TranscriptRow[] }>("GET", `/agents/${idOf(name)}/transcript`)).messages;
    const asked: HeldBox["asked"] = async () =>
        (await inside(`cat ${FAULTS_DIR}/requests.jsonl 2>/dev/null || true`))
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Asked);
    const nextDaemon: HeldBox["nextDaemon"] = (dying) =>
        until(
            async () => {
                const pid = await inside(DAEMON);
                const health = await call<{ readonly boot?: { readonly ready?: boolean } }>("GET", "/health").catch(() => undefined);
                return pid !== "" && pid !== dying && health?.boot?.ready === true ? pid : undefined;
            },
            "a daemon that is up",
            60_000,
        );
    // It answers its health some seconds before it is up, and holds everything else back until then.
    await nextDaemon("");
    return {
        inside,
        put: async (path, content) => {
            await inside(`mkdir -p "$(dirname ${path})"`);
            await container.copyContentToContainer([{ content, target: path }]);
        },
        call,
        summary,
        asked,
        start: (name, turn) => call("POST", "/agent", { conversationId: idOf(name), prompt: `case:${name} please`, permissionMode: "bypassPermissions", ...turn }),
        steer: (name, text) => call("POST", "/agent/steer", { conversationId: idOf(name), text }),
        answer: async (name, reply) => {
            const card = await until(async () => (await summary(name)).chat?.offers?.find(({ kind }) => kind === "answer")?.id, `the card of ${name}`);
            return call("POST", "/agent/reply", { requestId: card, ...reply });
        },
        rows,
        agents: async () => {
            const lines = await inside(
                `for r in /run/intentic/held/*.json; do echo "$(grep -o 'held-[a-z]*-aaaa' "$r" | head -1) $(ps -o pid=,lstart= -p "$(grep -o '"agent":{"pid":[0-9]*' "$r" | grep -o '[0-9]*$')")"; done`,
            );
            return Object.fromEntries(lines.split("\n").map((line) => [line.split("-")[1]!, line.replace(/^\S+\s*/u, "")]));
        },
        letGo: (names) => inside(`touch ${names.map(goOf).join(" ")}`),
        reached: (steps, withinMs = 60_000) =>
            until(
                async () => {
                    const at = new Map((await asked()).map(({ case: name, step }) => [name, step]));
                    return Object.entries(steps).every(([name, step]) => (at.get(name) ?? -1) >= step) || undefined;
                },
                `every turn at its step (${JSON.stringify(steps)})`,
                withinMs,
            ).catch(async (error: unknown) => {
                // A turn that never got there mostly says why, and the box is gone by the time anybody looks.
                const states = await Promise.all(Object.keys(steps).map(async (name) => ({ name, status: (await summary(name)).status, rows: await rows(name) })));
                throw new Error(`${String(error)}\n${JSON.stringify({ asked: await asked(), states }, undefined, 1)}\n${await inside("tail -n 60 /history/logs/daemon.log")}`, { cause: error });
            }),
        // A cut turn that is to run again is no turn's run in between.
        over: (names) => until(async () => (await Promise.all(names.map(summary))).every(({ run, status }) => run === undefined && status !== "interrupted") || undefined, `every turn over (${names.join(", ")})`, 60_000),
        record: (name) => `$(grep -l ${idOf(name)} /run/intentic/held/*.json)`,
        daemon: () => inside(DAEMON),
        nextDaemon,
        logs: async () => (await promisify(execFile)("docker", ["logs", container.getId()], { maxBuffer: 64 * 1024 * 1024 })).stdout,
        stop: () => container.stop().catch(() => undefined),
    };
};

/** Has the daemon end by `signal` and another take its place, with `alone` done in between. */
export const without = async (box: HeldBox, signal: "KILL" | "HUP", alone: () => Promise<void>): Promise<void> => {
    // The next daemon is stopped as it starts, so the turns are alone for as long as they need.
    const dying = await box.daemon();
    await box.inside(`kill -${signal} ${dying}`);
    const next = await until(async () => {
        const pid = await box.daemon();
        return pid === "" || pid === dying ? undefined : pid;
    }, "the next daemon's process");
    await box.inside(`kill -STOP ${next}`);
    await alone();
    await box.inside(`kill -CONT ${next}`);
    await box.nextDaemon(dying);
};

/** Nothing is left of any held turn: no holder, no record, no log. OpenCode's one server is no turn's, and waits for the next. */
export const nothingHeld = ({ inside }: HeldBox): Promise<true> =>
    until(
        async () => (await inside("pgrep -af '^[^ ]*intentic-run-holder' | grep -v /held/opencode/; ls /run/intentic/held | grep -v '^opencode$'; ls -d /history/conversations/*/held-* /history/conversations/*/running-* 2>/dev/null || true")) === "" || undefined,
        "nothing left of the held turns",
    );
