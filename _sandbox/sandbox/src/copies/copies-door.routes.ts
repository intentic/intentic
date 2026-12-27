import { S2S_SESSION_HEADER, S2sCopySealedSchema, S2sCopySessionOpenSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { readBoundedJson } from "../http/bounded-body.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import type { CopiesEngine } from "./engine/copies-engine.js";
import type { CopyRoute } from "./engine/wire/asks.js";

// The doors another sandbox copies from here through (engine/source/copy-door.ts): each checks its own credential, a
// session request's signature or an ask's session key, and past that answers a stream sealed to the asker.

// An identity's public keys and a signature: a few kilobytes each.
const SESSION_MAX_BYTES = 64 * 1024;
const ASK_MAX_BYTES = 6 * 1024 * 1024;

export const copyDoorsOf = (door: CopiesEngine["door"]) => {
    const asked = (route: CopyRoute) => async (c: Context<AppEnv>) => {
        const read = await readBoundedJson(c.req.raw, ASK_MAX_BYTES);
        const sealed = read.kind === "ok" ? S2sCopySealedSchema.safeParse(read.value) : undefined;
        if (sealed?.success !== true) {
            return c.json({ error: "not a sealed ask (S2sCopySealedSchema)", code: "malformed" }, 400);
        }
        const answer = await door.ask(route, c.req.header(S2S_SESSION_HEADER) ?? "", sealed.data, c.req.raw.signal);
        if (answer.status !== 200) {
            return c.json(answer.body, answer.status);
        }
        return c.body(answer.stream, 200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
    };
    return {
        "POST /s2s/copy/session": async (c: Context<AppEnv>) => {
            const read = await readBoundedJson(c.req.raw, SESSION_MAX_BYTES);
            const request = read.kind === "ok" ? S2sCopySessionOpenSchema.safeParse(read.value) : undefined;
            if (request?.success !== true) {
                return c.json({ error: "not a session request (S2sCopySessionOpenSchema)", code: "malformed" }, 400);
            }
            const answer = await door.open(request.data);
            return c.json(answer.body, answer.status);
        },
        "POST /s2s/copy/ask": asked("ask"),
        "POST /s2s/copy/bytes": asked("bytes"),
    };
};

export const copyDoorRawRoutes = defineRawRoutes((services: Pick<Services, "copies">) => copyDoorsOf(services.copies.door));
