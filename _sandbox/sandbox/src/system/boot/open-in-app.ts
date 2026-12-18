import type { Context } from "hono";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { allowedOriginsOf } from "../../auth/browser-origins.js";
import type { Config } from "../../env.config.js";
import { EDITOR_COPY_PATH, editorCopyReady } from "../editor-copy/editor-copy.js";

// GET / (contract raw-routes.ts). A person who opens this sandbox's own address in a browser is sent to the app's /open
// on it, which probes it and opens it, through the platform when that answers and directly when it does not: the
// address is the one thing they may still hold when the platform has lost the rest (2026-10-02). Only a navigation is
// redirected; an API client keeps the 401 every unauthenticated request got here before.
// When the app itself does not answer (the platform down, 2026-12-18) and this image carries the editor's own copy, the
// navigation goes to that copy instead (system/editor-copy/editor-copy.ts): the app's /open would only fail in the browser.

// The two facts the redirect reads: which origins the app is served from, and this sandbox's public address.
export type OpenInAppConfig = Pick<Config, "webOrigin"> & { readonly sandbox: Pick<Config["sandbox"], "publicUrl"> };

// Where a navigation goes: the first origin this sandbox serves its app to. Undefined for anything but a navigation, or
// for a sandbox with no public address to name.
export const openInAppTarget = (config: OpenInAppConfig, accept: string | undefined): string | undefined => {
    const origin = allowedOriginsOf(config.webOrigin)[0];
    if (origin === undefined || config.sandbox.publicUrl === "" || accept?.includes("text/html") !== true) {
        return undefined;
    }
    return `${origin}/open?url=${encodeURIComponent(config.sandbox.publicUrl)}`;
};

// How long the app gets to answer, and how long its answer is believed: a person reloading the address meets the
// same verdict, and the app is asked at most twice a minute however many navigations arrive.
const APP_PROBE_TIMEOUT_MS = 2500;
const APP_PROBE_HELD_MS = 30_000;

// Whether the app answers at `origin`: anything below 500 does (a redirect, a sign-in page); a 5xx, the edge's 530
// for an origin that is down included, a timeout and a refused connection do not.
export const appAnswersAt = async (origin: string): Promise<boolean> => {
    try {
        const response = await fetch(new URL("/", origin), { redirect: "manual", headers: { accept: "text/html" }, signal: AbortSignal.timeout(APP_PROBE_TIMEOUT_MS) });
        await response.body?.cancel();
        return response.status < 500;
    } catch {
        // allow(silent-catch): an app that cannot be reached is the answer this asks for
        return false;
    }
};

// The app's answer, held for a while and asked once for every navigation waiting on it.
export interface AppProbe {
    readonly answers: (origin: string) => Promise<boolean>;
}

export const appProbe = (ask: (origin: string) => Promise<boolean> = appAnswersAt, now: () => number = Date.now): AppProbe => {
    let held: { readonly origin: string; readonly at: number; readonly answer: Promise<boolean> } | undefined;
    return {
        answers: (origin) => {
            const at = now();
            if (held === undefined || held.origin !== origin || at - held.at >= APP_PROBE_HELD_MS) {
                held = { origin, at, answer: ask(origin) };
            }
            return held.answer;
        },
    };
};

// What GET / reads besides the request: whether this image carries the copy, and whether the app answers.
export interface Landing {
    readonly copyReady: () => Promise<boolean>;
    readonly probe: AppProbe;
}

// Where a request to this sandbox's own address goes: the app's /open while the app answers, the editor's own copy
// when it does not and this image has one, and the app's /open anyway when it has none (no worse than before). A
// sandbox with no public address to hand the app opens its copy too. Undefined for anything but a navigation.
export const landingFor = async (config: OpenInAppConfig, accept: string | undefined, landing: Landing): Promise<string | undefined> => {
    if (accept?.includes("text/html") !== true || !(await landing.copyReady())) {
        return openInAppTarget(config, accept);
    }
    const target = openInAppTarget(config, accept);
    const origin = allowedOriginsOf(config.webOrigin)[0];
    return target !== undefined && origin !== undefined && (await landing.probe.answers(origin)) ? target : EDITOR_COPY_PATH;
};

// GET /'s handler, holding one probe for the daemon's life so every navigation shares the app's last answer.
export const openInAppRoute = (
    config: OpenInAppConfig & Pick<Config, "editorCopyDir">,
    landing: Landing = { copyReady: () => editorCopyReady(config.editorCopyDir), probe: appProbe() },
): ((c: Context) => Promise<Response>) => {
    return async (c) => {
        const target = await landingFor(config, c.req.header("accept"), landing);
        return target === undefined ? c.json({ error: "unauthorized" }, 401) : c.redirect(target, 302);
    };
};

// What a link to one conversation reads: the app's origin, and this sandbox's platform id when it has one.
export type ConversationLinkConfig = Pick<Config, "webOrigin" | "connectToken">;

// A link that opens one conversation in the app, for a channel the conversation answers into (a Discord thread's
// status card): the app's first origin, on this sandbox when the platform knows it (`?sandbox=`, which the app takes only
// for a sandbox the reader's account lists), on that conversation (`?conversation=`, the route a push opens). Undefined
// when no origin is configured, since a link that leads nowhere is worse than none.
export const conversationLink = (config: ConversationLinkConfig, conversationId: string): string | undefined => {
    const origin = allowedOriginsOf(config.webOrigin)[0];
    if (origin === undefined) {
        return undefined;
    }
    const query = new URLSearchParams();
    const sandboxId = sandboxIdFromToken(config.connectToken);
    if (sandboxId !== undefined) {
        query.set("sandbox", sandboxId);
    }
    query.set("conversation", conversationId);
    return `${origin.replace(/\/+$/, "")}/?${query.toString()}`;
};
