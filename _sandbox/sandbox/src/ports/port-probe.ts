import http from "node:http";
import https from "node:https";
import { lastKnown } from "@intentic/base/held";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import type { LoopbackHost } from "./port-scan.js";

// Whether anything answers on a port, and in which scheme; a plaintext check alone would misread an https-only dev
// server as down.

export type PortScheme = "http" | "https";

// One deadline per dial, held on a timer rather than on the socket: a socket that accepts and never speaks leaves
// the request's own timeout unarmed, and the panel list asking must never wait on it.
const PROBE_TIMEOUT_MS = 1_500;

// Whether `scheme` answers at all; any HTTP status counts, since a watch server is up before it has routes. TLS
// verification is off for self-signed dev certs.
export const answers = (scheme: PortScheme, port: number, host: LoopbackHost = "127.0.0.1"): Promise<boolean> =>
    new Promise((resolve) => {
        const request = (scheme === "https" ? https : http).request(
            { host, port, method: "GET", path: "/", rejectUnauthorized: false },
            (response) => {
                response.resume();
                clearTimeout(deadline);
                resolve(true);
            },
        );
        const deadline = setTimeout(() => {
            request.destroy();
            resolve(false);
        }, PROBE_TIMEOUT_MS);
        request.on("error", () => {
            clearTimeout(deadline);
            resolve(false);
        });
        request.end();
    });

// The listener's scheme, or undefined for no listener, a booting server, or WebSocket-only; http and https probes
// refuse each other's protocol cleanly.
export const detectScheme = async (port: number, host: LoopbackHost = "127.0.0.1"): Promise<PortScheme | undefined> => {
    if (await answers("http", port, host)) {
        return "http";
    }
    return (await answers("https", port, host)) ? "https" : undefined;
};

/* A READ NEVER WAITS ON SOMEBODY ELSE'S SERVER (2026-12-26). A port that accepts and says nothing costs both deadlines,
   three seconds, and its silence was kept for five: every panels list more than five seconds after the last waited those
   three again, however idle the machine. A polled list now draws what each port last said and a dial goes out behind it;
   one that hears something else is said as a change of the panels, whose readers ask again. A port never dialled is waited
   for only as long as a server that is up takes to answer. A gesture (a forward) always dials, since a restart may have
   changed the scheme. */
const SCHEME_REFRESH_MS = 30_000;
// Sooner for a silent one, which may only be booting.
const SILENT_REFRESH_MS = 5_000;
const FIRST_DIAL_WAIT_MS = 300;
// Ports are ephemeral: past this, whatever answers there now is as likely another server.
const FORGET_MS = 10 * 60_000;

const schemes = lastKnown<string, PortScheme | undefined>({
    refreshMs: (scheme) => (scheme === undefined ? SILENT_REFRESH_MS : SCHEME_REFRESH_MS),
    firstWaitMs: FIRST_DIAL_WAIT_MS,
    forgetMs: FORGET_MS,
    changed: () => publishRuntimeChange("panels"),
});

export const cachedScheme = (port: number, host: LoopbackHost = "127.0.0.1", socket?: string): Promise<PortScheme | undefined> =>
    schemes.get(`${host}:${port}:${socket ?? ""}`, () => detectScheme(port, host));
