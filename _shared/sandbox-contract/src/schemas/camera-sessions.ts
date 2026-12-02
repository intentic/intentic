import { z } from "zod";
import { DeviceCameraControlSchema } from "./device-camera.js";
import { CameraRefSchema, WatchEventSchema, WatchingIdSchema, WatchingSessionSchema } from "./camera.js";

/* WHAT IS ASKED OF THE CAMERAS AND THEIR WATCHING SESSIONS (2026-12-02; schemas/camera.ts says what a camera, a session
   and its events are). The editor lists cameras and sessions and stops sessions; the owner or a maintainer reads and
   changes a camera's controls, starts a session and reads its events (contracts/camera.contract.ts). Frames themselves
   are raw routes (`GET /camera/snapshot`, `GET /camera/stream`, hosts/camera/camera.routes.ts); an agent does the same
   through its `camera` tools, which take these same inputs. */

const sessionId = () => WatchingIdSchema.describe("The session's id, as the session listing names it.");

export const WatchingIdInputSchema = z.object({ id: sessionId() });
export type WatchingIdInput = z.infer<typeof WatchingIdInputSchema>;

// Newest first: the sessions running now and the ones kept on record.
export const WatchingSessionsSchema = z.object({ sessions: z.array(WatchingSessionSchema) });
export type WatchingSessions = z.infer<typeof WatchingSessionsSchema>;

export const CameraControlsQuerySchema = z.object({ camera: CameraRefSchema.describe("Which camera, as the camera listing names it.") });

// A camera's controls as they stand, after a set when one was asked.
export const CameraControlsSchema = z.object({ camera: CameraRefSchema, controls: z.array(DeviceCameraControlSchema) });
export type CameraControls = z.infer<typeof CameraControlsSchema>;

// The most events one read answers; the rest are `more`.
export const WATCH_EVENTS_MAX = 500;

// A read of a session's events, for the `camera` tools' `events`, which takes these as its arguments.
export const WatchEventsArgs = {
    id: sessionId(),
    since: z.iso.datetime().optional().describe("Only the events after this time (an event's `at`, or a gap's `end`). Left out, from the start."),
    limit: z.int().min(1).max(WATCH_EVENTS_MAX).optional().describe(`At most this many events, oldest first (at most ${String(WATCH_EVENTS_MAX)}).`),
};
export const WatchEventsInputSchema = z.object(WatchEventsArgs);
export type WatchEventsInput = z.infer<typeof WatchEventsInputSchema>;

// The editor's read, spelled as a query string carries it.
export const WatchEventsQuerySchema = z.object({
    id: sessionId(),
    since: z.iso.datetime().optional().describe("Only the events after this time. Left out, from the start."),
    limit: z.coerce.number<number | string>().int().min(1).max(WATCH_EVENTS_MAX).optional().describe("At most this many events, oldest first."),
});
export type WatchEventsQuery = z.input<typeof WatchEventsQuerySchema>;

export const WatchEventsReadSchema = z.object({
    session: WatchingSessionSchema,
    // The events asked for, oldest first.
    events: z.array(WatchEventSchema),
    // More events follow those answered: read again with `since` set to the last one's time.
    more: z.boolean(),
});
export type WatchEventsRead = z.infer<typeof WatchEventsReadSchema>;

// A camera a device stream is open for now, by any reader here (a session, `host-camera`, the editor's preview): what
// shows "watching" on that computer, and its light.
export const CameraLiveSchema = z.object({
    ref: CameraRefSchema,
    readers: z.int().nonnegative(),
    since: z.iso.datetime().optional(),
});
export type CameraLive = z.infer<typeof CameraLiveSchema>;

// What `camera.watch` sends: everything, first as it subscribes and again whenever a session or a stream changes.
export const CameraWatchFrameSchema = z.object({
    sessions: z.array(WatchingSessionSchema),
    live: z.array(CameraLiveSchema),
});
export type CameraWatchFrame = z.infer<typeof CameraWatchFrameSchema>;
