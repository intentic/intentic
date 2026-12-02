import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEVICE_CAMERA_TEST_VECTOR, type DeviceCamera, type DeviceCameraControl, type DeviceCameraHello } from "@intentic/sandbox-contract/schemas/device-camera";
import type { SensorHold } from "../remote/remote-access.js";
import { type CameraBroker, createCameraBroker } from "./camera-broker.js";
import type { CameraItem } from "./camera-reader.js";
import { CUT, type DeviceCameraFrame } from "./device-camera-frames.js";
import { MARKERS, monoAt } from "./device-camera-frames.testing.js";
import type { CameraRefusal, ControlsAnswered, RemotedCamera, SnapshotTaken, StreamAsk } from "./remoted-camera.js";

// The camera broker's seams, faked once for its suites: remoted's camera routes as a script of streams, snapshots and
// controls, and the holds remote access hands out. Not part of the build.

// One device stream remoted opened: frames pushed in as the test says, ended by `cut`, `end`, or the reader's abort.
export interface ScriptedStream {
    readonly ask: StreamAsk;
    readonly push: (...frames: DeviceCameraFrame[]) => void;
    readonly cut: () => void;
    readonly aborted: () => boolean;
}

export const scriptedRemoted = () => {
    const opened: ScriptedStream[] = [];
    const refusals: CameraRefusal[] = [];
    const arrivals = new Set<() => void>();
    const snapshots: SnapshotTaken[] = [];
    const sets: Record<string, number | "auto">[] = [];
    let listing: DeviceCamera[] | undefined;
    let controls: DeviceCameraControl[] = [];
    let setRefusal: CameraRefusal | undefined;
    const remoted: RemotedCamera = {
        list: async () => listing,
        stream: async (ask) => {
            const refused = refusals.shift();
            if (refused !== undefined) {
                return refused;
            }
            const queue: DeviceCameraFrame[] = [];
            let wake: (() => void) | undefined;
            let done = false;
            const poke = (): void => {
                const waiting = wake;
                wake = undefined;
                waiting?.();
            };
            ask.signal.addEventListener("abort", () => {
                done = true;
                poke();
            });
            async function* frames(): AsyncGenerator<DeviceCameraFrame, void, undefined> {
                for (;;) {
                    const frame = queue.shift();
                    if (frame !== undefined) {
                        yield frame;
                        if (frame.type === "end") {
                            return;
                        }
                        continue;
                    }
                    if (done) {
                        yield CUT;
                        return;
                    }
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                }
            }
            opened.push({
                ask,
                push: (...more) => {
                    queue.push(...more);
                    poke();
                },
                cut: () => {
                    done = true;
                    poke();
                },
                aborted: () => ask.signal.aborted,
            });
            for (const arrived of arrivals) {
                arrived();
            }
            return { ok: true, frames: frames() };
        },
        snapshot: async () => snapshots.shift() ?? { ok: false, status: 503, error: "no snapshot scripted" },
        controls: async (): Promise<ControlsAnswered> => ({ ok: true, controls }),
        setControls: async (_camera, set): Promise<ControlsAnswered> => {
            sets.push({ ...set });
            if (setRefusal !== undefined) {
                return setRefusal;
            }
            controls = controls.map((control) => {
                const value = set[control.id];
                return value === undefined ? control : value === "auto" ? { ...control, auto: true } : { ...control, value, auto: false };
            });
            return { ok: true, controls };
        },
    };
    return {
        remoted,
        opened,
        sets,
        refuseNext: (refusal: CameraRefusal) => refusals.push(refusal),
        list: (cameras: DeviceCamera[] | undefined) => {
            listing = cameras;
        },
        snapshotNext: (taken: SnapshotTaken) => snapshots.push(taken),
        useControls: (next: DeviceCameraControl[]) => {
            controls = next;
        },
        refuseSet: (refusal: CameraRefusal | undefined) => {
            setRefusal = refusal;
        },
        // Resolves once `count` streams have been opened in all.
        openedCount: (count: number) =>
            new Promise<ScriptedStream>((resolve) => {
                const check = (): void => {
                    const stream = opened[count - 1];
                    if (stream !== undefined) {
                        arrivals.delete(check);
                        resolve(stream);
                    }
                };
                arrivals.add(check);
                check();
            }),
    };
};

export const helloOf = (overrides: Partial<DeviceCameraHello> = {}): DeviceCameraFrame => ({ type: "hello", hello: { ...DEVICE_CAMERA_TEST_VECTOR.hello, ...overrides } });

// The nth frame, `ms` after the hello's clock reading, its picture the vector's markers with `seq` after them.
export const frameAt = (seq: number, ms: number = seq * 33, jpeg: Uint8Array = Uint8Array.from([...MARKERS, seq & 0xff])): DeviceCameraFrame => ({
    type: "frame",
    seq,
    monoNs: monoAt(ms),
    jpeg,
});

export const tickAt = (ms: number): DeviceCameraFrame => ({ type: "tick", monoNs: monoAt(ms) });

export const ZOOM: DeviceCameraControl = { id: "zoom", label: "Zoom", type: "range", min: 100, max: 500, step: 10, default: 100, value: 100, autoCapable: false, auto: false };
export const FOCUS: DeviceCameraControl = { id: "focus", label: "Focus (absolute)", type: "range", min: 0, max: 255, step: 5, default: 0, value: 30, autoCapable: true, auto: true };

export interface BrokerHarness {
    readonly broker: CameraBroker;
    readonly remoted: ReturnType<typeof scriptedRemoted>;
    readonly audit: AuditEvent[];
    readonly holds: { readonly device: string; ups: number; released: boolean }[];
    readonly waits: number[];
    // Lets the next backoff wait return.
    readonly releaseWait: () => void;
    readonly setNow: (ms: number) => void;
    // The card's switch from now on.
    readonly setSees: (sees: boolean) => void;
}

export const brokerHarness = (
    options: {
        readonly devices?: readonly string[];
        readonly advertises?: (device: string) => boolean;
        readonly refusal?: (device: string) => string | undefined;
        readonly sees?: boolean;
    } = {},
): BrokerHarness => {
    const remoted = scriptedRemoted();
    const audit: AuditEvent[] = [];
    const holds: BrokerHarness["holds"] = [];
    const waits: number[] = [];
    const waiting: (() => void)[] = [];
    let now = 1_000_000;
    let sees = options.sees ?? true;
    const broker = createCameraBroker({
        devices: async () => options.devices ?? ["rog"],
        advertises: options.advertises ?? (() => true),
        refusal: options.refusal ?? (() => undefined),
        cardSees: async () => sees,
        listed: async () => remoted.remoted.list(),
        hold: (device): SensorHold => {
            const hold = { device, ups: 0, released: false };
            holds.push(hold);
            return {
                up: async () => {
                    hold.ups += 1;
                    return device;
                },
                release: () => {
                    hold.released = true;
                },
            };
        },
        remoted: () => remoted.remoted,
        audit: (event) => audit.push(event),
        logger: { info: () => undefined },
        now: () => now,
        wait: (ms, signal) =>
            new Promise<void>((resolve) => {
                waits.push(ms);
                waiting.push(resolve);
                signal.addEventListener("abort", () => resolve());
            }),
    });
    return {
        broker,
        remoted,
        audit,
        holds,
        waits,
        releaseWait: () => waiting.shift()?.(),
        setNow: (ms) => {
            now = ms;
        },
        setSees: (next) => {
            sees = next;
        },
    };
};

// Reads items until one matches, or throws after `limit` items.
export const readUntil = async (next: () => Promise<CameraItem | undefined>, done: (item: CameraItem) => boolean, limit = 500): Promise<CameraItem[]> => {
    const items: CameraItem[] = [];
    for (let count = 0; count < limit; count += 1) {
        const item = await next();
        if (item === undefined) {
            return items;
        }
        items.push(item);
        if (done(item)) {
            return items;
        }
    }
    throw new Error(`no matching item in ${limit}: ${JSON.stringify(items.map((item) => item.type))}`);
};
