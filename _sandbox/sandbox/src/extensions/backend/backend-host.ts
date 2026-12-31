import { healthWithin } from "@intentic/extension-api/runtime";
import { tokenEquals } from "../../auth/token-equals.js";
import { answerExtension, json } from "./backend-answers.js";
import { activationKeyOf, BACKEND_HOST_HEADER, type BackendDeviceConfig, type BackendExtensionStatus, type BackendHostExtension, type BackendReload } from "./backend-host-config.js";
import { type LoadedExtension, loadOne, unload } from "./backend-load.js";

// The backend host's whole runtime as a pure function of its config; testable without a spawn.
// Runs in the child process: must not import the daemon's services, store, or logger; only stdout and /health talk
// back.
// Each extension loads in its own try/catch and is reported per id. An extension that hands back a `deactivate` can be
// let go of and loaded again in place (POST /reload), so a change to it alone leaves every other backend running; one
// that does not is only ever replaced by the host's own restart. On SIGTERM every activation is deactivated, under the
// deadline, before the host exits (drain).

export interface BackendHostApp {
    readonly fetch: (request: Request) => Promise<Response>;
    // Each extension's activation outcome, without asking any of them about their health.
    readonly statuses: readonly BackendExtensionStatus[];
    // Deactivates every activation, each under the deadline and all at once; the host exits after it.
    readonly drain: () => Promise<void>;
}

export const createBackendHostApp = async (config: BackendDeviceConfig): Promise<BackendHostApp> => {
    const loaded = new Map<string, LoadedExtension>();
    for (const extension of config.extensions) {
        loaded.set(extension.id, await loadOne(config, extension));
    }
    // Extensions being let go of or loaded again right now: their routes answer 503 rather than a stale or absent backend.
    const reloading = new Set<string>();
    // One reload at a time: a second waits for the first rather than interleaving with it.
    let reloads: Promise<unknown> = Promise.resolve();

    const statuses = (): BackendExtensionStatus[] => [...loaded.values()].map((each) => each.status);

    // Every running extension asked how it is, all at once, each under the health deadline. An `ok` with nothing to say
    // is the row's default and is left off it.
    const healthReport = async (): Promise<BackendExtensionStatus[]> =>
        Promise.all(
            [...loaded.values()].map(async (each) => {
                if (each.activation === undefined || each.status.state !== "running") {
                    return each.status;
                }
                const health = await healthWithin(each.activation);
                return health.state === "ok" && health.detail === undefined ? each.status : { ...each.status, health };
            }),
        );

    const reload = async (wanted: readonly BackendHostExtension[]): Promise<Response> => {
        const next = new Map(wanted.map((extension) => [extension.id, extension]));
        const leaving = [...loaded.values()].filter((each) => {
            const replacement = next.get(each.extension.id);
            return replacement === undefined || activationKeyOf(replacement) !== activationKeyOf(each.extension);
        });
        const held = leaving.filter((each) => each.status.reloadable !== true).map((each) => each.extension.id);
        if (held.length > 0) {
            return json({ error: `${held.join(", ")} cannot be replaced in place: it hands back no deactivate`, held }, 409);
        }
        const arriving = wanted.filter((extension) => !loaded.has(extension.id) || leaving.some((each) => each.extension.id === extension.id));
        for (const id of new Set([...leaving.map((each) => each.extension.id), ...arriving.map((extension) => extension.id)])) {
            reloading.add(id);
        }
        try {
            await Promise.all(
                leaving.map(async (each) => {
                    await unload(each);
                    loaded.delete(each.extension.id);
                }),
            );
            for (const extension of arriving) {
                loaded.set(extension.id, await loadOne(config, extension));
            }
        } finally {
            reloading.clear();
        }
        return json({ ok: true, extensions: statuses() }, 200);
    };

    // POST /reload: the set the host should run now, one reload at a time.
    const answerReload = async (request: Request): Promise<Response> => {
        // SAFETY: a JSON body or undefined, from the supervisor of this build (backend-supervisor.ts); its one field is
        // checked to be an array just below.
        // a body that is not JSON is answered as the 400 just below
        const body = (await request.json().catch(() => undefined)) as BackendReload | undefined;
        if (!Array.isArray(body?.extensions)) {
            return json({ error: "a reload carries { extensions }" }, 400);
        }
        const answer = reloads.then(() => reload(body.extensions));
        // the queue only orders the next reload behind this one; this one's caller gets its answer
        reloads = answer.catch(() => undefined);
        return answer;
    };

    // Where an extension's code answers: its loaded entry, or the refusal to answer instead.
    const loadedOr = (id: string): LoadedExtension | Response => {
        if (reloading.has(id)) {
            return json({ error: `the "${id}" backend is reloading` }, 503);
        }
        return loaded.get(id) ?? json({ error: `no backend for extension "${id}"` }, 404);
    };

    return {
        get statuses() {
            return statuses();
        },
        drain: async () => {
            await Promise.all([...loaded.values()].map(unload));
        },
        fetch: async (request) => {
            // Accepts only daemon-proxied requests: loopback is shared and credential checks live in the daemon's gate.
            // Compared in constant time, and an empty host token admits nobody.
            if (config.hostToken === "" || !tokenEquals(request.headers.get(BACKEND_HOST_HEADER) ?? "", config.hostToken)) {
                return json({ error: "unauthorized" }, 401);
            }
            const url = new URL(request.url);
            // Plain: whether the host answers, and each activation's outcome, which the readiness wait polls fast. `?deep`:
            // each backend's own health check too, under its deadline, which the supervisor's sweep asks for.
            if (request.method === "GET" && url.pathname === "/health") {
                return json({ ok: true, extensions: url.searchParams.has("deep") ? await healthReport() : statuses() }, 200);
            }
            if (request.method === "POST" && url.pathname === "/reload") {
                return answerReload(request);
            }
            return answerExtension(request, loadedOr);
        },
    };
};
