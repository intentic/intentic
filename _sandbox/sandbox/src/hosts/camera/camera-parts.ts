import { access } from "node:fs/promises";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { CameraSettings } from "@intentic/sandbox-contract/schemas/camera";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEVICE_FEATURE_CAMERA, type DeviceFacts, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import type { Logger } from "pino";
import type { SensorHold } from "../remote/remote-access.js";
import { cardSeesOf } from "../remote/remote-device.js";
import { uplinkIdOf } from "../remote/remote-keys.js";
import { socketOf } from "../remote/remoted-control.js";
import { type CameraBroker, createCameraBroker } from "./camera-broker.js";
import { remotedCamera } from "./remoted-camera.js";
import { createWatchingSessions, type WatchingSessions } from "./watching.js";
import { sharpCompare } from "./watching-change.js";
import { type SnapshotFiles, snapshotFiles, watchingFiles } from "./watching-store.js";

/* THE CAMERA PARTS OF THE HOSTS SLICE (hosts-slice.ts), composed here so the slice holds one line for them: the broker
   over each computer's remoted, the watching sessions over the broker, and where snapshots are kept. */

export interface CameraParts {
    // The sandbox seeing these computers' cameras, served by each one's remoted (camera-broker.ts): `cameras()`,
    // `open()`, `snapshot()`, `controls()`, for host-camera, the editor, the `camera` tools and the watching sessions.
    readonly camera: CameraBroker;
    // Those cameras watched for agents and the editor (watching.ts): start, stop, events, and the boot's `recover`.
    readonly watching: WatchingSessions;
    // The full-size JPEG of every snapshot the `camera` tools took (watching-store.ts).
    readonly cameraSnapshots: SnapshotFiles;
}

export interface CameraPartsDeps {
    readonly workspaceRoot: string;
    // The hub's connections and what each agent last said of itself.
    readonly known: () => readonly string[];
    readonly factsOf: (device: string) => Pick<DeviceFacts, "features"> | undefined;
    readonly cards: () => Promise<readonly Capability[]>;
    // Offline, or an agent too old (remote-device.ts `cameraRefusal`).
    readonly refusal: (device: string) => string | undefined;
    readonly hold: (device: string) => SensorHold;
    // Read through the composed services, which exist only once the slice is built.
    readonly broker: () => CameraBroker;
    readonly settings: () => Promise<CameraSettings>;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
}

export const cameraParts = (deps: CameraPartsDeps): CameraParts => ({
    camera: createCameraBroker({
        // The hub's connections and the device cards, so a computer connected once still lists, saying it is offline.
        devices: async () => [...deps.known(), ...(await deps.cards()).filter((card) => card.kind === "device").map((card) => card.id)],
        advertises: (device) => deviceSupports(deps.factsOf(device), DEVICE_FEATURE_CAMERA),
        refusal: deps.refusal,
        cardSees: cardSeesOf(deps.cards),
        // remoted is asked only while its uplink is up (netd serves the socket only then): listing never wakes a laptop.
        listed: async (device) => {
            const socket = socketOf(uplinkIdOf(device));
            const up = await access(socket).then(
                () => true,
                () => false,
            );
            return up ? await remotedCamera(socket).list() : undefined;
        },
        hold: deps.hold,
        remoted: (uplinkId) => remotedCamera(socketOf(uplinkId)),
        audit: deps.audit,
        logger: deps.logger,
    }),
    watching: createWatchingSessions({
        broker: {
            open: (ref, options) => deps.broker().open(ref, options),
            streams: () => deps.broker().streams(),
            subscribe: (listener) => deps.broker().subscribe(listener),
        },
        compare: sharpCompare(),
        settings: deps.settings,
        files: watchingFiles(deps.workspaceRoot),
        audit: deps.audit,
        logger: deps.logger,
    }),
    cameraSnapshots: snapshotFiles(deps.workspaceRoot),
});
