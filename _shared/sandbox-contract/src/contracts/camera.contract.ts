import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { CamerasSchema, ControlsInputSchema, WatchingSessionSchema, WatchStartInputSchema } from "../schemas/camera.js";
import {
    CameraControlsQuerySchema,
    CameraControlsSchema,
    CameraWatchFrameSchema,
    WatchEventsQuerySchema,
    WatchEventsReadSchema,
    WatchingIdInputSchema,
    WatchingSessionsSchema,
} from "../schemas/camera-sessions.js";

/* THE OWNER'S COMPUTERS' CAMERAS, FOR THE EDITOR (2026-12-02; schemas/camera.ts). What the sandbox may see and is
   seeing, a camera's controls, the watching sessions that keep frames, what each one kept, and the stop that ends one.
   Frames are not here: a snapshot and the live MJPEG preview are raw routes (`GET /camera/snapshot`, `GET /camera/stream`,
   hosts/camera/camera.routes.ts), held to the same floor as reading a session. An agent does all of it through its
   `camera` tools and `host-camera`, which hold to the same rules. */

// Seeing what cameras there are and which are open is anyone's who sees the sandbox: a computer showing "watching"
// should never be a secret.
const seeRoute = procedure.meta({ floor: "viewer" });

// Reading or changing a camera's controls opens the device on the owner's computer, and a change alters what it sees:
// the owner or a maintainer, in person.
const controlsRoute = procedure.meta({ floor: "maintainer", panel: false, control: "never" });

// Starting one looks into the owner's real room: the owner or a maintainer, in person, never a program's credential.
const startRoute = procedure.meta({ panel: false, control: "never" });

// Reading one is what the camera saw: the owner or a maintainer, as starting one is.
const readRoute = procedure.meta({ floor: "maintainer", panel: false, control: "never" });

// Ending one is always safe, so anyone who sees the sandbox may.
const stopRoute = procedure.meta({ floor: "viewer" });

export const cameraContract = {
    cameras: seeRoute
        .route({
            method: "GET",
            path: "/system/camera/cameras",
            summary: "What cameras this sandbox may see through on the owner's computers",
            description:
                "Every camera of each connected computer whose agent can lend them, granted or not. One that cannot be opened says why in `reason`, naming the card switch to turn on by its label, or the computer offline. Asks each computer whose connection is up for its listing (formats and controls with it while granted); one that is not is listed from its card as `<device>:default`.",
        })
        .output(CamerasSchema),
    controls: controlsRoute
        .route({
            method: "GET",
            path: "/system/camera/controls",
            summary: "A camera's controls as they stand",
            description: "Zoom, focus, exposure, pan, tilt and the rest the camera has, each with its range, value and whether the camera sets it itself. Opens the device on the computer, never its capture. The owner or a maintainer only.",
        })
        .input(CameraControlsQuerySchema)
        .output(CameraControlsSchema),
    setControls: controlsRoute
        .route({
            method: "POST",
            path: "/system/camera/controls",
            summary: "Change a camera's controls",
            description:
                "Sets each control named to a value within its range, or `auto` to hand it back to the camera; all or none, in the order given. Answers the controls as they stand after. The owner or a maintainer only. Recorded in the audit log.",
        })
        .input(ControlsInputSchema)
        .output(CameraControlsSchema),
    sessions: seeRoute
        .route({
            method: "GET",
            path: "/system/camera/sessions",
            summary: "Watching sessions, running and kept",
            description:
                "Every watching session, newest first: the ones watching now and the ones kept on record until `camera.keepFramesDays` removes them, each with its camera, who started it, its state, why it stopped, how many frames it kept and where they are.",
        })
        .output(WatchingSessionsSchema),
    start: startRoute
        .route({
            method: "POST",
            path: "/system/camera/sessions",
            summary: "Start watching a computer's camera",
            description:
                "Opens the camera on its computer, which shows that it is watching (and lights the camera) for as long as the session runs, and keeps a frame every `everySeconds` and whenever the picture changes past `onChange`. Refused when the card's switch is off or the computer is offline. Stops by itself after `maxMinutes` (else `camera.maxWatchMinutes`), when the switch goes off, or when the stream cannot be had back. The owner or a maintainer only. Recorded in the audit log.",
        })
        .input(WatchStartInputSchema)
        .output(WatchingSessionSchema),
    events: readRoute
        .route({
            method: "GET",
            path: "/system/camera/sessions/{id}/events",
            summary: "Read a watching session's events",
            description:
                "The session's events after `since`, oldest first: each frame kept and why (the time, a change's share of the picture), gaps nothing could be seen in, and how it stopped. `more` says further events follow: read again from the last one's time. The frames are files in the session's `framesDir`. The owner or a maintainer only.",
        })
        .input(WatchEventsQuerySchema)
        .output(WatchEventsReadSchema),
    stop: stopRoute
        .route({
            method: "POST",
            path: "/system/camera/sessions/{id}/stop",
            summary: "Stop a watching session",
            description: "Ends the session; the computer stops watching once nothing else here reads that camera. Stopping one that already stopped answers it as it is. Recorded in the audit log.",
        })
        .input(WatchingIdInputSchema)
        .output(WatchingSessionSchema),
    watch: procedure
        .meta({ floor: "viewer", stream: true })
        .route({
            method: "GET",
            path: "/system/camera/watch",
            summary: "Follow watching sessions and which cameras are open",
            description:
                "Every session and every camera a computer is being watched through now (by a session, `host-camera`, an agent's snapshot or the editor's preview), first as you subscribe and again whenever one starts, changes state, keeps a frame or stops.",
        })
        .output(streamOf(CameraWatchFrameSchema)),
};
