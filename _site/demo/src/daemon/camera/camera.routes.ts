import type { RawRoutes } from "@intentic/contract-serve";
import { refuse } from "@intentic/contract-serve";
import { cameraOf, controlsNow, keptFrameAt, streamClosed, streamOpened } from "./camera.handler";
import { drawScene, walkerAt } from "./scene";

// THE CAMERAS' FRAME ROUTES, AS THE DEMO ANSWERS THEM (the daemon's hosts/camera/camera.routes.ts): one settled frame as
// a JPEG, and the live preview as `multipart/x-mixed-replace` MJPEG, a part per frame until the editor lets it go, each
// drawn in the tab (scene.ts) as the webcam's controls stand now. An open preview counts as a reader of its camera, so
// the device page and the rail's tile show the PC watching while it runs. A session's kept frames are drawn the same
// way, at the moment each was kept, for the workspace's file routes (workspace.routes.ts `keptFramePicture`).

const BOUNDARY = `intentic-frame`;
// The preview's rate: a moving clock hand, not a film.
const PREVIEW_FPS = 8;
const SIZE = { width: 960, height: 540 } as const;

const look = (at: number, device: string, walker: number | undefined) => ({ at, walker, controls: controlsNow(), device });

const encoder = new TextEncoder();
const part = async (jpeg: Blob, seq: number, at: number): Promise<Uint8Array> => {
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    const head = encoder.encode(
        `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${String(bytes.length)}\r\nX-Intentic-Seq: ${String(seq)}\r\nX-Intentic-Captured: ${String(at)}\r\n\r\n`,
    );
    const out = new Uint8Array(head.length + bytes.length + 2);
    out.set(head);
    out.set(bytes, head.length);
    out.set([13, 10], head.length + bytes.length);
    return out;
};

const preview = (ref: string, signal: AbortSignal): Response => {
    const camera = cameraOf(ref);
    let seq = 0;
    let open = true;
    const close = (): void => {
        if (open) {
            open = false;
            streamClosed(camera.ref);
        }
    };
    streamOpened(camera.ref);
    signal.addEventListener(`abort`, close, { once: true });
    const body = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            await new Promise((resolve) => setTimeout(resolve, seq === 0 ? 0 : 1000 / PREVIEW_FPS));
            if (!open) {
                controller.close();
                return;
            }
            const at = Date.now();
            seq += 1;
            controller.enqueue(await part(await drawScene(SIZE.width, SIZE.height, look(at, camera.device, walkerAt(at))), seq, at));
        },
        cancel: close,
    });
    return new Response(body, {
        status: 200,
        headers: {
            "content-type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
            "cache-control": `no-store`,
            "x-intentic-camera-width": String(SIZE.width),
            "x-intentic-camera-height": String(SIZE.height),
        },
    });
};

const snapshot = async (ref: string): Promise<Response> => {
    const camera = cameraOf(ref);
    const at = Date.now();
    const jpeg = await drawScene(1280, 720, look(at, camera.device, walkerAt(at)));
    return new Response(jpeg, { status: 200, headers: { "content-type": `image/jpeg`, "cache-control": `no-store`, "x-intentic-captured": String(at) } });
};

// Each kept frame is drawn once and kept for the tab, as a file on disk would be.
const kept = new Map<string, Promise<Blob>>();

/** A watching session's kept frame by its workspace path, drawn at the moment it was kept; undefined for any other path. */
export const keptFramePicture = (path: string): Promise<Response> | undefined => {
    const frame = keptFrameAt(path);
    if (frame === undefined) {
        return undefined;
    }
    const drawn = kept.get(path) ?? drawScene(SIZE.width, SIZE.height, look(frame.at, `ada-pc`, frame.change ? 0.45 : undefined));
    kept.set(path, drawn);
    return drawn.then((jpeg) => new Response(jpeg, { status: 200, headers: { "content-type": `image/jpeg` } }));
};

export const cameraRoutes = {
    "GET /camera/snapshot": ({ url }) => snapshot(url.searchParams.get(`camera`) ?? refuse(`say which camera`, 400)),
    "GET /camera/stream": ({ request, url }) => preview(url.searchParams.get(`camera`) ?? refuse(`say which camera`, 400), request.signal),
} satisfies RawRoutes;
