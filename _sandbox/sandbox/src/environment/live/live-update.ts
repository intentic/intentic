import { readFile } from "node:fs/promises";
import { LIVE_UPDATE_PATH, LiveUpdateSchema } from "@intentic/sandbox-contract/schemas/environment";

/* A RELEASE PUT INTO THIS CONTAINER WITHOUT RECREATING IT (`ic sandbox update`, when the release changes only Intentic's
own code, the image's per-commit stage). ic replaces those trees in the running container, restarts this daemon onto
them and writes the marker (LIVE_UPDATE_PATH) as the last step of putting them in place.

A container's environment is fixed for its life, so the run-line values the update moves are in the marker instead: the
rollback target (SANDBOX_PREVIOUS_IMAGE), the base's registry digest (SANDBOX_BASE_DIGEST) and the release channel
(SANDBOX_CHANNEL, which a sandbox `connect` set up has unset until its first update). They are put into this
process's environment before the config is read, so everything after sees them as if the container had been created with
them. Nothing else is taken from the marker, whatever it holds.

Believed only once the switch-over finished (`done`) and every value it says it moved from (`was`) is the one this
process was started with: a marker carried in from elsewhere (an image committed from such a container) describes another
container. The container being recreated takes the marker with it, and the run line then gives the values again. */

const MOVED = ["SANDBOX_PREVIOUS_IMAGE", "SANDBOX_BASE_DIGEST", "SANDBOX_CHANNEL"] as const;

/** The values the marker moves, believed: empty when there is none, it does not parse, it is not done, or it moved them from other values. Pure. */
export const liveUpdateEnvOf = (text: string | undefined, env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
    if (text === undefined || text.trim() === "") {
        return {};
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        // allow(silent-catch): a marker cut short is no marker; the run line's values stand.
        return {};
    }
    const parsed = LiveUpdateSchema.safeParse(raw);
    if (!parsed.success || parsed.data.state !== "done") {
        return {};
    }
    const { env: moved, was } = parsed.data;
    const named = MOVED.flatMap((name) => {
        const value = moved[name];
        return value === undefined ? [] : [[name, value] as const];
    });
    if (named.some(([name]) => !(name in was) || (was[name] ?? undefined) !== env[name])) {
        return {};
    }
    return Object.fromEntries(named);
};

/** Puts the values a live update moved into `env` (this process's, by default), and says which it put. */
export const adoptLiveUpdate = async (env: Record<string, string | undefined> = process.env, path: string = LIVE_UPDATE_PATH): Promise<Record<string, string>> => {
    let text: string | undefined;
    try {
        text = await readFile(path, "utf8");
    } catch {
        // allow(silent-catch): no marker is the usual case, every container no live update touched.
        return {};
    }
    const moved = liveUpdateEnvOf(text, env);
    Object.assign(env, moved);
    return moved;
};
