import {
    ARTIFACT_CHUNK_BYTES,
    ARTIFACT_MAX_BYTES,
    ArtifactFileNameSchema,
    ArtifactKindSchema,
    ArtifactNameSchema,
    type PushedArtifact,
} from "@intentic/sandbox-contract/schemas/device-artifacts";
import { DEVICE_FEATURE_PROGRAMS } from "@intentic/sandbox-contract/schemas/hosts";
import { errorMessage } from "@intentic/base/errors";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app-env.js";
import { type DoorServices, reachedClient } from "./device-door.routes.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { alreadyStaged, stageBundle, type StagedBundle } from "./runs/device-staging.js";

// THE `devices push` DOOR: a program the agent built, carried from its shell to one of the owner's computers
// (schemas/device-artifacts.ts). The CLI reads the bytes in the agent's own view of /work, so a build in a conversation's
// private checkout is the one that goes; this route only relays them over the device link in chunks. Reached on the agent
// token, and held to the devices the calling conversation's live turn mounts, so a role that withholds a computer
// withholds pushing to it too. What may run there is the machine's to decide: it refuses every chunk unless "Run
// programs this sandbox sends" is on.


const QuerySchema = z.object({
    name: ArtifactNameSchema,
    kind: ArtifactKindSchema,
    file: ArtifactFileNameSchema,
    size: z.coerce.number().int().nonnegative().max(ARTIFACT_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    // Ask whether the machine already has this exact build, and send nothing.
    probe: z.literal("1").optional(),
});

const refuse = (c: Context<AppEnv>, status: 400 | 403 | 404 | 409 | 502, error: string): Response => c.json({ error }, status);

// The body cut into the machine's chunk size, whatever sizes the socket hands over; `devices copy` cuts its own the same way.
export async function* chunksOf(body: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Buffer> {
    let pending: Uint8Array[] = [];
    let held = 0;
    for await (const piece of body) {
        if (piece.byteLength === 0) {
            continue;
        }
        pending.push(piece);
        held += piece.byteLength;
        if (held < size) {
            continue;
        }
        const whole =
            pending.length === 1
                ? Buffer.isBuffer(pending[0])
                    ? pending[0]
                    : Buffer.from(pending[0]!.buffer, pending[0]!.byteOffset, pending[0]!.byteLength)
                : Buffer.concat(pending, held);
        let at = 0;
        while (whole.byteLength - at >= size) {
            yield whole.subarray(at, at + size);
            at += size;
        }
        const left = whole.byteLength - at;
        pending = left === 0 ? [] : [Buffer.from(whole.subarray(at))];
        held = left;
    }
    if (held > 0) {
        yield pending.length === 1
            ? Buffer.isBuffer(pending[0])
                ? pending[0]
                : Buffer.from(pending[0]!.buffer, pending[0]!.byteOffset, pending[0]!.byteLength)
            : Buffer.concat(pending, held);
    }
}

export const createDeviceArtifactRoutes = (services: DoorServices) => ({
    // POST /devices/{name}/artifacts?name=&kind=&file=&size=&sha256=[&probe=1], the bytes as the body.
    push: async (c: Context<AppEnv>): Promise<Response> => {
        const device = c.req.param("name") ?? "";
        const query = QuerySchema.safeParse(c.req.query());
        if (!query.success) {
            return refuse(c, 400, `bad push: ${query.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
        }
        const { name, kind, file, size, sha256, probe } = query.data;
        const found = reachedClient(services, c, device, DEVICE_FEATURE_PROGRAMS, { take: "receive programs", again: "push" });
        if ("error" in found) {
            return refuse(c, found.status, found.error);
        }
        const { client } = found;
        const answered = (path: string, reused: boolean): Response => c.json({ device, path, size, sha256, reused } satisfies PushedArtifact);
        const bundle: StagedBundle = { name, kind, fileName: file, size, sha256 };
        try {
            const had = await alreadyStaged(client, bundle);
            if (had !== undefined) {
                return answered(had, true);
            }
        } catch (error) {
            return refuse(c, 502, errorMessage(error));
        }
        if (probe !== undefined) {
            return c.json({ device, size, sha256, reused: false });
        }
        const body = c.req.raw.body;
        if (body === null) {
            return refuse(c, 400, "nothing was sent");
        }
        const staged = await stageBundle(client, bundle, chunksOf(body, ARTIFACT_CHUNK_BYTES));
        return "path" in staged
            ? answered(staged.path, false)
            : refuse(c, 502, `the push to "${device}" stopped after ${staged.sent} of ${size} bytes: ${errorMessage(staged.failure)}`);
    },
});

// The `devices push` CLI: a program built here, carried to one of the owner's computers to run there.
export const deviceArtifactRawRoutes = defineRawRoutes((services: DoorServices) => ({
    "POST /devices/{name}/artifacts": createDeviceArtifactRoutes(services).push,
}));
