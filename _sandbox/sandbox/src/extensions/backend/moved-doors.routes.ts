import { ISSUE_PAYLOAD_MAX, IssueIngestSchema } from "@intentic/sandbox-contract/schemas/issues";
import { WebchatMessageSchema } from "@intentic/sandbox-contract/schemas/automations";
import {
    PUBLIC_DOOR_CHALLENGE,
    PUBLIC_DOOR_CHALLENGE_PARAM,
    PUBLIC_DOOR_KEY_PARAM,
    PUBLIC_DOOR_POW_CALLER_HEADER,
    PUBLIC_DOOR_POW_HEADER,
} from "@intentic/sandbox-contract/extension-protocol";
import type { Context } from "hono";
import { Hono } from "hono";
import type { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import { cachedEnabledExtensions } from "../../capabilities/contributions.js";
import type { Services } from "../../composition.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { createPublicDoorRoute, doorExtension } from "./public-door.routes.js";

// PUBLIC PATHS A FEATURE HAD BEFORE IT MOVED ONTO AN EXTENSION'S DOOR, forwarded there (2026-11-26). Each is out in the
// field, in a customer's page or an app, where nobody re-pastes a snippet because a sandbox updated. A call is translated
// to the extension's own route and handed to the same public door every extension's routes go through, so it meets
// exactly the protections a call on the new path meets, and the backend's answer goes back unchanged. Nothing here holds
// any of the feature's policy. While the extension is not on, the old path says so where its owner looks (the browser
// console), rather than answering as if nothing were there.
//
// The bug intake (`/intake/…`), which left the daemon for the issues extension: the reporter's script, an intake's
// settings, the proof-of-work challenge and the report. An SDK from before the move puts the intake's key and its proof
// of work in the report's body; the door reads them as `?key=` and its two headers, so they are moved there. Remove this
// once no supported SDK speaks the old path: the script tag reloads the SDK from the extension's door on every page load,
// so only an app that bundled an older @intentic/issue-sdk still does.
//
// The Visitor chat (`/webchat/…`), which left the daemon for the visitor-chat extension: the widget's script, a chat's
// settings, the proof-of-work challenge, a message (its answer streamed back through, unbuffered) and the poll for later
// answers. A snippet in a customer's page names /webchat/widget.js for good, so that one stays; the widget it serves
// talks to the extension's door itself, and the other four serve only a widget a page loaded before the update. Its
// proof of work rode in the message's body (`powNonce`), and moves to the door's headers and the route that checks one.

// The headers a door call is judged by (who is calling, from where) and what the body is; nothing else is carried.
const CARRIED = ["origin", "cf-connecting-ip", "x-forwarded-for", "if-none-match", "content-type"] as const;

const carried = (from: Headers): Headers => {
    const headers = new Headers();
    for (const name of CARRIED) {
        const value = from.get(name);
        if (value !== null) {
            headers.set(name, value);
        }
    }
    return headers;
};

type Handler = (c: Context<AppEnv>) => Response | Promise<Response>;

// A POST whose body an old embed sent: its schema, its ceiling, and what of it the door reads elsewhere.
interface OldPost<Body> {
    readonly schema: z.ZodType<Body>;
    readonly max: number;
    readonly invalid: string;
    // Whom its proof of work was solved for.
    readonly caller: (body: Body) => string;
    // The extension's own route, and the one that checks a proof.
    readonly route: string;
    readonly proven: string;
}

// The old paths of the extension installed as `id`, each onto its door; `notOn` is what they say while it is not on.
const movedOnto = (services: Services, id: string, notOn: string) => {
    // The public door as /door/* serves it, reached in-process with the translated request.
    const door = new Hono<AppEnv>().all("/door/*", createPublicDoorRoute(services));
    const through = (c: Context<AppEnv>, path: string, init: RequestInit = { headers: carried(c.req.raw.headers) }): Response | Promise<Response> =>
        door.fetch(new Request(new URL(`/door/${id}/${path}`, c.req.url), { ...init, signal: c.req.raw.signal }), c.env);
    const automationOf = (c: Context<AppEnv>): string => encodeURIComponent(c.req.param("id") ?? "");
    const whileOn =
        (on: Handler, off: Handler): Handler =>
        async (c) =>
            (doorExtension(await cachedEnabledExtensions(services), id)?.manifest.contributes?.publicRoutes ?? []).length > 0 ? on(c) : off(c);
    // The JSON paths answer an embed's own refusal shape, which it shows verbatim.
    const json = (on: Handler): Handler => whileOn(on, (c) => c.json({ error: notOn }, 404));

    return {
        // JS, not JSON: a <script> tag's only voice is the console, and it must never break the page.
        script: (file: string): Handler =>
            whileOn(
                (c) => through(c, file),
                (c) => {
                    c.header("content-type", "application/javascript; charset=utf-8");
                    return c.body(`console.error(${JSON.stringify(`[intentic] ${notOn}`)});`, 404);
                },
            ),
        read: (route: string): Handler => json((c) => through(c, `${automationOf(c)}/${route}${new URL(c.req.url).search}`)),
        // `param` is the query an old embed named its caller in.
        challenge: (param: string): Handler =>
            json((c) => through(c, `${PUBLIC_DOOR_CHALLENGE}?${PUBLIC_DOOR_CHALLENGE_PARAM}=${encodeURIComponent(c.req.query(param) ?? "")}`)),
        post: <Body extends { readonly key?: string | undefined; readonly powNonce?: string | undefined }>(old: OldPost<Body>): Handler =>
            json(async (c) => {
                const read = await readBoundedJson(c.req.raw, old.max);
                if (read.kind === "tooLarge") {
                    return c.json({ error: "payload too large" }, 413);
                }
                const parsed = read.kind === "ok" ? old.schema.safeParse(read.value) : undefined;
                if (parsed?.success !== true) {
                    return c.json({ error: old.invalid }, 400);
                }
                const { key, powNonce, ...body } = parsed.data;
                const headers = carried(c.req.raw.headers);
                headers.set("content-type", "application/json");
                // A proof of work goes to the route that checks one, bound to the caller it was solved for.
                if (powNonce !== undefined) {
                    headers.set(PUBLIC_DOOR_POW_HEADER, powNonce);
                    headers.set(PUBLIC_DOOR_POW_CALLER_HEADER, old.caller(parsed.data));
                }
                const query = key === undefined ? "" : `?${new URLSearchParams({ [PUBLIC_DOOR_KEY_PARAM]: key })}`;
                return through(c, `${automationOf(c)}/${powNonce === undefined ? old.route : old.proven}${query}`, { method: "POST", headers, body: JSON.stringify(body) });
            }),
    };
};

// The bug intake's and the Visitor chat's paths before 2026-11-26 (raw-routes.ts keeps them public and embedded, as they
// were), each onto its extension's door by the install id it is served under.
export const movedDoorRawRoutes = defineRawRoutes((services: Services) => {
    const issues = movedOnto(services, "intentic.issues", "bug reports now arrive through the Issues extension, which this sandbox does not have switched on");
    const chat = movedOnto(services, "intentic.visitor-chat", "the Visitor chat is now an extension, which this sandbox does not have switched on");
    return {
        "GET /intake/sdk.js": issues.script("sdk.js"),
        "GET /intake/{id}/config": issues.read("config"),
        "GET /intake/{id}/challenge": issues.challenge("client"),
        "POST /intake/{id}/report": issues.post({
            schema: IssueIngestSchema,
            max: ISSUE_PAYLOAD_MAX,
            invalid: "invalid report body",
            caller: (body) => body.clientId,
            route: "report",
            proven: "written",
        }),
        "GET /webchat/widget.js": chat.script("widget.js"),
        "GET /webchat/{id}/config": chat.read("config"),
        "GET /webchat/{id}/challenge": chat.challenge("conversation"),
        "POST /webchat/{id}/message": chat.post({
            schema: WebchatMessageSchema,
            // A message's body is the widget's, as large as its door takes.
            max: 64_000,
            invalid: "invalid message body",
            caller: (body) => body.conversationId,
            route: "message",
            proven: "proven",
        }),
        "GET /webchat/{id}/messages": chat.read("messages"),
    };
});
