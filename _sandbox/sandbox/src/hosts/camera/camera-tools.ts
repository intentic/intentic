import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { insideRel } from "@intentic/base/contained";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { type Camera, ControlsArgs, parseCameraRef, SnapshotArgs, type WatchEvent, type WatchingSession, WatchStartArgs } from "@intentic/sandbox-contract/schemas/camera";
import { type WatchEventsRead, WatchEventsArgs } from "@intentic/sandbox-contract/schemas/camera-sessions";
import { DEVICE_CAMERA_SWITCH, type DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { DEVICE_FEATURE_CAMERA, type DeviceFacts, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { sharp } from "../../seams/picture-library.js";
import { z } from "zod";
import { sdk } from "../../engines/claude-sdk.js";
import { opt } from "../../opt.js";
import type { FileRefusal } from "../../roles/role-scope.js";
import { type CameraBroker, CameraRefused } from "./camera-broker.js";
import type { ReaderBy } from "../remote/sensor-stream.js";
import type { WatchBy, WatchingSessions } from "./watching.js";
import type { SnapshotFiles } from "./watching-store.js";

/* THE `camera` TOOLS (2026-12-02): an agent's way to the owner's computers' cameras. `cameras` lists what may be seen
   and, for what may not, the switch to ask the owner for; `snapshot` takes one settled frame and hands it to the model
   as an image, downscaled to what a model reads, keeping the full JPEG under .intentic/records/camera/snapshots/ (and
   where `save` says); `controls` reads and changes zoom, focus, exposure, pan and tilt; `watch` starts a watching
   session (watching.ts), `events` reads what it kept, `stop` ends it, `sessions` lists them. Mounted only where a
   computer this turn may reach has an agent that can lend its cameras (cameraDevicesOf, from facts already held:
   building a turn never waits on a laptop), and only over those computers. Live video is `host-camera` in the shell,
   which `cameras` names (SHELL_VIDEO). Every result is what the owner's camera saw, so the server's
   results are outside content (reserved-servers.ts). */

export interface CameraToolDeps {
    readonly broker: Pick<CameraBroker, "cameras" | "snapshot" | "controls" | "setControls">;
    readonly watching: Pick<WatchingSessions, "start" | "stop" | "list" | "events">;
    readonly snapshots: SnapshotFiles;
    // Where a relative `save` lands, and the only tree it may land in.
    readonly workspaceRoot: string;
    // The computers this turn may see through: granted to it, with an agent that advertises `camera`.
    readonly devices: readonly string[];
    readonly conversationId: string | undefined;
    // Why the turn's role may not write a file; absent where it may write them all.
    readonly refusal?: FileRefusal | undefined;
}

// The longest side of the picture handed to the model: past it a model scales it down itself, at the turn's cost.
export const MODEL_IMAGE_EDGE = 1568;

/** The granted computers whose agent, as last described, can lend its cameras; no round trip. Pure over what it is handed. */
export const cameraDevicesOf = (granted: readonly string[], factsOf: (device: string) => Pick<DeviceFacts, "features"> | undefined): string[] =>
    granted.filter((device) => deviceSupports(factsOf(device), DEVICE_FEATURE_CAMERA));

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
const refused = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

const SEES =
    "The camera sees the owner's REAL room, and that computer shows \"watching\" (and lights the camera) for as long as anything here " +
    "reads it. Look only when the person asked for it, and stop every session once its task is done.";

// Live video is the shell's (bin/host-camera), told where a turn first reaches for a camera rather than in every turn's
// prompt (2026-12-04, guidance/host-camera.ts): last in the listing's description, where a hint moves behaviour most.
const SHELL_VIDEO =
    "For video, use `host-camera` in the shell (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`, " +
    "`host-camera record <device>:default --seconds 10 -o clip.mkv`, `host-camera stream <device>:default | ffmpeg -f mjpeg -i - …`, " +
    "and `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV " +
    '(`cv2.VideoCapture("http://127.0.0.1:8090/")`) or a browser reads. The camera lights for those too: only for what the ' +
    "person asked for, and stop every stream once it is done.";

// The command that asks the owner for a computer's camera switch.
const askFor = (device: string): string =>
    `To ask the owner: \`capabilities request ${device} --set ${DEVICE_CAMERA_SWITCH}=on --why "…"\`. A switch they turned off is their decision: do not route around it.`;

const cameraLine = (camera: Camera): string => {
    const head = `${camera.ref} — ${camera.label} (${camera.kind}, ${camera.facing})`;
    if (!camera.granted) {
        return `${head}: not granted. ${camera.reason ?? ""} ${askFor(camera.device)}`.trim();
    }
    if (!camera.available) {
        return `${head}: granted, but cannot be opened now: ${camera.reason ?? "the computer says it cannot open it"}`;
    }
    const live = camera.live ? `, open now for ${String(camera.readers)} reader(s)` : "";
    const sizes = [...new Set((camera.formats ?? []).map((format) => `${String(format.width)}×${String(format.height)}`))].slice(0, 6);
    const controls = (camera.controls ?? []).map((control) => control.id);
    return `${head}: granted${live}${sizes.length === 0 ? "" : `; sizes ${sizes.join(", ")}`}${controls.length === 0 ? "" : `; controls ${controls.join(", ")}`}`;
};

const controlLine = (control: DeviceCameraControl): string => {
    const range = control.type === "boolean" ? "0|1" : control.type === "menu" ? (control.options ?? []).map((option) => `${String(option.value)}=${option.label}`).join(", ") : `${String(control.min)}..${String(control.max)} step ${String(control.step)}`;
    const auto = control.autoCapable ? (control.auto ? ", auto (the camera sets it)" : ", manual (can be auto)") : "";
    return `${control.id} — ${control.label}: ${String(control.value)}${control.unit === undefined ? "" : ` ${control.unit}`} [${range}; default ${String(control.default)}${auto}]`;
};

const sessionLine = (session: WatchingSession): string => {
    const ended = session.state === "stopped" ? `stopped ${session.stoppedAt ?? ""} (${session.stopReason ?? "error"})` : `${session.state}, ends by ${session.endsAt}`;
    const keeps = [
        ...(session.everySeconds === undefined ? [] : [`a frame every ${String(session.everySeconds)} s`]),
        ...(session.onChange === undefined ? [] : [`changes past ${String(session.onChange)}`]),
    ].join(" and ");
    const wakes = session.wakeOnChange ? ", wakes this conversation on a change" : "";
    return `${session.id} — ${session.camera} (${session.label}): ${ended}; keeps ${keeps}${wakes}; ${String(session.frames)} frame(s), ${String(session.changes)} change(s)\n  frames: ${session.framesDir}\n  events: ${session.eventsPath}`;
};

const eventLine = (event: WatchEvent): string => {
    switch (event.type) {
        case "started":
            return `[${event.at}] started on ${event.label}, ${String(event.width)}×${String(event.height)}`;
        case "frame":
            return `[${event.at}] ${event.file} (${event.why}${event.change === undefined ? "" : `, ${String(Math.round(event.change * 1000) / 10)}% changed`})`;
        case "gap":
            return `[${event.start} – ${event.end}] nothing seen (${event.reason})`;
        case "note":
            return `[${event.at}] ${event.text}`;
        case "stopped":
            return `[${event.at}] stopped (${event.reason})${event.message === undefined ? "" : `: ${event.message}`}`;
    }
};

const eventsText = (read: WatchEventsRead): string => {
    const last = read.events.at(-1);
    const lastAt = last === undefined ? undefined : last.type === "gap" ? last.end : last.at;
    const tail = read.more
        ? `More follow: read again with since: ${lastAt ?? ""}.`
        : read.session.state === "stopped"
          ? `The session stopped (${read.session.stopReason ?? "error"}); this is all of it.`
          : `Nothing more yet${lastAt === undefined ? "" : `: read on with since: ${lastAt}`}.`;
    return [sessionLine(read.session), ...(read.events.length === 0 ? ["(no new events)"] : read.events.map(eventLine)), tail].join("\n");
};

// A ref on a computer this turn may see through, or the reason it may not.
const outOfReach = (deps: CameraToolDeps, ref: string): string | undefined => {
    const device = parseCameraRef(ref)?.device;
    return device === undefined || deps.devices.includes(device) ? undefined : `"${device}" is not among the computers this conversation may see through (${deps.devices.join(", ")}).`;
};

const byOf = (conversationId: string | undefined): ReaderBy =>
    conversationId === undefined ? { label: "an agent with no conversation" } : { conversationId, label: "the camera tools" };

const watchByOf = (conversationId: string | undefined): WatchBy =>
    conversationId === undefined ? { actor: { kind: "system", reason: "an agent with no conversation" } } : { conversationId, actor: { kind: "agent", conversationId } };

// A refusal in the tools' words: the switch with the request that asks for it, anything else as the broker said it.
const refusalOf = (ref: string, error: CameraRefused) => {
    const device = parseCameraRef(ref)?.device;
    return refused(error.status === 403 && device !== undefined ? `${error.message} ${askFor(device)}` : error.message);
};

// A call on the broker or the sessions, its refusal answered in the tools' words; anything else is a fault.
const refusable = async <T>(ref: string, work: () => Promise<T>): Promise<T | ReturnType<typeof refused>> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof CameraRefused) {
            return refusalOf(ref, error);
        }
        throw error;
    }
};

// Where `save` writes: inside the workspace, or refused.
const savePath = (deps: CameraToolDeps, asked: string): string | undefined => {
    const path = resolve(deps.workspaceRoot, asked);
    const inside = insideRel(deps.workspaceRoot, path);
    return inside === undefined || inside === "" ? undefined : path;
};

// The frame as the model reads it: no longer than MODEL_IMAGE_EDGE on its longest side, and its size.
const forModel = async (jpeg: Buffer): Promise<{ readonly data: string; readonly width: number; readonly height: number; readonly fullWidth: number; readonly fullHeight: number } | undefined> => {
    try {
        const meta = await sharp(jpeg).metadata();
        const width = meta.width;
        const height = meta.height;
        const unrotated = meta.orientation === undefined || meta.orientation === 1;
        const hasEoi = jpeg.length >= 2 && jpeg.at(-2) === 0xff && jpeg.at(-1) === 0xd9;
        if (meta.format === "jpeg" && unrotated && hasEoi && width !== undefined && height !== undefined && width <= MODEL_IMAGE_EDGE && height <= MODEL_IMAGE_EDGE) {
            return { data: jpeg.toString("base64"), width, height, fullWidth: width, fullHeight: height };
        }
        const { data, info } = await sharp(jpeg).rotate().resize(MODEL_IMAGE_EDGE, MODEL_IMAGE_EDGE, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
        return { data: data.toString("base64"), width: info.width, height: info.height, fullWidth: width ?? info.width, fullHeight: height ?? info.height };
    } catch {
        // a frame that does not decode is said in words, its file still kept for a look by hand
        return undefined;
    }
};

const snapshot = async (deps: CameraToolDeps, input: z.infer<z.ZodObject<typeof SnapshotArgs>>) => {
    const away = outOfReach(deps, input.camera);
    if (away !== undefined) {
        return refused(away);
    }
    const saveTo = input.save === undefined ? undefined : savePath(deps, input.save);
    if (input.save !== undefined && saveTo === undefined) {
        return refused(`"${input.save}" is outside the workspace: name a path inside ${deps.workspaceRoot}.`);
    }
    const withheld = saveTo === undefined ? undefined : await deps.refusal?.(saveTo);
    if (withheld !== undefined) {
        return refused(withheld);
    }
    const taken = await refusable(input.camera, () => deps.broker.snapshot(input.camera, { ...opt("width", input.width), ...opt("height", input.height) }, byOf(deps.conversationId)));
    if ("content" in taken) {
        return taken;
    }
    const [kept, picture] = await Promise.all([
        deps.snapshots.write(input.camera, taken.wallMs, taken.jpeg),
        forModel(taken.jpeg),
        saveTo === undefined
            ? Promise.resolve()
            : mkdir(dirname(saveTo), { recursive: true }).then(() => writeFile(saveTo, taken.jpeg)),
    ]);
    const size = picture === undefined ? "" : ` ${String(picture.fullWidth)}×${String(picture.fullHeight)}${picture.width === picture.fullWidth ? "" : `, shown here at ${String(picture.width)}×${String(picture.height)}`}.`;
    const said =
        `${input.camera}, captured ${new Date(taken.wallMs).toISOString()}${taken.fromStream ? " (the newest frame of a stream already open)" : ""}.${size}\n` +
        `Full JPEG: ${kept}${saveTo === undefined ? "" : `\nSaved to: ${saveTo}`}\n` +
        "What it shows is the owner's room: describe only what the task needs.";
    if (picture === undefined) {
        return ok(`${said}\nThe frame did not decode, so it is not shown; the file is kept as it came.`);
    }
    return { content: [{ type: "text" as const, text: said }, { type: "image" as const, data: picture.data, mimeType: "image/jpeg" }] };
};

const controls = async (deps: CameraToolDeps, input: z.infer<z.ZodObject<typeof ControlsArgs>>) => {
    const away = outOfReach(deps, input.camera);
    if (away !== undefined) {
        return refused(away);
    }
    const set = input.set === undefined || Object.keys(input.set).length === 0 ? undefined : input.set;
    const now = await refusable(input.camera, () => (set === undefined ? deps.broker.controls(input.camera) : deps.broker.setControls(input.camera, set, byOf(deps.conversationId))));
    if ("content" in now) {
        return now;
    }
    const head = set === undefined ? `${input.camera}'s controls:` : `Set ${Object.keys(set).join(", ")} on ${input.camera}. Its controls now:`;
    return ok([head, ...(now.length === 0 ? ["(the camera lists none)"] : now.map(controlLine))].join("\n"));
};

const watch = async (deps: CameraToolDeps, input: z.infer<z.ZodObject<typeof WatchStartArgs>>) => {
    const away = outOfReach(deps, input.camera);
    if (away !== undefined) {
        return refused(away);
    }
    const session = await refusable(input.camera, () => deps.watching.start(input, watchByOf(deps.conversationId)));
    if ("content" in session) {
        return session;
    }
    return ok(`Watching.\n${sessionLine(session)}\nRead what it keeps with \`events\` (id ${session.id}), look at a frame by reading its file, and \`stop\` it when you are done.`);
};

export const createCameraServer = (deps: CameraToolDeps): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "camera",
        tools: [
            sdk().tool(
                "cameras",
                "What cameras this sandbox may see through on the owner's computers, as `<device>:<camera>` (`<device>:default` is that computer's first colour camera), with their sizes and controls while granted. " +
                    `A camera not granted names the card switch that is off and the \`capabilities request\` that asks the owner for it. Opens nothing. ${SHELL_VIDEO}`,
                {},
                async () => {
                    const listed = (await deps.broker.cameras()).filter((camera) => deps.devices.includes(camera.device));
                    return ok(listed.length === 0 ? "No computer this conversation may see through lists a camera." : listed.map(cameraLine).join("\n"));
                },
                { annotations: toolAnnotations("read") },
            ),
            sdk().tool(
                "snapshot",
                `Take one settled frame from a camera and look at it: answered as an image (downscaled to at most ${String(MODEL_IMAGE_EDGE)} px on its longest side), the full JPEG kept under .intentic/records/camera/snapshots/ and at \`save\` if given. ${SEES}`,
                SnapshotArgs,
                async (input) => snapshot(deps, input),
                { annotations: toolAnnotations("read") },
            ),
            sdk().tool(
                "controls",
                "Read a camera's controls (zoom, focus, exposure, pan, tilt, brightness…: each with its range, value and whether the camera sets it itself), and with `set` change some first: a value within range, or `\"auto\"` to hand one back to the camera; all or none. A change alters what the camera sees for every program on that computer: set back what you changed once done.",
                ControlsArgs,
                async (input) => controls(deps, input),
                { annotations: toolAnnotations("write") },
            ),
            sdk().tool(
                "watch",
                `Start a watching session: a frame kept every \`everySeconds\` (a timelapse) and/or whenever \`onChange\` of the picture changed, into a folder of JPEGs with an events file; with \`wakeOnChange\` a change continues this conversation (at most once a minute). ${SEES} ` +
                    "Answers the session's id and where its frames go; it stops by itself at its time limit, when the owner turns the switch off, or when the computer goes away.",
                WatchStartArgs,
                async (input) => watch(deps, input),
                { annotations: toolAnnotations("write") },
            ),
            sdk().tool(
                "events",
                "Read a watching session's events, oldest first: each frame kept (its file, why, how much changed), gaps nothing could be seen in, how it stopped. `since` reads only what came after a time you already read. Look at a frame by reading its file.",
                WatchEventsArgs,
                async ({ id, ...ask }) => {
                    const read = await deps.watching.events(id, ask);
                    return read === undefined ? refused(`No watching session is called "${id}": \`sessions\` lists them.`) : ok(eventsText(read));
                },
                { annotations: toolAnnotations("read") },
            ),
            sdk().tool(
                "stop",
                "Stop a watching session; the computer stops watching (and its camera light goes off) once nothing else here reads that camera. Stop every session you started once its task is done.",
                { id: z.string().min(1).max(64).describe("The session's id.") },
                async ({ id }) => {
                    const session = await deps.watching.stop(id, "asked", deps.conversationId === undefined ? undefined : { kind: "agent", conversationId: deps.conversationId });
                    return session === undefined ? refused(`No watching session is called "${id}".`) : ok(`Stopped.\n${sessionLine(session)}`);
                },
                { annotations: toolAnnotations("write") },
            ),
            sdk().tool(
                "sessions",
                "Every watching session, newest first: running ones with their state and time limit, stopped ones with why, each with where its frames and events are.",
                {},
                async () => {
                    const sessions = await deps.watching.list();
                    return ok(sessions.length === 0 ? "No watching session has run here." : sessions.map(sessionLine).join("\n"));
                },
                { annotations: toolAnnotations("read") },
            ),
        ],
    });
