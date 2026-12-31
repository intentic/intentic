import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";
import type { Readable, Writable } from "node:stream";
import type { DuplexTransport } from "@muse-code/sdk";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { namespaceTargetOf, type NamespaceEntryReference, nsenterArgv } from "../../workload/namespace-entry.js";
import { spawnAs, type Workload } from "../../workload/workload-class.js";
import { stopTree } from "../../workload/process-group.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import type { z } from "zod";
import { opt } from "../../opt.js";
import { type OutputTail, outputTail } from "../stdio/child-output.js";
import { pastOf } from "./muse-held.js";
import { InitializeAnswerSchema, type MuseNotification, type MuseParams } from "./muse-wire.js";

// One `muse serve` process speaking the Muse Session Protocol over its stdio, and the little of it the loop reads. The
// SDK's `Connection` does the framing, the command ids and the typed errors; the process itself is spawned here rather
// than by the SDK's own spawner, because a turn's host has to be born inside the turn's mount namespace (nsenter) and
// ranked for the OOM killer like every other agent runtime (spawnAs), and the SDK's spawner takes neither.

// The SDK, loaded by the first Muse turn rather than with the daemon: 11 MB of resident memory that a sandbox never
// running Muse Code carried for nothing (2026-11-29, a fresh Node importing it). Through require, which loads the ES
// module whole and synchronously and hands back the one instance `import` would, so a suite's MspError is this one's.
// SAFETY: require returns the package's module namespace, the same value a static import of it is typed as.
const museSdk = (): typeof import("@muse-code/sdk") => createRequire(import.meta.url)("@muse-code/sdk") as typeof import("@muse-code/sdk");

// Where the host is born: the pid holding the turn's mount namespace, and the workspace root as it sees it. Absent
// means spawned plainly.
interface MuseNamespace {
    readonly pid: number;
    readonly cwd: string;
    readonly namespace?: NamespaceEntryReference;
}

export interface MuseLaunch {
    readonly binary: string;
    // Everything after `serve`.
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly namespace?: MuseNamespace;
    readonly spawnDepth?: number;
    // What holds the turn's host outside the daemon, where one does (agent/run/held).
    readonly held?: HeldRun;
}

export interface MuseHost {
    // A query: no command id, no durable record (model/list, permissionProfile/list).
    // Each answer is parsed against the schema the caller names for the method it asked (muse-wire.ts).
    readonly request: <S extends z.ZodType>(method: string, params: MuseParams, answer: S) => Promise<z.infer<S>>;
    // A command: the connection mints its idempotency id (session/start, turn/start, approval/decide).
    readonly command: <S extends z.ZodType>(method: string, params: MuseParams, answer: S) => Promise<z.infer<S>>;
    // Every notification from now on, in arrival order.
    readonly listen: (listener: (notification: MuseNotification) => void) => void;
    // Settles once the process is gone: undefined after our own close, else the sentence saying how it ended.
    readonly exited: Promise<string | undefined>;
    readonly close: () => Promise<void>;
}

export type MuseHostOpener = (launch: MuseLaunch) => Promise<MuseHost>;

// Whatever a command threw, as errorMessage reads it.
type Thrown = Parameters<typeof errorMessage>[0];

// The protocol's own name for a failure, read before any sentence: `sessionNotFound`, `overloaded`, `commandRejected`.
export const mspErrorKind = (error: Thrown): string | undefined => (error instanceof museSdk().MspError ? error.kind : undefined);

// What the client tells the host about itself and asks of it. `sessionMcp` lets a session carry the turn's MCP servers;
// the experimental surface carries `session/setPermissionProfile`, which moves a planning session back out of read-only.
const MUSE_CLIENT = {
    clientInfo: { name: "intentic", version: "1" },
    capabilities: { experimentalApi: true, requestedCapabilities: ["sessionMcp"], userInputDialogs: true },
} as const;

// How long a host may take to drain after its input closes before it is stopped; Muse's own drain window is 30 s, but a
// turn that is over has nothing left worth waiting that long for.
const CLOSE_GRACE_MS = 3_000;
const KILL_GRACE_MS = 2_000;

// One turn's host as a process: a child of the daemon's, or one held outside it.
interface MuseChild {
    readonly stdin: Writable;
    readonly stdout: Readable;
    once(event: "error", listener: (error: Error) => void): unknown;
    once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

// The child's stdio as the SDK's transport: decoded text in, frames out, and the end of its input as the close.
const stdioTransport = (child: Pick<MuseChild, "stdin" | "stdout">): DuplexTransport => {
    child.stdout.setEncoding("utf8");
    return {
        incoming: {
            async *[Symbol.asyncIterator]() {
                for await (const chunk of child.stdout) {
                    yield String(chunk);
                }
            },
        },
        write: (chunk) =>
            new Promise<void>((resolve, reject) => {
                child.stdin.write(chunk, (error) => (error === null || error === undefined ? resolve() : reject(error)));
            }),
        close: () => {
            child.stdin.end();
        },
    };
};

const spawnHost = (launch: MuseLaunch, stderr: OutputTail): { readonly child: MuseChild; readonly stop: () => void } => {
    const args = ["serve", ...launch.args];
    // nsenter execs the host into the turn's anchor, staying a direct child; its cwd is the workspace as the turn sees it.
    const argv =
        launch.namespace === undefined
            ? { command: launch.binary, args }
            : nsenterArgv(namespaceTargetOf(launch.namespace), launch.namespace.cwd, launch.binary, args);
    const workload: Workload = { class: "agentRuntime", spawnDepth: launch.spawnDepth ?? 0 };
    const env = { ...launch.env };
    // Detached, so it leads a process group and its stop reaches what it started too.
    const started = (): ChildProcessWithoutNullStreams => spawnAs(workload, argv.command, argv.args, { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const held = launch.held?.spawn({ workload, ...argv, env, onStderr: stderr.append, dispose: async () => undefined, tree: true, direct: started });
    if (held !== undefined) {
        // SAFETY: a HeldProcess tells its exit as a child process does; its failure to start is one too.
        return { child: held as MuseChild, stop: () => void held.kill() };
    }
    const child = started();
    stderr.follow(child.stderr);
    return { child, stop: () => stopTree(child, KILL_GRACE_MS) };
};

export const openMuseHost: MuseHostOpener = async (launch) => {
    const { checkServedFingerprint, Connection } = museSdk();
    const stderr = outputTail(4_096);
    const { child, stop } = spawnHost(launch, stderr);
    let closing = false;
    const exited = new Promise<string | undefined>((resolve) => {
        child.once("error", (error) => {
            stderr.append(error.message);
            resolve(`Muse Code could not be started: ${error.message}`);
        });
        child.once("exit", (code, signal) => {
            const detail = stderr.text().trim();
            resolve(closing ? undefined : `Muse Code exited (${signal ?? code ?? "unknown"})${detail === "" ? "" : `: ${detail}`}`);
        });
    });
    const connection = new Connection(stdioTransport(child));
    const listeners = new Set<(notification: MuseNotification) => void>();
    connection.onNotification((notification) => {
        for (const listener of listeners) {
            listener(notification);
        }
    });
    // The presentation receipt: the decision itself travels as a command (approval/decide, userInput/answer).
    connection.onServerRequest(async () => ({}));
    const close = async (): Promise<void> => {
        if (closing) {
            return;
        }
        closing = true;
        // a connection already broken has nothing to flush; the exit wait and kill below still run.
        await connection.close().catch(() => undefined);
        const gone = await within(exited.then(() => true), CLOSE_GRACE_MS, false);
        // The whole group either way: a host that drained and exited can still leave what it started running.
        stop();
        if (!gone) {
            await within(exited, KILL_GRACE_MS, undefined);
        }
    };
    // A host an earlier daemon started knows what it was told by the ids it was told it under.
    const againUnder = pastOf(launch.held)?.commandIds();
    try {
        const answer = InitializeAnswerSchema.parse(
            await Promise.race([
                connection.request("initialize", { ...MUSE_CLIENT }),
                exited.then((reason) => {
                    throw new Error(reason ?? "Muse Code exited before it answered");
                }),
            ]),
        );
        // A host built from another protocol revision still serves this one's stable surface; the pinned SDK and the
        // blessed binary move together, so a mismatch is a skew worth keeping beside the stderr, not a refusal.
        if (checkServedFingerprint(answer.schema.fingerprint) !== undefined) {
            stderr.append(`\n[intentic] Muse Code served schema ${answer.schema.fingerprint}, not the one @muse-code/sdk was built against`);
        }
        connection.notify("initialized");
        await connection.flush();
        return {
            request: async (method, params, schema) => schema.parse(await connection.request(method, { ...params })),
            command: async (method, params, schema) => schema.parse(await connection.command(method, { ...params }, opt("commandId", againUnder?.(method)))),
            listen: (listener) => void listeners.add(listener),
            exited,
            close,
        };
    } catch (error) {
        await close();
        const detail = stderr.text().trim();
        throw new Error(`${errorMessage(error)}${detail === "" ? "" : `: ${detail}`}`, { cause: error });
    }
};
