import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_PROCESS_ENV } from "@intentic/sandbox-contract/extension-protocol";
import { listenerRouteUrl, type ListenerStatus } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { REDIRECTS_ENV } from "./testing-preload.js";

export { localOnly } from "./testing-preload.js";

// A connector's gateway as the sandbox runs it: its own process on a daemon served here, with the chat service answered
// on this machine. It covers what a test of one module cannot, the wiring in an extension's gateway.ts. Excluded from
// the build.

const PRELOAD = fileURLToPath(new URL("./testing-preload.ts", import.meta.url));

export interface GatewayRunOptions {
    readonly provider: string;
    // The extension's own gateway.ts.
    readonly entry: URL;
    // What its one card holds.
    readonly config: Readonly<Record<string, string>>;
    // Where the service's own addresses are answered instead, by origin.
    readonly redirects: Readonly<Record<string, string>>;
}

export interface GatewayRun {
    // What its card showed, each phase once until the next one; and every failure it told the owner.
    readonly phases: readonly string[];
    readonly failures: readonly string[];
    // The daemon's poke, as it sends one when something changed. Resolves once the gateway's connections match.
    readonly reconcile: () => Promise<void>;
    // The owner saving the card with this in it.
    readonly save: (config: Readonly<Record<string, string>>) => Promise<void>;
    // Ends it as the supervisor does, and answers its exit code.
    readonly stop: () => Promise<number>;
}

export const runGateway = async ({ provider, entry, redirects, ...given }: GatewayRunOptions): Promise<GatewayRun> => {
    let config = given.config;
    const phases: string[] = [];
    const failures: string[] = [];
    const daemon = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const { pathname } = new URL(request.url);
            if (pathname === listenerRouteUrl("state", provider)) {
                return Response.json({
                    automations: [{ id: "automation", enabled: true }],
                    connectors: [{ id: provider, config: { provider, ...config } }],
                });
            }
            if (pathname === listenerRouteUrl("status", provider)) {
                // SAFETY: the runtime's own post, typed by the contract where it is made (daemon.ts).
                const { connections } = (await request.json()) as ListenerStatus;
                const phase = connections[0]?.gateway;
                if (phase !== undefined && phase !== phases.at(-1)) {
                    phases.push(phase);
                }
                return Response.json({});
            }
            if (pathname === listenerRouteUrl("failure", provider)) {
                // SAFETY: as the status above.
                failures.push(((await request.json()) as { detail: string }).detail);
                return Response.json({});
            }
            return new Response("not in this daemon", { status: 404 });
        },
    });
    // A port nothing holds now, for the gateway to bind.
    const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const door = `http://127.0.0.1:${String(spare.port)}`;
    await spare.stop(true);
    const dir = await mkdtemp(join(tmpdir(), `${provider}-gateway-`));
    const child = Bun.spawn([process.execPath, "--conditions=@intentic/src", "--preload", PRELOAD, fileURLToPath(entry)], {
        env: {
            PATH: process.env["PATH"],
            PORT: new URL(door).port,
            [EXTENSION_PROCESS_ENV.daemon]: `http://127.0.0.1:${String(daemon.port)}`,
            [EXTENSION_PROCESS_ENV.token]: "extension-token",
            [EXTENSION_PROCESS_ENV.id]: `intentic.${provider}`,
            [EXTENSION_PROCESS_ENV.workspace]: dir,
            [EXTENSION_PROCESS_ENV.state]: dir,
            [EXTENSION_PROCESS_ENV.cache]: dir,
            [REDIRECTS_ENV]: JSON.stringify(redirects),
        },
        stdout: "ignore",
        stderr: "ignore",
    });
    const reconcile = async (): Promise<void> => {
        await fetch(`${door}/reconcile`, { method: "POST" });
    };
    return {
        phases,
        failures,
        reconcile,
        save: (next) => {
            config = next;
            return reconcile();
        },
        stop: async () => {
            child.kill("SIGTERM");
            const code = await child.exited;
            await daemon.stop(true);
            await rm(dir, { recursive: true, force: true });
            return code;
        },
    };
};
