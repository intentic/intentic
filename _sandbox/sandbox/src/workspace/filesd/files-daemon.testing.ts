import { appendFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { NETD_SOCKET_ENV, NODE_GENERATION_ENV, NODE_SOCKET_ENV } from "@intentic/sandbox-contract/netd-wire";
import type { Hono } from "hono";
import { createApp } from "../../app.js";
import type { AppEnv } from "../../app-env.js";
import { createAuthSlice } from "../../auth/auth-slice.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { fakeHistory } from "../../harness/route-fakes.testing.js";
import { inertAudit, services } from "../../harness/route-services.testing.js";
import { createLogger } from "../../logger.js";
import { connectNetd } from "../../netd/netd-link.js";
import { createWorkspaceSlice } from "../workspace-slice.js";
import { type FilesBeside, filesCarried, serveFilesBeside } from "./files-beside.js";

/* THE DAEMON AS FAR AS THE WORKSPACE'S FILES GO, for the rules both ways of serving them are held to
(files-rules.testing.ts): the real app, sign-ins, roster, tickets and file routes, over one folder and one history folder.
In a suite's own process as an app; run as a program, the daemon a real netd starts, stops and starts again. Not part of
the build. */

export const EDITOR_ORIGIN = "https://app.example.dev";

/** Files in the history folder a suite reads or leaves to say something to a daemon in another process. */
export const HEARD_WRITES = "user-writes";
export const RECORD_READS = "record-reads";
export const STAY_DOWN = "stay-down";

/** On every answer this daemon made itself, so a suite knows one filesd made. */
export const BY_THE_DAEMON = "x-test-daemon";

export const filesDaemon = (root: string, history: string): { readonly app: Hono<AppEnv>; readonly services: Services } => {
    const config = {
        ...testConfig,
        workspaceRoot: root,
        historyRoot: history,
        agentAuthDir: join(history, "auth"),
        connectToken: "a-connect-token",
        webOrigin: EDITOR_ORIGIN,
        google: { clientId: "nobody.apps.googleusercontent.com" },
    };
    const logger = createLogger(config);
    const { workspace, files, workspaceChildren } = createWorkspaceSlice({ config, logger });
    const made = services({
        config,
        ...createAuthSlice(config, root, logger),
        workspace,
        files,
        workspaceChildren,
        history: fakeHistory({ notifyUserWrite: () => appendFileSync(join(history, HEARD_WRITES), "w") }),
        audit: { ...inertAudit(), recordsReads: () => existsSync(join(history, RECORD_READS)) },
    });
    return { app: createApp(made), services: made };
};

// What bootstrap/netd-door.ts does of it, for files alone.
const serveBehindNetd = async (root: string, history: string): Promise<void> => {
    if (existsSync(join(history, STAY_DOWN))) {
        process.exit(1);
    }
    const { app, services: made } = filesDaemon(root, history);
    const httpPath = process.env[NODE_SOCKET_ENV] ?? "";
    let beside: FilesBeside | undefined;
    const link = await connectNetd({
        path: process.env[NETD_SOCKET_ENV] ?? "",
        answer: async (question) => {
            if (question.question !== "files") {
                throw new Error("not asked here");
            }
            return beside === undefined ? { answer: "files" } : beside.answer(question);
        },
        onTunnel: () => undefined,
        onFiles: (report) => beside?.heard(report),
        onClose: () => process.exit(0),
        onFault: () => undefined,
    });
    made.auth?.connections.onRevoke((member) => link.tell({ kind: "revoke", ...(member === undefined ? {} : { member }) }));
    const fetchApp = async (request: Request): Promise<Response> => {
        const answer = await app.fetch(request);
        answer.headers.set(BY_THE_DAEMON, "1");
        return answer;
    };
    const server = createAdaptorServer({ fetch: fetchApp, createServer });
    await rm(httpPath, { force: true });
    await new Promise<void>((resolve) => void server.listen(httpPath, resolve));
    link.tell({
        kind: "listen",
        config: {
            daemon: { host: "127.0.0.1", port: Number(process.env["FILES_TEST_PORT"]) },
            loopback: { host: "127.0.0.1", port: Number(process.env["FILES_TEST_LOOPBACK_PORT"]) },
            frameAncestors: [],
            previewProbePath: "/__probe",
        },
    });
    if (filesCarried()) {
        beside = serveFilesBeside(made, { tell: link.tell, fetchApp: (request) => app.fetch(request) });
    }
    link.tell({ kind: "hello", build: "test", pid: process.pid, generation: Number(process.env[NODE_GENERATION_ENV]) });
};

if (import.meta.main) {
    await serveBehindNetd(process.argv[2] ?? "", process.argv[3] ?? "");
}
