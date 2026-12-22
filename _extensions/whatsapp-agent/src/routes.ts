import { constants } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "@intentic/connector-runtime";
import { z } from "zod";
import { AgentApiError, CAPTION_MAX, type MediaExtras } from "./api.js";
import type { AgentConnection } from "./client.js";
import { NO_CREATOR } from "./listener.js";
import { extensionOf, outboundOf, SIZE_LIMITS, takesCaption } from "./media.js";

// The loopback control surface the `whatsapp-agent` CLI drives. There is one recipient, the owner, so no command names a
// chat: with several agent cards, the CLI writes through the one the owner wrote to last. Every answer is the text the
// CLI prints for the model, so a refusal says what to do next.

export interface RouteDeps {
    readonly connections: () => ReadonlyMap<string, AgentConnection>;
    // Sends text through a connection and keeps it as the chat's context (the listener's `say`).
    readonly say: (connection: AgentConnection, text: string) => Promise<void>;
    readonly mediaDir: string;
    readonly log: Logger;
}

export type RouteAnswer = { readonly status?: number; readonly body: string } | undefined;
type Answer = NonNullable<RouteAnswer>;

const NOT_CONNECTED = {
    status: 503,
    body: "No WhatsApp agent is connected: add the WhatsApp Agent card with the API key from the agent's chat (WhatsApp → Settings → Agents).",
};

// The agent the CLI acts through: the one the owner wrote to last, as long as any knows who its owner is.
export const pickConnection = (connections: ReadonlyMap<string, AgentConnection>): AgentConnection | Answer => {
    const live = [...connections.values()];
    if (live.length === 0) {
        return NOT_CONNECTED;
    }
    const known = live.filter((each) => each.creator() !== undefined).toSorted((a, b) => (b.heardAt() ?? 0) - (a.heardAt() ?? 0));
    return known[0] ?? { status: 409, body: NO_CREATOR };
};

const statusLine = (connection: AgentConnection): string => {
    const heard = connection.heardAt();
    const owner = connection.creator() === undefined ? "has not heard from its owner yet" : `owner ${connection.creatorName() ?? "known"}, last wrote ${heard === undefined ? "earlier" : new Date(heard).toISOString().slice(0, 16).replace("T", " ")}`;
    return `${connection.slotId}\tagent ${connection.agentId() ?? "(id not seen yet)"}\t${owner}`;
};

// What a CLI request body may carry; blank strings count as absent, and anything else in the body is ignored.
const word = z
    .string()
    .optional()
    .transform((value) => (value === undefined || value.trim() === "" ? undefined : value));
const RequestSchema = z.object({ text: word, path: word, caption: word, id: word });
type ControlRequest = z.infer<typeof RequestSchema>;

const send = async (deps: RouteDeps, connection: AgentConnection, { text }: ControlRequest): Promise<Answer> => {
    if (text === undefined) {
        return { status: 400, body: "text required: `whatsapp-agent send <text…>`" };
    }
    await deps.say(connection, text);
    return { body: `Sent to ${connection.creatorName() ?? "the owner"} in the ${connection.slotId} chat.` };
};

// The file at `path`: its bytes, or only its size when that is past `limit`; undefined when no regular file is there.
// Measured and read through one descriptor, so what is uploaded is the file that was measured; opened without waiting,
// so a pipe never holds the request.
const readOutbound = async (path: string, limit: number): Promise<{ readonly size: number; readonly bytes?: Uint8Array<ArrayBuffer> } | undefined> => {
    // allow(silent-catch): a file that cannot be opened is answered as none there.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => undefined);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const info = await handle.stat();
        if (!info.isFile()) {
            return undefined;
        }
        return info.size > limit ? { size: info.size } : { size: info.size, bytes: new Uint8Array(await handle.readFile()) };
    } finally {
        await handle.close();
    }
};

const sendFile = async (connection: AgentConnection, { path, caption }: ControlRequest): Promise<Answer> => {
    const to = connection.creator();
    if (path === undefined || to === undefined) {
        return { status: 400, body: "path required: `whatsapp-agent send-file <path> [caption…]`" };
    }
    const file = outboundOf(path);
    const limit = SIZE_LIMITS[file.kind];
    const found = await readOutbound(path, limit);
    if (found === undefined) {
        return { status: 404, body: `No file at ${path}.` };
    }
    if (found.bytes === undefined) {
        return { status: 413, body: `${path} is ${Math.ceil(found.size / 1_024)} KB, over WhatsApp's ${Math.floor(limit / 1_024)} KB for a ${file.kind}: make it smaller, or send a link instead.` };
    }
    const mediaId = await connection.api.upload({ name: basename(path), mimeType: file.mimeType, bytes: found.bytes });
    let extras: MediaExtras = {};
    if (caption !== undefined && takesCaption(file.kind)) {
        extras = { ...extras, caption: caption.slice(0, CAPTION_MAX) };
    }
    if (file.kind === "document") {
        extras = { ...extras, filename: basename(path) };
    }
    await connection.api.sendMedia(to, file.kind, mediaId, extras);
    const dropped = caption !== undefined && !takesCaption(file.kind) ? ` (a ${file.kind} carries no caption, so it was left off)` : "";
    return { body: `Sent ${path} as a ${file.kind}${dropped}.` };
};

// A media id belongs to the agent that received it, so a download asks each agent until one has it.
const download = async (deps: RouteDeps, { id }: ControlRequest): Promise<Answer> => {
    if (id === undefined) {
        return { status: 400, body: "id required: `whatsapp-agent download <mediaId>`" };
    }
    for (const connection of deps.connections().values()) {
        const info = await connection.api.mediaInfo(id).catch((error: Error) => {
            if (error instanceof AgentApiError && error.status === 400) {
                return undefined;
            }
            throw error;
        });
        if (info !== undefined) {
            await mkdir(deps.mediaDir, { recursive: true });
            const target = join(deps.mediaDir, `${id.replaceAll(/[^\w.-]/g, "_")}${extensionOf(info.mimeType)}`);
            await writeFile(target, await connection.api.download(info.url));
            return { body: target };
        }
    }
    return { status: 404, body: "No file under that id: WhatsApp keeps what the owner sent for 30 days, and this one is unknown or gone. Ask them to send it again." };
};

export const createControlRoutes =
    (deps: RouteDeps) =>
    async (req: Pick<IncomingMessage, "method" | "url">, body: () => Promise<string>): Promise<RouteAnswer> => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const route = `${req.method ?? "GET"} ${url.pathname}`;
        if (route === "GET /status") {
            const live = [...deps.connections().values()];
            return live.length === 0 ? NOT_CONNECTED : { body: live.map(statusLine).join("\n") };
        }
        if (route !== "POST /send" && route !== "POST /send-file" && route !== "POST /download") {
            return undefined;
        }
        const request = RequestSchema.parse(JSON.parse((await body()) || "{}"));
        try {
            if (route === "POST /download") {
                return await download(deps, request);
            }
            const picked = pickConnection(deps.connections());
            if (!("slotId" in picked)) {
                return picked;
            }
            return route === "POST /send" ? await send(deps, picked, request) : await sendFile(picked, request);
        } catch (error) {
            deps.log.warn({ err: error, route }, "whatsapp-agent control request failed");
            return { status: 502, body: `WhatsApp refused it: ${errorMessage(error)}` };
        }
    };
