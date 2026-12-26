import { unstubbed } from "@intentic/testing";
import { type BackendCaller, backendCall, posting } from "./backendCall";

// Which door answers a call: this extension's backend, or the route a daemon from before it still carries.

// A door answers, refuses with an HTTP status, or never sends the call (an undeclared route), which carries no status.
type Door = "ok" | "unsent" | 403 | 404 | 409 | 500 | 503;

const knock = (door: "backend" | "daemon", says: Door): Promise<string> => {
    if (says === "ok") {
        return Promise.resolve(`${door} answers`);
    }
    return Promise.reject(Object.assign(new Error(`${door} ${says}`), says === "unsent" ? {} : { status: says }));
};

const call = async (available: boolean | undefined, backend: Door, daemon: Door): Promise<{ said: string; asked: string[] }> => {
    const asked: string[] = [];
    const door = (name: "backend" | "daemon", says: Door) => ({
        json: async <T>(path: string, init?: RequestInit): Promise<T> => {
            asked.push(`${name} ${init?.method} ${path} ${String(init?.body)}`);
            // SAFETY: the test's word stands in for whatever the route would have answered.
            return (await knock(name, says)) as T;
        },
    });
    const api: BackendCaller = {
        backend: unstubbed<BackendCaller["backend"]>("backend", { available, ...door("backend", backend) }),
        sandbox: unstubbed<BackendCaller["sandbox"]>("sandbox", door("daemon", daemon)),
    };
    const press = posting({ repo: "web", runId: 41 });
    const said = await backendCall<string>(api, "fix", () => api.sandbox.json("/ci/fix", press), press).catch((error: Error) => error.message);
    return { said, asked };
};

const PRESS = `{"repo":"web","runId":41}`;
const BACKEND = `backend POST fix ${PRESS}`;
const DAEMON = `daemon POST /ci/fix ${PRESS}`;

// `available` is the installed manifest's word on whether there is a backend; undefined on a host that predates it.
it.each<[string, boolean | undefined, Door, Door, string, string[]]>([
    ["a backend that is there", undefined, "ok", "ok", "backend answers", [BACKEND]],
    ["no backend for the extension", undefined, 404, "ok", "daemon answers", [BACKEND, DAEMON]],
    ["a backend that is not up", undefined, 503, "ok", "daemon answers", [BACKEND, DAEMON]],
    ["an older daemon's own refusal", undefined, 404, 403, "daemon 403", [BACKEND, DAEMON]],
    ["a daemon that carries neither", undefined, 404, "unsent", "backend 404", [BACKEND, DAEMON]],
    ["a backend that failed otherwise", undefined, 500, "ok", "backend 500", [BACKEND]],
    ["an installed backend's own 404", true, 404, "ok", "backend 404", [BACKEND]],
    ["a manifest with no backend", false, "ok", "ok", "daemon answers", [DAEMON]],
    // 2026-11-26: every Fix came back 404 from the route a daemon rebuilt with the backend had dropped.
    ["a daemon rebuilt with the backend since", false, "ok", 404, "backend answers", [DAEMON, BACKEND]],
    ["a rebuilt daemon's backend refusing", false, 409, 404, "backend 409", [DAEMON, BACKEND]],
    ["an old route's 404 with no backend behind it", false, 404, 404, "daemon 404", [DAEMON, BACKEND]],
    ["an old route's 404 with a backend not up", false, 503, 404, "daemon 404", [DAEMON, BACKEND]],
    ["an old route's refusal", false, "ok", 403, "daemon 403", [DAEMON]],
])("%s", async (_, available, backend, daemon, said, asked) => {
    expect(await call(available, backend, daemon)).toEqual({ said, asked });
});
