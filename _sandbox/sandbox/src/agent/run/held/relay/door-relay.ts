import { fileURLToPath } from "node:url";
import { within } from "@intentic/base/async";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { workloadStamp } from "../../../../seams/workload-stamp.js";
import { identityOf, killIdentity } from "../../../../sessions/held-files.js";
import { spawnAs, type Workload } from "../../../../workload/workload-class.js";
import type { AgentTool } from "../../../tools/agent-tools.js";
import { TURN_MOUNT_BASE } from "../../../tools/turn-mounts.js";

// The daemon's side of what a held agent reaches its door through (door-relay-server.ts): starting one, and handing the
// agent its address in place of the daemon's.

/** A running one, and where it answers in place of the daemon's own address. */
export type DoorRelay = ProcessIdentity & { readonly origin: string };

const START_MS = 15_000;

// Where the daemon's own door serves the tool (turn-mounts.ts createTurnMounts); undefined for any other server.
const addressOf = ({ url }: AgentTool): URL | undefined => {
    const at = URL.parse(url);
    return at?.hostname === "127.0.0.1" && at.pathname.startsWith(`${TURN_MOUNT_BASE}/`) ? at : undefined;
};

/** Where the daemon's door answers these tools; undefined for a turn that mounts nothing there. */
export const doorOrigin = (tools: readonly AgentTool[]): string | undefined => {
    for (const tool of tools) {
        const origin = addressOf(tool)?.origin;
        if (origin !== undefined) {
            return origin;
        }
    }
    return undefined;
};

/** The same tools, reached through a relay at `origin` where the daemon's door serves them. */
export const throughRelay = (tools: readonly AgentTool[], origin: string): AgentTool[] =>
    tools.map((tool) => {
        const at = addressOf(tool);
        return at === undefined ? tool : { ...tool, url: `${origin}${at.pathname}${at.search}` };
    });

// Beside this file, .ts from a checkout and .js from a build, as the daemon itself runs (cursor-host.ts runtimeCommand).
const FROM_SOURCE = import.meta.url.endsWith(".ts");
const PROGRAM = [...(FROM_SOURCE ? ["--conditions=@intentic/src"] : []), fileURLToPath(new URL(FROM_SOURCE ? "./door-relay-main.ts" : "./door-relay-main.js", import.meta.url))];

/** Starts one before the door at `daemon`, in a session of its own as a holder is (holder-client.ts), so it stays when the daemon goes. */
export const startDoorRelay = async (daemon: string, owner: string, workload: Workload): Promise<DoorRelay> => {
    const child = spawnAs(workload, process.execPath, [...PROGRAM, daemon], {
        env: { ...process.env, ...workloadStamp(owner) },
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
    });
    let words = "";
    const ready = new Promise<string>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => reject(new Error(`it ended at its start (${String(code ?? signal)})`)));
        child.stdout!.on("data", (chunk: Buffer) => {
            words += chunk.toString("utf8");
            const port = /^ready (\d+)\n/u.exec(words)?.[1];
            if (port !== undefined) {
                resolve(port);
            }
        });
    });
    const started = child.pid === undefined ? undefined : identityOf(child.pid);
    try {
        const port = await within(ready, START_MS, undefined);
        if (port === undefined || started === undefined) {
            throw new Error("it did not say it was ready");
        }
        return { ...started, origin: `http://127.0.0.1:${port}` };
    } catch (error) {
        killIdentity(started);
        throw error;
    } finally {
        // It says nothing more, and must not keep this daemon's loop alive.
        child.stdout?.destroy();
        child.unref();
    }
};
