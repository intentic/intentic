import { parseJsonWith } from "@intentic/base/json";
import type { LocalTaskHandoff } from "../../../app/environments/localHost";
import { TASK_QUERY } from "../../../app/environments/localHost";
import type { RouteLocationNormalized, RouteLocationRaw } from "vue-router";
import { z } from "zod";
import { fromBase64Url } from "./localHandoff";

const SENT_KEY = `intentic.firstTask.sent`;

const HandoffSchema = z.object({
    v: z.literal(1),
    id: z.string().min(1).max(64),
    text: z.string().min(1).max(20_000),
});

/** The handoff a `?task=` value carries, or undefined for one that does not decode or validate. */
const parseTaskHandoff = (raw: string): LocalTaskHandoff | undefined => {
    const text = fromBase64Url(raw);
    return text === undefined ? undefined : parseJsonWith(text, HandoffSchema);
};

// A browser that refuses storage (a SecurityError, a DOMException) has none; anything else is thrown.
const storage = (): Storage | undefined => {
    try {
        return localStorage;
    } catch (error) {
        if (error instanceof DOMException) {
            return undefined;
        }
        throw error;
    }
};

// Without storage nothing was remembered, so the task counts as not sent: this page load sends it once.
const taskAlreadySent = (id: string): boolean => {
    const raw = storage()?.getItem(SENT_KEY);
    if (raw === null || raw === undefined) {
        return false;
    }
    return parseJsonWith(raw, z.array(z.string()))?.includes(id) === true;
};

export const rememberTaskSent = (id: string): void => {
    try {
        const store = storage();
        if (store === undefined) {
            return;
        }
        const kept = parseJsonWith(store.getItem(SENT_KEY) ?? `[]`, z.array(z.string())) ?? [];
        if (!kept.includes(id)) {
            kept.push(id);
        }
        store.setItem(SENT_KEY, JSON.stringify(kept.slice(-32)));
    } catch {
        // allow(silent-catch): a browser that refuses storage still sends once per load.
    }
};

let kept: LocalTaskHandoff | undefined;

/**
 * Router half: a `task` query is kept and the navigation replayed without it. Inert in a local window.
 */
export const receiveTaskHandoff = (
    to: Pick<RouteLocationNormalized, `path` | `query` | `hash`>,
    localWindow: boolean,
    // The router's own reading of where the window is now: chat sits below the router and cannot import it.
    currentPath: () => string,
): true | RouteLocationRaw => {
    if (localWindow) {
        return true;
    }
    const raw = to.query[TASK_QUERY];
    if (raw === undefined) {
        return true;
    }
    const value = Array.isArray(raw) ? raw[0] : raw;
    const handoff = value === null || value === undefined ? undefined : parseTaskHandoff(value);
    if (handoff !== undefined && !taskAlreadySent(handoff.id)) {
        kept = handoff;
        void import(`./localTaskArrival`).then(({ startLocalTask }) => startLocalTask(currentPath));
    }
    const { [TASK_QUERY]: _taken, ...query } = to.query;
    return { path: to.path, query, hash: to.hash, replace: true };
};

/** Takes the kept handoff for this navigation, if any. */
export const takeTaskHandoff = (): LocalTaskHandoff | undefined => {
    const handoff = kept;
    kept = undefined;
    return handoff;
};
