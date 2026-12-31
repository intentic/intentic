import { errorMessage } from "@intentic/base/errors";
import type { ServerApiSlots } from "@intentic/extension-api/runtime";
import { PUBLIC_DOOR_HEADER, readPublicDoorVerification } from "@intentic/sandbox-contract/extension-protocol";
import { answerHostDoor } from "./backend-host-doors.js";
import { BACKEND_HOST_HEADER, type BackendExtensionStatus } from "./backend-host-config.js";

// What one extension's code answers, wherever it runs: its /x namespace, its public routes and the daemon's own doors.
// The caller already checked the host token.

// What of a loaded extension an answer reads.
export interface Answering {
    readonly status: BackendExtensionStatus;
    readonly slots?: ServerApiSlots | undefined;
}

export const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Splits /x/<id>/<suffix> (or /door/<id>/<suffix>, a public route's) into the extension id and its own path ("" becomes
// "/"); the query string stays on the suffix.
const splitNamespace = (pathname: string, prefix: "x" | "door" = "x"): { id: string; suffix: string } | undefined => {
    const match = new RegExp(`^/${prefix}/([^/]+)(/.*)?$`, "u").exec(pathname);
    if (match === null || match[1] === undefined) {
        return undefined;
    }
    return { id: decodeURIComponent(match[1]), suffix: match[2] === undefined || match[2] === "" ? "/" : match[2] };
};

// /x/<id>/<suffix>: the extension's own namespace, rebased onto its own synthetic origin with owner credentials and
// the host token already stripped.
const answerNamespace = async (extension: Answering, target: { readonly id: string; readonly suffix: string }, url: URL, request: Request): Promise<Response> => {
    const handler = extension.slots?.handler();
    if (handler === undefined) {
        const detail = extension.status.state === "error" ? ` (its activation failed: ${extension.status.detail})` : "";
        return json({ error: `the "${target.id}" backend serves no routes${detail}` }, 404);
    }
    const headers = new Headers(request.headers);
    headers.delete(BACKEND_HOST_HEADER);
    const init: RequestInit & { duplex?: "half" } = { method: request.method, headers };
    if (request.method !== "GET" && request.method !== "HEAD" && request.body !== null) {
        init.body = request.body;
        init.duplex = "half";
    }
    try {
        return (await handler(new Request(new URL(`${target.suffix}${url.search}`, "http://extension.internal"), init))) ?? json({ error: "not found" }, 404);
    } catch (error) {
        // Contained like an activation failure: a throwing route answers 500; the host stays up.
        return json({ error: errorMessage(error) }, 500);
    }
};

// (2026-11-26) /door/<id>/<suffix>: a call through one of the extension's public routes, which the daemon's door
// (public-door.routes.ts) let through and says what it checked of (PUBLIC_DOOR_HEADER). Only its public handler hears
// it, never the /x one, which answers people signed in; a call without the daemon's verification answers 400.
const answerPublic = async (extension: Answering, target: { readonly id: string; readonly suffix: string }, url: URL, request: Request): Promise<Response> => {
    const handler = extension.slots?.publicHandler();
    if (handler === undefined) {
        return json({ error: `the "${target.id}" backend serves no public routes` }, 404);
    }
    const verified = readPublicDoorVerification(request.headers.get(PUBLIC_DOOR_HEADER));
    if (verified === undefined) {
        return json({ error: "a public route's call carries what the daemon's door checked of it" }, 400);
    }
    const headers = new Headers(request.headers);
    headers.delete(BACKEND_HOST_HEADER);
    headers.delete(PUBLIC_DOOR_HEADER);
    const init: RequestInit & { duplex?: "half" } = { method: request.method, headers };
    if (request.method !== "GET" && request.method !== "HEAD" && request.body !== null) {
        init.body = request.body;
        init.duplex = "half";
    }
    try {
        const answer = await handler(new Request(new URL(`${target.suffix}${url.search}`, "http://extension.internal"), init), verified);
        return answer ?? json({ error: "not found" }, 404);
    } catch (error) {
        return json({ error: errorMessage(error) }, 500);
    }
};

/** The extension a request is for, by its path; undefined for the host's own routes. */
export const extensionOfPath = (pathname: string): string | undefined => {
    const [, encoded] = /^\/(?:x|door|tools|approvals|fires|checks|apps|problems)\/([^/]+)/.exec(pathname) ?? [];
    return encoded === undefined ? undefined : decodeURIComponent(encoded);
};

/**
 * The answer to a request for one extension's code, or a 404 for a path that names none. `loadedOr` names its loaded
 * code, or the refusal a reloading or absent backend answers with.
 */
export const answerExtension = (request: Request, loadedOr: (id: string) => Answering | Response): Promise<Response> => {
    const url = new URL(request.url);
    // The daemon's own doors into one extension's code (backend-host-doors.ts), never under /x.
    const door = answerHostDoor(request, url.pathname, loadedOr);
    if (door !== undefined) {
        return door;
    }
    const publicRoute = splitNamespace(url.pathname, "door");
    const target = publicRoute ?? splitNamespace(url.pathname);
    if (target === undefined) {
        return Promise.resolve(json({ error: "not found" }, 404));
    }
    const extension = loadedOr(target.id);
    if (extension instanceof Response) {
        return Promise.resolve(extension);
    }
    return publicRoute === undefined ? answerNamespace(extension, target, url, request) : answerPublic(extension, target, url, request);
};
