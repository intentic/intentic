import {
    DROP_BODY_MAX,
    DROP_BYTES_MAX,
    type DropBody,
    DropBodySchema,
    type ReceivedDrop,
} from "@intentic/sandbox-contract/schemas/account-routes";
import type { SandboxPass } from "@intentic/sandbox-contract/sandbox-pass";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Caller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import { readBoundedJson } from "../http/bounded-body.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { opt } from "../opt.js";
import { messageWakeOf } from "../s2s/messages/message-wake.js";
import { routeAdmissionOf } from "./admit-route.js";
import { fileLegacyDrop, legacyMessageIdOf } from "./messages/drop-threads.js";

// compat(daemon<1.437.0): the whole door; a sandbox with contacts sends a message.
/* A DROP RECEIVED (2026-11-24, docs/architecture/account-routing.md): a note and files a sandbox from before contacts hands
 * this one as one of its people, starting no turn: a drop pass beside the person's pairing (admit-route.ts), then a
 * message in that sender's thread on the Messages tab (messages/drop-threads.ts). `?wake=<conversation>` also says the
 * note into one of THAT person's own conversations here, only while a turn of it runs (s2s/messages/message-wake.ts). */

interface DropFile {
    readonly name: string;
    readonly bytes: Buffer;
}

type Decoded = { readonly ok: true; readonly files: readonly DropFile[] } | { readonly ok: false; readonly error: string };

const TOO_MUCH = `a drop carries at most ${DROP_BYTES_MAX / 1024 / 1024} MB of files`;

// A drop's files, decoded, or why the body is not a drop.
const decodedFiles = (files: DropBody["files"]): Decoded => {
    const decoded = files.map((file) => ({ name: file.name, bytes: Buffer.from(file.data, "base64") }));
    if (new Set(decoded.map((file) => file.name)).size !== decoded.length) {
        return { ok: false, error: "two files share a name" };
    }
    const total = decoded.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    return total > DROP_BYTES_MAX ? { ok: false, error: TOO_MUCH } : { ok: true, files: decoded };
};

// The body, read within the drop's ceiling and parsed, decoded; or the refusal.
const readDrop = async (c: Context<AppEnv>): Promise<{ readonly body: DropBody; readonly files: readonly DropFile[] } | Response> => {
    const read = await readBoundedJson(c.req.raw, DROP_BODY_MAX);
    if (read.kind === "tooLarge") {
        return c.json({ error: TOO_MUCH }, 413);
    }
    const parsed = read.kind === "ok" ? DropBodySchema.safeParse(read.value) : undefined;
    if (parsed?.success !== true) {
        return c.json({ error: "not a drop: {id, note?, files: [{name, data}]}" }, 400);
    }
    const decoded = decodedFiles(parsed.data.files);
    return decoded.ok ? { body: parsed.data, files: decoded.files } : c.json({ error: decoded.error }, 400);
};

// The drop as it is filed, under an id of the sender's tunnel id and its own for the drop, so a retry lands once.
const manifestOf = (pass: SandboxPass, person: Caller, body: DropBody, files: readonly DropFile[]): ReceivedDrop => ({
    id: `${pass.from}-${body.id}`,
    from: { sandboxId: pass.from, sandboxName: pass.fromName },
    person: person.email.toLowerCase(),
    ...opt("crossesOrg", pass.crossesOrg),
    ...opt("note", body.note === "" ? undefined : body.note),
    files: files.map((file) => ({ name: file.name, size: file.bytes.byteLength })),
    receivedAt: Date.now(),
});

const receive = (services: Services) => {
    const admitRoute = routeAdmissionOf(services);
    const waking = messageWakeOf(() => services);
    const { threads } = services.s2s;
    return async (c: Context<AppEnv>): Promise<Response> => {
        const wake = c.req.query("wake");
        const admitted = await admitRoute(c, "drop", { wake: wake !== undefined });
        if (admitted instanceof Response) {
            return admitted;
        }
        const { pass, person } = admitted;
        if (person === undefined) {
            return c.json({ error: "this drop pass names no person", code: "pass" }, 401);
        }
        const read = await readDrop(c);
        if (read instanceof Response) {
            return read;
        }
        const refused = wake === undefined ? undefined : waking.refusal(person, wake);
        if (refused !== undefined) {
            return c.json({ error: refused, code: "wake" }, 403);
        }
        const drop = manifestOf(pass, person, read.body, read.files);
        // A retry of a drop that already landed answers as it did.
        if ((await threads.ofMessage(legacyMessageIdOf(drop.id))) !== undefined) {
            return c.json({ ok: true as const, id: drop.id });
        }
        const filed = await fileLegacyDrop(threads, drop, read.files);
        if (filed.kind !== "filed") {
            return c.json({ error: filed.reason }, filed.kind === "full" ? 429 : 409);
        }
        const words = { sandbox: pass.fromName, person: drop.person, text: drop.note ?? "", files: read.files.length, thread: filed.thread, message: filed.message };
        const woke = wake === undefined ? undefined : await waking.say(wake, words);
        services.logger.info(
            { from: pass.from, fromName: pass.fromName, person: drop.person, drop: drop.id, files: read.files.length, woke },
            "account: drop received",
        );
        return c.json({ ok: true as const, id: drop.id, ...opt("woke", woke) });
    };
};

export const dropRawRoutes = defineRawRoutes((services: Services) => ({
    "POST /account/drop": receive(services),
}));
