import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Agent, request } from "node:http";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { StackRestartSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { z } from "zod";
import { pipePath } from "../../../engine-env.js";
import { currentContextOf, userDockerDir } from "./stack-state.js";

/* DOCKER'S ENGINE ASKED OVER ITS OWN SOCKET (2026-12-29), for the reads the boards poll. A list of the stacks was three
   runs of the docker CLI (`compose ls`, `ps`, `inspect`) and the machine's disks a fourth, some 3,700 times each in twelve
   hours, and every run starts a process, and for compose a plugin beside it, to print what the engine answers in a few
   milliseconds. Only reads, and only where the CLI would dial a socket or a pipe itself: any other endpoint (TCP, ssh), an
   engine that refuses or an answer that does not read is `undefined` here, and the caller runs the CLI as it always did.

   WHAT THE ENGINE SAYS OF ITS CONTAINERS IS LISTENED TO (`/events`) while they are being read, so what is held of them
   (stacks.ts's listing, and each container's inspect here) goes the moment one starts, stops or is replaced. */

// A listing whose socket hangs still has the CLI's two runs to make (stacks.ts READ_TIMEOUT_MS each) in the minute the
// daemon waits.
const ENGINE_TIMEOUT_MS = 8_000;
// How long a socket that failed is left to the CLI before it is tried again.
const REST_MS = 60_000;
// How long the events are listened to after the last read: with no board open there is nobody to keep a listing for.
const WATCH_IDLE_MS = 2 * 60_000;
const INSPECTS_AT_ONCE = 8;

const DEFAULT_SOCKET = "/var/run/docker.sock";
const DEFAULT_PIPE = "\\\\.\\pipe\\docker_engine";

const ContextSchema = z.object({ Endpoints: z.object({ docker: z.object({ Host: z.string() }) }) });

const socketOf = (host: string): string | undefined => (host.startsWith("unix://") ? host.slice("unix://".length) : pipePath(host));

/** The socket or pipe the docker CLI would dial, by its own order (DOCKER_HOST, DOCKER_CONTEXT, the config's context, the
 *  platform's default), or undefined where that is neither. Read per ask: the engine this agent uses may move
 *  (engine-env.ts), and so may the person's context. */
export const engineSocket = async (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<string | undefined> => {
    const host = env["DOCKER_HOST"] ?? "";
    if (host !== "") {
        return socketOf(host);
    }
    const dir = env["DOCKER_CONFIG"] ?? userDockerDir();
    const named = env["DOCKER_CONTEXT"] ?? "";
    const context = named === "" ? await currentContextOf(dir) : named;
    if (context === undefined || context === "default") {
        return platform === "win32" ? DEFAULT_PIPE : DEFAULT_SOCKET;
    }
    const meta = join(dir, "contexts", "meta", createHash("sha256").update(context, "utf8").digest("hex"), "meta.json");
    const text = await readFile(meta, "utf8").catch(undefinedIfMissing);
    const said = text === undefined ? undefined : parseJsonWith(text, ContextSchema);
    return said === undefined ? undefined : socketOf(said.Endpoints.docker.Host);
};

const PortSchema = z.object({ IP: z.string().optional(), PrivatePort: z.number(), PublicPort: z.number().optional(), Type: z.string().catch("tcp") });
const ContainerSchema = z.object({
    Id: z.string(),
    Names: z.array(z.string()).nullish(),
    Image: z.string().catch(""),
    State: z.string().catch(""),
    Status: z.string().catch(""),
    Labels: z.record(z.string(), z.string()).nullish(),
    Ports: z.array(PortSchema).nullish(),
});
export type EnginePort = z.infer<typeof PortSchema>;
export type EngineContainer = z.infer<typeof ContainerSchema>;

export interface EngineInspect {
    readonly id: string;
    readonly restart?: z.infer<typeof StackRestartSchema> | undefined;
    readonly exitCode: number;
    readonly startedAt: string;
    readonly finishedAt: string;
}
const InspectSchema = z
    .object({
        Id: z.string(),
        HostConfig: z.object({ RestartPolicy: z.object({ Name: StackRestartSchema.optional().catch(undefined) }).optional() }).optional(),
        State: z.object({ ExitCode: z.number(), StartedAt: z.string(), FinishedAt: z.string() }),
    })
    .transform(
        ({ Id, HostConfig, State }): EngineInspect => ({
            id: Id,
            restart: HostConfig?.RestartPolicy?.Name,
            exitCode: State.ExitCode,
            startedAt: State.StartedAt,
            finishedAt: State.FinishedAt,
        }),
    );

const InfoSchema = z.object({
    DockerRootDir: z.string().optional(),
    MemTotal: z.number().optional(),
    NCPU: z.number().optional(),
    OperatingSystem: z.string().optional(),
    KernelVersion: z.string().optional(),
    Runtimes: z.record(z.string(), z.unknown()).optional(),
    DiscoveredDevices: z.array(z.object({ Source: z.string().optional(), ID: z.string().optional() })).nullable().optional(),
});
export type EngineSystemInfo = z.infer<typeof InfoSchema>;

const CONTAINERS_PATH = `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: ["com.docker.compose.project"] }))}`;
// By name, since a healthcheck is an `exec_create`, an `exec_start` and an `exec_die` each time it runs, and changes
// nothing until its verdict does (`health_status`).
const EVENTS_PATH = `/events?filters=${encodeURIComponent(
    JSON.stringify({
        type: ["container"],
        event: ["create", "start", "restart", "stop", "kill", "die", "oom", "pause", "unpause", "destroy", "rename", "update", "health_status"],
    }),
)}`;

export interface DockerEngine {
    // Each is undefined where the engine is not to be asked this way, or did not answer: the CLI's turn.
    readonly containers: () => Promise<readonly EngineContainer[] | undefined>;
    // One gone since it was listed is left out.
    readonly inspected: (ids: readonly string[]) => Promise<readonly EngineInspect[] | undefined>;
    readonly info: () => Promise<EngineSystemInfo | undefined>;
    readonly rootDir: () => Promise<string | undefined>;
    readonly close: () => void;
}

export interface DockerEngineOptions {
    // The engine's containers changed, or it is no longer known whether they did.
    readonly changed: () => void;
    readonly socket?: () => Promise<string | undefined>;
    readonly now?: () => number;
}

interface Watch {
    readonly at: string;
    live: boolean;
    readonly stop: () => void;
}

export const createDockerEngine = ({ changed, socket = engineSocket, now = Date.now }: DockerEngineOptions): DockerEngine => {
    const agent = new Agent({ maxSockets: INSPECTS_AT_ONCE });
    // Sockets left to the CLI until a moment: one that failed a read, and one that would not say its events.
    const resting = new Map<string, number>();
    const unwatched = new Map<string, number>();
    const rests = (until: ReadonlyMap<string, number>, at: string): boolean => now() < (until.get(at) ?? 0);

    // What each container's inspect said, held only while the events would say it changed.
    const inspects = new Map<string, EngineInspect>();
    let changes = 0;
    const moved = (): void => {
        changes += 1;
        inspects.clear();
        changed();
    };

    let watch: Watch | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const unwatch = (): void => {
        const last = watch;
        watch = undefined;
        clearTimeout(idle);
        if (last !== undefined) {
            last.stop();
            moved();
        }
    };

    const listenTo = (at: string): Watch => {
        // a connection of its own, or it would hold one of the inspects' for good
        const asked = request({ socketPath: at, path: EVENTS_PATH, agent: false, headers: { host: "docker" } });
        const heard: Watch = { at, live: false, stop: () => void asked.destroy() };
        const over = (): void => {
            if (!heard.live) {
                unwatched.set(at, now() + REST_MS);
            }
            if (watch === heard) {
                unwatch();
            }
        };
        asked.on("response", (response) => {
            if (response.statusCode !== 200) {
                asked.destroy();
                over();
                return;
            }
            heard.live = true;
            response.on("data", moved);
            response.on("error", over);
            response.on("close", over);
        });
        asked.on("socket", (connection) => void connection.unref());
        asked.on("error", over);
        asked.end();
        return heard;
    };

    const keepWatch = (at: string): void => {
        if (watch?.at !== at) {
            unwatch();
            watch = rests(unwatched, at) ? undefined : listenTo(at);
        }
        clearTimeout(idle);
        if (watch !== undefined) {
            idle = setTimeout(unwatch, WATCH_IDLE_MS);
            idle.unref();
        }
    };

    const get = async <T>(at: string, path: string, schema: z.ZodType<T>): Promise<T | "gone"> => {
        const { status, text } = await new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
            const asked = request({ socketPath: at, path, agent, headers: { host: "docker" }, signal: AbortSignal.timeout(ENGINE_TIMEOUT_MS) }, (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
                response.on("error", reject);
            });
            asked.on("error", reject);
            asked.end();
        });
        if (status === 404) {
            return "gone";
        }
        const value = status === 200 ? parseJsonWith(text, schema) : undefined;
        if (value === undefined) {
            throw new Error(`docker's engine answered ${path} with ${status}: ${text.slice(0, 300)}`);
        }
        return value;
    };

    const asking = async <T>(ask: (at: string) => Promise<T>): Promise<T | undefined> => {
        // a docker config that cannot be read is the CLI's to complain of
        const at = await socket().catch(() => undefined);
        if (at === undefined || rests(resting, at)) {
            return undefined;
        }
        try {
            return await ask(at);
        } catch {
            // Whatever it was, the CLI runs next and says it in docker's own words.
            resting.set(at, now() + REST_MS);
            if (watch?.at === at) {
                unwatch();
            }
            return undefined;
        }
    };

    return {
        containers: async () => {
            const listed = await asking(async (at) => {
                keepWatch(at);
                return await get(at, CONTAINERS_PATH, z.array(ContainerSchema));
            });
            return listed === "gone" ? undefined : listed;
        },
        inspected: async (ids) =>
            await asking(async (at) => {
                const before = changes;
                const heard = watch;
                const listening = (): boolean => heard !== undefined && heard.at === at && heard.live && watch === heard;
                const wasListening = listening();
                const found = await Promise.all(ids.map(async (id) => inspects.get(id) ?? (await get(at, `/containers/${encodeURIComponent(id)}/json`, InspectSchema))));
                const read = found.filter((one) => one !== "gone");
                if (wasListening && listening() && changes === before) {
                    for (const one of read) {
                        inspects.set(one.id, one);
                    }
                }
                return read;
            }),
        info: async () => {
            const read = await asking(async (at) => await get(at, "/info", InfoSchema));
            return read === undefined || read === "gone" ? undefined : read;
        },
        rootDir: async () => {
            const info = await asking(async (at) => await get(at, "/info", InfoSchema));
            return info === undefined || info === "gone" || info.DockerRootDir === undefined || info.DockerRootDir === "" ? undefined : info.DockerRootDir;
        },
        close: unwatch,
    };
};
