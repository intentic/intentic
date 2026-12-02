import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { Frames, refuse } from "@intentic/contract-serve";
import type { SandboxHandlerInput } from "@intentic/sandbox-contract/protocol/procedure-types";
import type { Camera, WatchEvent, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import type { CameraWatchFrame, WatchEventsRead } from "@intentic/sandbox-contract/schemas/camera-sessions";
import type { DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { demoQuiet } from "../../mode";
import { capabilityList } from "../account/capabilities";
import { FEATURED_ID } from "../board/roster";
import type { Doors } from "../doors";

// THE OWNER'S COMPUTERS' CAMERAS, AS THE DEMO SANDBOX SEES THEM (the sandbox's hosts/camera/): the PC's webcam and its
// Windows Hello infrared camera, granted as the PC's card's "See through its cameras" switch says, and the webcam the
// build server keeps on its 3D printer, whose card leaves that switch off, so the pages show both (each card's switch flipped on its form,
// written to the capability store, read back here). Every mode but Everything opens with nothing watched; Everything
// opens with an agent watching the front door for changes, a frame kept every few seconds of the scripted afternoon, so
// the session's frames and events grow on screen. The frames themselves (a snapshot, the live preview, a session's
// kept frames) are drawn in the tab (camera.routes.ts, scene.ts). Who may read the controls, start a session or read
// its events is the routes' floors, held to the tier the demo is read as (floors.ts).

const PC = `ada-pc`;
const SERVER = `build-box`;
const WEBCAM = `asus-fhd-webcam-3f2a1c`;
const SWITCH_LABEL = `See through its cameras`;
// One frame kept this often in a running session, every third of them for a change.
const FRAME_MS = 8_000;

interface HeldSession {
    session: WatchingSession;
}

const held: HeldSession[] = [];
const listeners = new Set<() => void>();
const changed = (): void => {
    for (const listener of listeners) {
        listener();
    }
};

// The previews and other raw readers open now, per camera, and since when (camera.routes.ts opens and closes them).
const streams = new Map<string, { count: number; since: number }>();

let controls: DeviceCameraControl[] = [
    { id: `zoom`, label: `Zoom`, type: `range`, min: 100, max: 400, step: 10, default: 100, value: 100, autoCapable: false, auto: false },
    { id: `focus`, label: `Focus (absolute)`, type: `range`, min: 0, max: 255, step: 5, default: 0, value: 120, autoCapable: true, auto: true },
    { id: `exposure`, label: `Exposure`, type: `range`, min: -11, max: -2, step: 1, default: -6, value: -6, autoCapable: true, auto: true, unit: `log2 s` },
    { id: `brightness`, label: `Brightness`, type: `range`, min: 0, max: 255, step: 1, default: 128, value: 128, autoCapable: false, auto: false },
    { id: `backlight-compensation`, label: `Backlight compensation`, type: `boolean`, min: 0, max: 1, step: 1, default: 0, value: 0, autoCapable: false, auto: false },
    {
        id: `power-line-frequency`,
        label: `Power line frequency`,
        type: `menu`,
        min: 0,
        max: 2,
        step: 1,
        default: 1,
        value: 1,
        autoCapable: false,
        auto: false,
        options: [
            { value: 0, label: `Disabled` },
            { value: 1, label: `50 Hz` },
            { value: 2, label: `60 Hz` },
        ],
    },
];

/** The webcam's controls as they stand, which the drawn picture follows. */
export const controlsNow = (): readonly DeviceCameraControl[] => controls;

const iso = (at: number): string => new Date(at).toISOString();
const isRunning = (entry: HeldSession): boolean => entry.session.state !== `stopped`;

/** A computer's card's camera switch, as its form left it. */
const sees = (device: string): boolean => capabilityList().capabilities.find((capability) => capability.id === device)?.config?.[`seeCamera`] === `on`;

// A ref, with the PC's default named as the webcam it opens.
const resolved = (ref: string): string => (ref === `${PC}:default` ? `${PC}:${WEBCAM}` : ref);

const readersOf = (ref: string): number =>
    held.filter((entry) => isRunning(entry) && resolved(entry.session.camera) === ref).length + (streams.get(ref)?.count ?? 0);

const FORMATS: NonNullable<Camera[`formats`]> = [
    { width: 1920, height: 1080, fps: 30, encoding: `mjpeg` },
    { width: 1280, height: 720, fps: 30, encoding: `mjpeg` },
    { width: 640, height: 480, fps: 30, encoding: `raw` },
];

// An infrared camera takes a small grey picture, for recognising a face, never a room.
const INFRARED_FORMATS: NonNullable<Camera[`formats`]> = [{ width: 640, height: 360, fps: 15, encoding: `raw` }];

const listed = (device: string, id: string, label: string, kind: Camera[`kind`], facing: Camera[`facing`]): Camera => {
    const granted = sees(device);
    const ref = `${device}:${id}`;
    const readers = readersOf(ref);
    const camera: Camera = { ref, device, camera: id, label, kind, facing, available: granted, granted, live: readers > 0, readers };
    if (granted) {
        camera.formats = kind === `infrared` ? INFRARED_FORMATS : FORMATS;
        camera.controls = kind === `color` && device === PC ? controls : [];
    } else {
        camera.reason = `Turn on "${SWITCH_LABEL}" on ${device}'s card to let this sandbox see through its cameras.`;
    }
    return camera;
};

const camerasNow = (): Camera[] => [
    listed(PC, WEBCAM, `ASUS FHD webcam`, `color`, `front`),
    listed(PC, `asus-ir-camera-0b7e11`, `ASUS IR camera`, `infrared`, `front`),
    listed(SERVER, `hd-pro-webcam-c920-8e41b2`, `HD Pro Webcam C920`, `color`, `external`),
];

/** Camera `ref` as listed, refused as the daemon refuses one it has not got or may not see. */
export const cameraOf = (ref: string): Camera => {
    const found = camerasNow().find((camera) => camera.ref === resolved(ref));
    if (found === undefined) {
        return refuse(`No camera is called "${ref}".`, 404);
    }
    if (!found.granted) {
        return refuse(found.reason ?? `This camera cannot be seen.`, 403);
    }
    return found;
};

/** A preview or another raw reader opened camera `ref`, or let it go: the computer shows "watching" while any is open. */
export const streamOpened = (ref: string): void => {
    const now = streams.get(ref);
    streams.set(ref, { count: (now?.count ?? 0) + 1, since: now?.since ?? Date.now() });
    changed();
};
export const streamClosed = (ref: string): void => {
    const now = streams.get(ref);
    if (now === undefined) {
        return;
    }
    if (now.count <= 1) {
        streams.delete(ref);
    } else {
        streams.set(ref, { count: now.count - 1, since: now.since });
    }
    changed();
};

// The frames a session has kept by `now` (by when it stopped, once it has): one each FRAME_MS, every third a change.
const eventsOf = (entry: HeldSession, now: number): WatchEvent[] => {
    const started = Date.parse(entry.session.startedAt);
    const until = entry.session.stoppedAt === undefined ? now : Math.min(now, Date.parse(entry.session.stoppedAt));
    const count = Math.max(0, Math.floor((until - started) / FRAME_MS));
    const frames = Array.from({ length: count }, (_, index): WatchEvent => {
        const at = iso(started + (index + 1) * FRAME_MS);
        const change = index % 3 === 2;
        const frame: WatchEvent = { type: `frame`, at, file: `${at.replaceAll(`:`, `-`)}.jpg`, why: change ? `change` : `interval` };
        if (change) {
            frame.change = 0.07;
        }
        return frame;
    });
    const events: WatchEvent[] = [{ type: `started`, at: entry.session.startedAt, camera: entry.session.camera, label: entry.session.label, width: 1280, height: 720 }, ...frames];
    if (entry.session.stoppedAt !== undefined) {
        events.push({ type: `stopped`, at: entry.session.stoppedAt, reason: entry.session.stopReason ?? `asked` });
    }
    return events;
};

/**
 * A kept frame's picture, by its path in the workspace (`.intentic/records/camera/watching/<id>/frames/<time>.jpg`):
 * when it was captured, and whether it was kept for a change (the neighbour mid-walk); undefined for any other path.
 */
export const keptFrameAt = (path: string): { readonly at: number; readonly change: boolean } | undefined => {
    const match = /records\/camera\/watching\/([a-z0-9-]+)\/frames\/([^/]+)$/u.exec(path);
    const entry = match === null ? undefined : held.find((each) => each.session.id === match[1]);
    const kept = entry === undefined ? undefined : eventsOf(entry, Date.now()).find((event) => event.type === `frame` && event.file === match?.[2]);
    return kept?.type === `frame` ? { at: Date.parse(kept.at), change: kept.why === `change` } : undefined;
};

const viewOf = (entry: HeldSession, now: number): WatchingSession => {
    const frames = eventsOf(entry, now).filter((event) => event.type === `frame`);
    return { ...entry.session, frames: frames.length, changes: frames.filter((event) => event.type === `frame` && event.why === `change`).length };
};

const frameNow = (): CameraWatchFrame => {
    const now = Date.now();
    const refs = new Set([...held.filter(isRunning).map((entry) => resolved(entry.session.camera)), ...streams.keys()]);
    const live = [...refs].map((ref) => {
        const sessionSince = held.findLast((entry) => isRunning(entry) && resolved(entry.session.camera) === ref)?.session.startedAt;
        const streamSince = streams.get(ref)?.since;
        return { ref, readers: readersOf(ref), since: sessionSince ?? (streamSince === undefined ? undefined : iso(streamSince)) };
    });
    return { sessions: held.map((entry) => viewOf(entry, now)), live };
};

const heldOf = (id: string): HeldSession => held.find((entry) => entry.session.id === id) ?? refuse(`No watching session is called "${id}".`, 404);

const sessionOf = (input: SandboxHandlerInput<`camera`, `start`>, seed?: { readonly id: string; readonly conversationId: string; readonly startedAt: number }): HeldSession => {
    const id = seed?.id ?? `watch-${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = seed?.startedAt ?? Date.now();
    const dir = `${WORKSPACE_ROOT}/${STATE_DIR}/records/camera/watching/${id}`;
    const session: WatchingSession = {
        id,
        camera: input.camera,
        label: camerasNow().find((camera) => camera.ref === resolved(input.camera))?.label ?? `ASUS FHD webcam`,
        state: `watching`,
        startedAt: iso(startedAt),
        everySeconds: input.everySeconds ?? FRAME_MS / 1000,
        wakeOnChange: input.wakeOnChange ?? false,
        framesDir: `${dir}/frames`,
        eventsPath: `${dir}/events.jsonl`,
        frames: 0,
        changes: 0,
        endsAt: iso(startedAt + (input.maxMinutes ?? 240) * 60_000),
    };
    if (seed !== undefined) {
        session.conversationId = seed.conversationId;
    }
    if (input.onChange !== undefined) {
        session.onChange = input.onChange;
    }
    return { session };
};

// Everything opens on an agent watching the front door for twenty minutes, waking its conversation on a change, and an
// earlier one kept on record. Its id is fixed, so the smoke's samples (scripts/samples/camera.samples.ts) can read and
// stop it.
if (!demoQuiet()) {
    held.push(sessionOf({ camera: `${PC}:${WEBCAM}`, onChange: 0.05, wakeOnChange: true }, { id: `watch-front-door`, conversationId: FEATURED_ID, startedAt: Date.now() - 20 * 60_000 }));
    const earlier = sessionOf({ camera: `${PC}:${WEBCAM}`, everySeconds: 8 }, { id: `watch-parcel`, conversationId: FEATURED_ID, startedAt: Date.now() - 26 * 3_600_000 });
    earlier.session = { ...earlier.session, state: `stopped`, stoppedAt: iso(Date.now() - 25.5 * 3_600_000), stopReason: `asked` };
    held.push(earlier);
}

const events = (input: SandboxHandlerInput<`camera`, `events`>): WatchEventsRead => {
    const entry = heldOf(input.id);
    const now = Date.now();
    const after = eventsOf(entry, now).filter((event) => input.since === undefined || Date.parse(event.type === `gap` ? event.end : event.at) > Date.parse(input.since));
    const limit = Number(input.limit ?? 200);
    return { session: viewOf(entry, now), events: after.slice(0, limit), more: after.length > limit };
};

export const cameraDoors = {
    cameras: () => ({ cameras: camerasNow() }),
    controls: ({ camera }) => {
        cameraOf(camera);
        return { camera, controls };
    },
    setControls: ({ camera, set }) => {
        cameraOf(camera);
        const asked = set ?? {};
        for (const id of Object.keys(asked)) {
            if (!controls.some((control) => control.id === id)) {
                refuse(`The camera has no control called "${id}".`, 400);
            }
        }
        // A camera takes a value on its own steps, within its range; setting one turns its auto off.
        controls = controls.map((control) => {
            const value = asked[control.id];
            if (value === undefined) {
                return control;
            }
            if (value === `auto`) {
                return control.autoCapable ? { ...control, auto: true } : control;
            }
            const stepped = control.min + Math.round((value - control.min) / control.step) * control.step;
            return { ...control, value: Math.min(control.max, Math.max(control.min, stepped)), auto: false };
        });
        return { camera, controls };
    },
    sessions: () => ({ sessions: frameNow().sessions }),
    start: (input) => {
        cameraOf(input.camera);
        const entry = sessionOf(input);
        held.unshift(entry);
        changed();
        return viewOf(entry, Date.now());
    },
    events: (input) => events(input),
    stop: ({ id }) => {
        const entry = heldOf(id);
        if (isRunning(entry)) {
            entry.session = { ...entry.session, state: `stopped`, stoppedAt: iso(Date.now()), stopReason: `asked` };
            changed();
        }
        return viewOf(entry, Date.now());
    },
    watch: () =>
        new Frames<CameraWatchFrame>((sink) => {
            const send = (): void => sink.emit(frameNow());
            send();
            listeners.add(send);
            // A running session keeps a frame each FRAME_MS: the watch says so as it happens, as the daemon's does.
            const kept = setInterval(() => {
                if (held.some(isRunning)) {
                    send();
                }
            }, FRAME_MS);
            return () => {
                listeners.delete(send);
                clearInterval(kept);
            };
        }),
} satisfies Doors<`camera`>;
