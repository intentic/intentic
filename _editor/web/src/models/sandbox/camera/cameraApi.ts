import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import type { Cameras, ControlsInput, WatchingSession, WatchStartInput } from "@intentic/sandbox-contract/schemas/camera";
import type { CameraControls, CameraWatchFrame, WatchEventsQuery, WatchEventsRead, WatchingSessions } from "@intentic/sandbox-contract/schemas/camera-sessions";
import { sandboxBlob } from "../../../client/sandbox/sandboxClient";
import { sandboxStream } from "../../../client/sandbox/streams/rawStream";
import { type SandboxScope, useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";

// THE OWNER'S COMPUTERS' CAMERAS, AS THE EDITOR ASKS FOR THEM (2026-12-02): the sandbox's `camera` group
// (contracts/camera.contract.ts, schemas/camera.ts) and its two frame routes (`GET /camera/snapshot`, `GET /camera/stream`,
// hosts/camera/camera.routes.ts), the only file that names them, so a rename there is a change here alone. What may be
// seen and is being seen is anyone's who sees the sandbox, and so is a stop; a frame, a camera's controls, starting a
// session and reading what it kept are the owner's or a maintainer's, which the daemon holds to whatever this page
// offers. Every call goes to the sandbox the caller stands in (useSandboxScope.ts).

/** What a frame is asked at; each left out is the camera's own default format. */
export interface FrameAsk {
    readonly width?: number;
    readonly height?: number;
    readonly fps?: number;
    readonly quality?: number;
}

export interface CameraApi {
    readonly cameras: () => Promise<Cameras>;
    readonly controls: (camera: string) => Promise<CameraControls>;
    readonly setControls: (input: ControlsInput) => Promise<CameraControls>;
    readonly sessions: () => Promise<WatchingSessions>;
    readonly start: (input: WatchStartInput) => Promise<WatchingSession>;
    readonly stop: (id: string) => Promise<WatchingSession>;
    readonly events: (input: WatchEventsQuery, signal?: AbortSignal) => Promise<WatchEventsRead>;
    // Every session and every camera open now, first at once and then on each change, until `signal` ends it.
    readonly watch: (signal: AbortSignal) => Promise<AsyncIterable<CameraWatchFrame>>;
    // One settled frame as a JPEG (the newest of a running stream, when one is open).
    readonly snapshot: (camera: string, ask?: FrameAsk) => Promise<Blob>;
    // The live MJPEG stream, its headers in hand once the computer's stream is seen; the body runs until `signal` ends it.
    readonly stream: (camera: string, ask: FrameAsk, signal: AbortSignal) => Promise<Response>;
}

/** A frame route's query: the camera, then each size asked for. */
const frameQuery = (camera: string, ask: FrameAsk = {}): string => {
    const query = new URLSearchParams({ camera });
    const asked: readonly (readonly [string, number | undefined])[] = [
        [`width`, ask.width],
        [`height`, ask.height],
        [`fps`, ask.fps],
        [`quality`, ask.quality],
    ];
    for (const [key, value] of asked) {
        if (value !== undefined) {
            query.set(key, String(value));
        }
    }
    return query.toString();
};

/** The calls, aimed at sandbox `scope`. */
export const cameraApiOf = (scope: SandboxScope): CameraApi => ({
    cameras: () => scope.rpc.camera.cameras(),
    controls: (camera) => scope.rpc.camera.controls({ camera }),
    setControls: (input) => scope.rpc.camera.setControls(input),
    sessions: () => scope.rpc.camera.sessions(),
    start: (input) => scope.rpc.camera.start(input),
    stop: (id) => scope.rpc.camera.stop({ id }),
    events: (input, signal) => scope.rpc.camera.events(input, { signal }),
    watch: (signal) => scope.rpc.camera.watch(undefined, { signal }),
    snapshot: (camera, ask) => sandboxBlob(`${rawRouteUrl(`GET /camera/snapshot`)}?${frameQuery(camera, ask)}`, undefined, scope.at()),
    stream: (camera, ask, signal) => sandboxStream(`${rawRouteUrl(`GET /camera/stream`)}?${frameQuery(camera, ask)}`, { signal }, scope.at()),
});

/** The calls a component makes, to the sandbox it stands in. */
export const useCameraApi = (): CameraApi => cameraApiOf(useSandboxScope());
