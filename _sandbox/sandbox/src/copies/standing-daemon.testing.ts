import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import pino from "pino";
import { createApp } from "../app.js";
import { createServices, type Services, servicesTeardown } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { NO_LOG_FILES } from "../logger.js";
import { until } from "./engine/engine.testing.js";

// A WHOLE DAEMON ON A PORT, for suites that copy between two of them: the real composition over temp volumes and the real
// app, every kind registered, reached by the other over HTTP. Integration suites (copies.testing.ts) and the real editor's
// (two-daemons.testing.ts) only.

export interface StandingDaemon {
    readonly url: string;
    readonly workspace: string;
    readonly history: string;
    readonly services: Services;
    readonly app: ReturnType<typeof createApp>;
    readonly close: () => Promise<void>;
}

/** `connectToken`: the one its row on a platform carries, where a real editor is to open it. */
export const standingDaemon = async (name: string, connectToken = ""): Promise<StandingDaemon> => {
    const root = mkdtempSync(join(tmpdir(), `copies-${name}-`));
    const [workspace, history] = [join(root, "work"), join(root, "history")];
    mkdirSync(workspace);
    mkdirSync(history);
    let answer: (request: Request) => Response | Promise<Response> = () => new Response("starting", { status: 503 });
    const server = serve({ fetch: (request) => answer(request), port: 0, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    // SAFETY: a server listening on a TCP port answers its address as AddressInfo.
    const { port } = server.address() as AddressInfo;
    const services = createServices(
        {
            ...testConfig,
            workspaceRoot: workspace,
            historyRoot: history,
            s2sPrivateHosts: true,
            connectToken,
            sandbox: { ...testConfig.sandbox, name, publicUrl: `http://127.0.0.1:${port}`, allowUnauthenticated: true },
        },
        pino({ level: "silent" }),
        NO_LOG_FILES,
    );
    await services.agents.init();
    const app = createApp(services);
    answer = app.fetch;
    return {
        url: `http://127.0.0.1:${port}`,
        workspace,
        history,
        services,
        app,
        close: async () => {
            for (const stop of servicesTeardown(services)) {
                await stop();
            }
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
                if ("closeAllConnections" in server) {
                    server.closeAllConnections();
                }
            });
            // Until it stays away: a store that was still writing as the daemon closed makes its folder anew.
            let away = 0;
            await until(async () => {
                away = existsSync(root) ? 0 : away + 1;
                rmSync(root, { recursive: true, force: true });
                return away > 2;
            });
        },
    };
};
