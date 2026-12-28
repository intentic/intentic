import { randomBytes } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import {
    type CopiedFile,
    type CopyFile,
    CopyKindSchema,
    CopyNameSchema,
    FILE_COPY_CHUNK_BYTES,
    FILE_COPY_MAX_BYTES,
} from "@intentic/sandbox-contract/schemas/device-files";
import { DEVICE_FEATURE_FILE_COPY } from "@intentic/sandbox-contract/schemas/hosts";
import { ORPCError } from "@orpc/server";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app-env.js";
import { chunksOf } from "./device-artifacts.routes.js";
import { type DoorServices, reachedClient } from "./device-door.routes.js";
import { CHUNK_DEADLINE_MS, closeQuietly, type CopyClient, copyStream, TAR_DEADLINE_MS, within } from "./files/copy-stream.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// THE `devices copy` DOOR (schemas/device-files.ts): a file or a folder carried between the agent's shell and a path on
// one of the owner's computers, either way. 2026-11-17, the shinobi-society audit: agents moved a 12 MB tarball with
// `docker exec … && docker cp …` through run_command on rog, which only works where this sandbox's container runs on that
// very computer and passes every guard by. The CLI reads and writes the bytes in the agent's own view of /work; this
// route only relays them over the device link a chunk per call, so nothing passes through the model. Held, like `devices
// push`, to the computers the calling conversation's live turn mounts; what the computer allows (its folders, and
// "Create and change files" for a copy onto it) is the computer's to say, on every chunk.

const flag = z.literal("1").optional();
const PutQuerySchema = z.object({
    path: z.string().min(1).max(4096),
    name: CopyNameSchema,
    kind: CopyKindSchema,
    size: z.coerce.number().int().nonnegative().max(FILE_COPY_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    overwrite: flag,
    executable: flag,
    // Ask the computer everything a copy would and send nothing: where it would land, or why it is refused.
    probe: flag,
});
const GetQuerySchema = z.object({ path: z.string().min(1).max(4096) });

type PutQuery = z.infer<typeof PutQuerySchema>;

const refuse = (c: Context<AppEnv>, status: 400 | 403 | 404 | 409 | 502, error: string): Response => c.json({ error }, status);

// A call to the computer, settled: its answer, or the status a refusal is sent on. The computer's FORBIDDEN is a switch
// or a folder it does not allow, anything else it said its own refusal, and the rest the link failing.
type Asked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: 403 | 409 | 502; readonly error: string };

const asked = async <T>(call: Promise<T>): Promise<Asked<T>> => {
    try {
        return { ok: true, value: await call };
    } catch (error) {
        const status = error instanceof ORPCError ? (error.code === "FORBIDDEN" ? 403 : 409) : 502;
        return { ok: false, status, error: errorMessage(error) };
    }
};

// The body, a chunk per call in order, then the commit: where it landed, or why it stopped and after how many bytes.
const relay = async (client: CopyClient, copy: string, body: ReadableStream<Uint8Array> | null, query: PutQuery): Promise<Asked<string | undefined>> => {
    let offset = 0;
    const sent = await asked(
        (async () => {
            for await (const chunk of body === null ? [] : chunksOf(body, FILE_COPY_CHUNK_BYTES)) {
                if (offset + chunk.byteLength > query.size) {
                    throw new Error(`more bytes arrived than the ${query.size} the copy announced`);
                }
                await client.copyFile({ op: "put-chunk", copy, offset, data: chunk.toString("base64") }, within(CHUNK_DEADLINE_MS));
                offset += chunk.byteLength;
            }
            const deadline = query.kind === "tar" ? TAR_DEADLINE_MS : CHUNK_DEADLINE_MS;
            return (await client.copyFile({ op: "put-commit", copy, sha256: query.sha256 }, within(deadline))).path;
        })(),
    );
    return sent.ok ? sent : { ...sent, error: `stopped after ${offset} of ${query.size} bytes: ${sent.error}` };
};

const openOf = (copy: string, query: PutQuery): Extract<CopyFile, { op: "put-open" }> => {
    const { path, name, kind, size } = query;
    const open = { op: "put-open", copy, path, name, kind, size, overwrite: query.overwrite !== undefined, executable: query.executable !== undefined } as const;
    if (query.probe === undefined) {
        return open;
    }
    return { ...open, probe: true };
};

// POST /devices/{name}/files?path=&name=&kind=&size=&sha256=[&overwrite=1][&executable=1][&probe=1], the bytes as the body.
const put = (services: DoorServices) => async (c: Context<AppEnv>): Promise<Response> => {
    const device = c.req.param("name") ?? "";
    const query = PutQuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return refuse(c, 400, `bad copy: ${query.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
    }
    const found = reachedClient(services, c, device, DEVICE_FEATURE_FILE_COPY, { take: "copy files", again: "copy" });
    if ("error" in found) {
        return refuse(c, found.status, found.error);
    }
    const { client } = found;
    const copy = randomBytes(16).toString("hex");
    const opened = await asked(client.copyFile(openOf(copy, query.data), within(CHUNK_DEADLINE_MS)));
    if (!opened.ok) {
        return refuse(c, opened.status, opened.error);
    }
    const target = opened.value.path ?? query.data.path;
    if (query.data.probe !== undefined) {
        return c.json({ device, path: target });
    }
    const landed = await relay(client, copy, c.req.raw.body, query.data);
    if (!landed.ok) {
        await closeQuietly(client, copy);
        return refuse(c, landed.status, `the copy to "${device}" ${landed.error}`);
    }
    const { kind, size, sha256 } = query.data;
    return c.json({ device, path: landed.value ?? target, kind, size, sha256 } satisfies CopiedFile);
};

// GET /devices/{name}/files?path=: the bytes as the body; what they are in `x-intentic-copy-*` headers.
const get = (services: DoorServices) => async (c: Context<AppEnv>): Promise<Response> => {
    const device = c.req.param("name") ?? "";
    const query = GetQuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return refuse(c, 400, "bad copy: `path` names what to copy from the computer");
    }
    const found = reachedClient(services, c, device, DEVICE_FEATURE_FILE_COPY, { take: "copy files", again: "copy" });
    if ("error" in found) {
        return refuse(c, found.status, found.error);
    }
    const { client } = found;
    const copy = randomBytes(16).toString("hex");
    // A folder is packed before this answers, so it waits on the packing's bound.
    const asking = await asked(client.copyFile({ op: "get-open", copy, path: query.data.path }, within(TAR_DEADLINE_MS)));
    if (!asking.ok) {
        return refuse(c, asking.status, asking.error);
    }
    const opened = asking.value;
    const size = opened.size ?? 0;
    return new Response(copyStream(client, copy, { size }), {
        headers: {
            "content-type": "application/octet-stream",
            "cache-control": "no-store",
            // Encoded, since a header carries Latin-1 alone and a path on the computer is anything.
            "x-intentic-copy-path": encodeURIComponent(opened.path ?? query.data.path),
            "x-intentic-copy-name": encodeURIComponent(opened.name ?? ""),
            "x-intentic-copy-kind": opened.kind ?? "file",
            "x-intentic-copy-size": String(size),
            "x-intentic-copy-executable": opened.executable === true ? "1" : "0",
        },
    });
};

export const createDeviceFileRoutes = (services: DoorServices) => ({ put: put(services), get: get(services) });

// The `devices copy` CLI: a file or a folder between the agent's shell and a path on one of the owner's computers.
export const deviceFileRawRoutes = defineRawRoutes((services: DoorServices) => {
    const routes = createDeviceFileRoutes(services);
    return {
        "POST /devices/{name}/files": routes.put,
        "GET /devices/{name}/files": routes.get,
    };
});
