import { DeviceCameraControlsSetSchema } from "@intentic/sandbox-contract/schemas/device-camera";
import type { Context } from "hono";
import { z } from "zod";
import { actorOfRequest, type AppEnv } from "../../app-env.js";
import { actorOfCaller } from "../../audit/audit-actor.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { opt } from "../../opt.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";
import { CameraRefused, type CameraReader } from "./camera-broker.js";
import type { CameraEndItem, CameraFrameItem } from "./camera-reader.js";
import type { ReaderBy } from "../remote/sensor-stream.js";

/* THE `host-camera` DOOR (bin/host-camera) AND THE EDITOR'S PREVIEW: the owner's computers' cameras, for a shell in the
   sandbox and a person in the editor. `GET /camera/list` lists every camera granted or not (camera-listing.ts),
   `GET /camera/status` says what is open and which watching sessions run, `GET /camera/snapshot` answers one settled
   frame as a JPEG, `GET /camera/stream` a live `multipart/x-mixed-replace` MJPEG stream (the head waits until the
   computer's stream is seen, or refused, which answers JSON saying why, the switch by its card label; the body is a part
   per frame, the newest each time, until the caller hangs up or the stream ends for good), and `GET|POST /camera/controls`
   reads and changes the camera's controls.

   Who may: the agent token every CLI carries (a conversation's name believed only with its turn's proof, a terminal
   naming none recorded as such), and a person in the editor, frames and a change of control from the maintainer up
   (raw-routes.ts). Like the `host-audio` door this is not held to the computers a turn mounts: the card's switch is the
   consent, enforced by the computer itself. */

const sizeFields = {
    width: z.coerce.number().int().min(16).max(7680).optional(),
    height: z.coerce.number().int().min(16).max(4320).optional(),
    quality: z.coerce.number().int().min(1).max(100).optional(),
};

const CameraQuerySchema = z.object({ camera: z.string().min(1).max(200) });
const SnapshotQuerySchema = CameraQuerySchema.extend(sizeFields);
const StreamQuerySchema = CameraQuerySchema.extend({ ...sizeFields, fps: z.coerce.number().positive().max(120).optional() });

export type CameraDoorServices = Pick<Services, "camera" | "watching">;

// The multipart boundary every part of the MJPEG stream opens with.
export const MJPEG_BOUNDARY = "intentic-frame";

// Who a call is for, or the refusal: a conversation named without its proof is refused.
const readerBy = (c: Context<AppEnv>): ReaderBy | { readonly refused: string } => {
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "unproven") {
        return { refused: unprovenTurnWords(claim.named) };
    }
    if (claim.kind === "proven") {
        return { conversationId: claim.conversationId, label: "host-camera" };
    }
    const actor = actorOfRequest(c);
    return actor.kind === "person" ? { label: "the editor", actor: actorOfCaller(actor) } : { label: "host-camera in a terminal" };
};

// A size, rate and quality as asked, each left out when it was.
const formatOf = (query: { readonly width?: number | undefined; readonly height?: number | undefined; readonly fps?: number | undefined; readonly quality?: number | undefined }) => ({
    ...opt("width", query.width),
    ...opt("height", query.height),
    ...opt("fps", query.fps),
    ...opt("quality", query.quality),
});

const badRequest = (c: Context<AppEnv>, error: z.ZodError): Response =>
    c.json({ error: `bad request: ${error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` }, 400);

// A refusal the broker worded, as the route's answer; anything else is a fault and goes through as one.
const answered = async (c: Context<AppEnv>, work: () => Promise<Response>): Promise<Response> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof CameraRefused) {
            return c.json({ error: error.message }, error.status);
        }
        throw error;
    }
};

const statusOfEnd = (reason: string): 403 | 404 | 409 => (reason === "refused" || reason === "revoked" ? 403 : reason === "lost" ? 404 : 409);

// Items up to the stream's start, or its end before one: nothing goes out until the computer is seen.
const untilStart = async (reader: CameraReader): Promise<{ readonly width: number; readonly height: number } | { readonly ended: CameraEndItem }> => {
    for (;;) {
        const item = await reader.next();
        if (item === undefined || item.type === "end") {
            return { ended: item?.type === "end" ? item : { type: "end", reason: "error", message: "the stream ended before it was seen" } };
        }
        if (item.type === "start") {
            return { width: item.width, height: item.height };
        }
    }
};

const CRLF = Buffer.from("\r\n");

/** One frame's MJPEG part header: its boundary, content headers, and the computer's frame count and capture time. Pure. */
const mjpegHeader = (frame: Pick<CameraFrameItem, "jpeg" | "seq" | "wallMs">): Buffer =>
    Buffer.from(
        `--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${String(frame.jpeg.length)}\r\nX-Intentic-Seq: ${String(frame.seq)}\r\nX-Intentic-Captured: ${String(Math.round(frame.wallMs))}\r\n\r\n`,
    );

// The body: a part per frame the reader hands over (the newest each time it is pulled, so a slow caller skips frames
// rather than falling behind); the caller hanging up closes the reader. Enqueues the header, frame bytes and CRLF
// separately so each JPEG payload is streamed without an extra full-frame copy.
const mjpegBody = (reader: CameraReader): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            for (;;) {
                const item = await reader.next();
                if (item === undefined || item.type === "end") {
                    reader.close();
                    controller.close();
                    return;
                }
                if (item.type === "frame") {
                    controller.enqueue(mjpegHeader(item));
                    controller.enqueue(item.jpeg);
                    controller.enqueue(CRLF);
                    return;
                }
            }
        },
        cancel: () => reader.close(),
    });

const stream = async (services: CameraDoorServices, c: Context<AppEnv>): Promise<Response> => {
    const by = readerBy(c);
    if ("refused" in by) {
        return c.json({ error: by.refused }, 403);
    }
    const query = StreamQuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return badRequest(c, query.error);
    }
    const { camera } = query.data;
    return answered(c, async () => {
        const reader = await services.camera.open(camera, { ...formatOf(query.data), by });
        const opened = await untilStart(reader);
        if ("ended" in opened) {
            reader.close();
            return c.json({ error: opened.ended.message ?? `the stream ended (${opened.ended.reason})`, reason: opened.ended.reason }, statusOfEnd(opened.ended.reason));
        }
        const headers = {
            "content-type": `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
            "cache-control": "no-store",
            "x-intentic-camera-width": String(opened.width),
            "x-intentic-camera-height": String(opened.height),
        };
        return new Response(mjpegBody(reader), { status: 200, headers });
    });
};

const snapshot = async (services: CameraDoorServices, c: Context<AppEnv>): Promise<Response> => {
    const by = readerBy(c);
    if ("refused" in by) {
        return c.json({ error: by.refused }, 403);
    }
    const query = SnapshotQuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return badRequest(c, query.error);
    }
    const { camera } = query.data;
    return answered(c, async () => {
        const taken = await services.camera.snapshot(camera, formatOf(query.data), by);
        const headers = {
            "content-type": "image/jpeg",
            "cache-control": "no-store",
            "x-intentic-captured": String(Math.round(taken.wallMs)),
            "x-intentic-camera-source": taken.fromStream ? "stream" : "camera",
        };
        const body =
            taken.jpeg.buffer instanceof ArrayBuffer
                ? new Uint8Array(taken.jpeg.buffer, taken.jpeg.byteOffset, taken.jpeg.byteLength)
                : new Uint8Array(taken.jpeg);
        return new Response(body, { status: 200, headers });
    });
};

const controls = async (services: CameraDoorServices, c: Context<AppEnv>, change: boolean): Promise<Response> => {
    const by = readerBy(c);
    if ("refused" in by) {
        return c.json({ error: by.refused }, 403);
    }
    const query = CameraQuerySchema.safeParse(c.req.query());
    if (!query.success) {
        return badRequest(c, query.error);
    }
    const { camera } = query.data;
    if (!change) {
        return answered(c, async () => c.json({ camera, controls: await services.camera.controls(camera) }));
    }
    // a body that is not JSON is the schema's to refuse, as a 400 that says what it wanted.
    const body = DeviceCameraControlsSetSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) {
        return badRequest(c, body.error);
    }
    return answered(c, async () => c.json({ camera, controls: await services.camera.setControls(camera, body.data.set, by) }));
};

export const cameraRawRoutes = defineRawRoutes((services: CameraDoorServices) => ({
    "GET /camera/list": async (c: Context<AppEnv>): Promise<Response> => c.json({ cameras: await services.camera.cameras() }),
    "GET /camera/status": async (c: Context<AppEnv>): Promise<Response> =>
        c.json({ streams: services.camera.streams(), sessions: (await services.watching.list()).filter((session) => session.state !== "stopped") }),
    "GET /camera/snapshot": (c: Context<AppEnv>): Promise<Response> => snapshot(services, c),
    "GET /camera/stream": (c: Context<AppEnv>): Promise<Response> => stream(services, c),
    "GET /camera/controls": (c: Context<AppEnv>): Promise<Response> => controls(services, c, false),
    "POST /camera/controls": (c: Context<AppEnv>): Promise<Response> => controls(services, c, true),
}));
