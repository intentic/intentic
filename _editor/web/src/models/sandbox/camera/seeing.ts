import { type Camera, parseCameraRef, type WatchingSession, type WatchEvent } from "@intentic/sandbox-contract/schemas/camera";
import type { CameraWatchFrame } from "@intentic/sandbox-contract/schemas/camera-sessions";
import type { DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { STATE_DIR } from "@intentic/constants";
import { formatClock, formatElapsed, formatPercent, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// WHAT IS BEING SEEN, AS THE EDITOR SAYS IT (2026-12-02): the sensing indicator's list and the device page's marks, out of
// the frame `camera.watch` sends, the camera's counterpart of hearing.ts. A session is a watch someone started, keeping
// frames; this window's own preview is the person's, and stops from here; a stream is a camera a program here reads
// (`host-camera`, an agent's snapshot, another window's preview), which lights the camera on the computer just the same
// and so is listed too, without a stop, since nothing in this window owns it. Pure: the frame comes in, the words go out.

export type Seeing =
    | { readonly kind: `session`; readonly ref: string; readonly device: string; readonly label: string; readonly session: WatchingSession }
    | { readonly kind: `preview`; readonly ref: string; readonly device: string; readonly label: string; readonly since: number }
    | { readonly kind: `stream`; readonly ref: string; readonly device: string; readonly label: string; readonly since?: string | undefined; readonly readers: number };

/** A preview this window has open: the camera, its name, and since when. */
export interface OwnPreview {
    readonly ref: string;
    readonly label: string;
    readonly since: number;
}

export const watchingRunning = (session: WatchingSession): boolean => session.state !== `stopped`;

export const cameraDevice = (ref: string): string => parseCameraRef(ref)?.device ?? ref;

/** A camera named only by its ref in words: `default` as the computer's default camera, an id by the name it was made from
 * (`asus-fhd-webcam-3f2a1c` reads `asus fhd webcam`). */
const cameraWords = (ref: string): string => {
    const camera = parseCameraRef(ref)?.camera ?? ref;
    return camera === `default` ? t(`sandbox.watching.defaultCamera`) : camera.replace(/-[0-9a-f]{6}$/u, ``).replaceAll(`-`, ` `);
};

/** `rog — ASUS FHD webcam`: the computer, then which of its cameras. */
export const seeingName = (seeing: Pick<Seeing, `device` | `label`>): string => `${seeing.device} — ${seeing.label}`;

/**
 * Everything being seen now: the running sessions newest first, this window's previews, then the cameras read by programs
 * here. A camera a session watches and something else reads too is listed twice, since stopping the session leaves the
 * camera on for the other reader.
 */
export const seeingsOf = (frame: CameraWatchFrame | undefined, previews: readonly OwnPreview[] = []): Seeing[] => {
    const sessions = (frame?.sessions ?? []).filter(watchingRunning);
    const counted = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const session of sessions) {
        counted.set(session.camera, (counted.get(session.camera) ?? 0) + 1);
        labels.set(session.camera, session.label);
    }
    for (const preview of previews) {
        counted.set(preview.ref, (counted.get(preview.ref) ?? 0) + 1);
        labels.set(preview.ref, preview.label);
    }
    const streams = (frame?.live ?? []).flatMap((live) => {
        const readers = live.readers - (counted.get(live.ref) ?? 0);
        const label = labels.get(live.ref) ?? cameraWords(live.ref);
        return readers > 0 ? [{ kind: `stream` as const, ref: live.ref, device: cameraDevice(live.ref), label, since: live.since, readers }] : [];
    });
    return [
        ...sessions.map((session) => ({ kind: `session` as const, ref: session.camera, device: cameraDevice(session.camera), label: session.label, session })),
        ...previews.map((preview) => ({ kind: `preview` as const, ref: preview.ref, device: cameraDevice(preview.ref), label: preview.label, since: preview.since })),
        ...streams,
    ];
};

/** The cameras of one computer, which the sandbox names by its connections and its card. */
export const camerasOf = (cameras: readonly Camera[], names: ReadonlySet<string>): Camera[] => cameras.filter((camera) => names.has(camera.device));

/** The computer's default camera among its listed ones: its first available colour camera, as the computer orders them. */
const defaultOf = (cameras: readonly Camera[], device: string): Camera | undefined =>
    cameras.find((camera) => camera.device === device && camera.kind === `color` && camera.available) ??
    cameras.find((camera) => camera.device === device && camera.kind === `color`);

/** Whether `ref` names `camera`: its own ref, or `<device>:default` while it is that computer's default. */
export const refNames = (ref: string, camera: Camera, cameras: readonly Camera[]): boolean =>
    ref === camera.ref || (ref === `${camera.device}:default` && defaultOf(cameras, camera.device)?.ref === camera.ref);

/** How many read `camera` here now, by the watch's frame (fresher than the listing), the listing's count before one. */
export const readersOn = (camera: Camera, cameras: readonly Camera[], frame: CameraWatchFrame | undefined): number =>
    frame === undefined ? camera.readers : frame.live.filter((live) => refNames(live.ref, camera, cameras)).reduce((sum, live) => sum + live.readers, 0);

/** The sessions of one computer's cameras, newest first: the running ones, then the ones kept on record. */
export const sessionsOf = (sessions: readonly WatchingSession[], names: ReadonlySet<string>): WatchingSession[] =>
    sessions
        .filter((session) => names.has(cameraDevice(session.camera)))
        .toSorted((a, b) => Number(watchingRunning(b)) - Number(watchingRunning(a)) || Date.parse(b.startedAt) - Date.parse(a.startedAt));

/** What a session keeps, in a few words: `every 10 s · changes past 5 %`. */
export const keepsWords = (session: Pick<WatchingSession, `everySeconds` | `onChange`>): string[] => [
    ...(session.everySeconds === undefined ? [] : [t(`sandbox.watching.every`, { time: formatElapsed(session.everySeconds) })]),
    ...(session.onChange === undefined ? [] : [t(`sandbox.watching.changes`, { share: formatPercent(session.onChange * 100) })]),
];

/** A session's state when it is not simply watching: starting, or waiting for a dropped stream to come back. */
const stateWords = (session: WatchingSession): string | undefined => {
    switch (session.state) {
        case `starting`:
            return t(`sandbox.watching.starting`);
        case `reconnecting`:
            return t(`sandbox.watching.reconnecting`);
        case `watching`:
        case `stopped`:
            return undefined;
    }
};

/**
 * A running session's facts after who started it: its state when it is not plain watching, how long it has run, when
 * it stops by itself, and how many frames it has kept. `12m · stops at 16:00 · 40 frames kept`.
 */
export const watchingFacts = (session: WatchingSession, now: number, brief = false): string[] => {
    const state = stateWords(session);
    return [
        ...(state === undefined ? [] : [state]),
        formatElapsed((now - Date.parse(session.startedAt)) / 1000),
        ...(brief
            ? []
            : [
                  t(`sandbox.watching.stopsAt`, { time: formatClock(Date.parse(session.endsAt)) }),
                  t(`sandbox.watching.frames`, { count: session.frames }, session.frames),
              ]),
    ];
};

const STOPPED = {
    asked: `sandbox.watching.stoppedAsked`,
    "time-limit": `sandbox.watching.stoppedTime`,
    revoked: `sandbox.watching.stoppedRevoked`,
    lost: `sandbox.watching.stoppedLost`,
    error: `sandbox.watching.stoppedError`,
} as const satisfies Record<NonNullable<WatchingSession[`stopReason`]>, string>;

/** Why and when a session stopped, and what it kept: `Stopped · 2h ago · 40 frames kept`. */
export const stoppedWords = (session: WatchingSession, now: number = Date.now(), brief = false): string[] => [
    // Stopped as asked is what a row with no Stop already says; any other end is news.
    ...(brief && (session.stopReason ?? `asked`) === `asked` ? [] : [t(STOPPED[session.stopReason ?? `asked`])]),
    ...(session.stoppedAt === undefined ? [] : [timeAgo(Date.parse(session.stoppedAt), { now, days: brief })]),
    ...(brief ? [] : [t(`sandbox.watching.frames`, { count: session.frames }, session.frames)]),
];

/** Where a session's frames are, as a path in the workspace the file routes read (`.intentic/records/…`), which the
 * daemon reports from its own root. */
export const framesFolder = (session: Pick<WatchingSession, `framesDir`>): string => {
    const at = session.framesDir.indexOf(`/${STATE_DIR}/`);
    return at < 0 ? session.framesDir : session.framesDir.slice(at + 1);
};

/** An event's moment, the one a read's `since` compares: a gap's end, every other event's own time. */
export const eventTime = (event: WatchEvent): string => (event.type === `gap` ? event.end : event.at);

/** A control's value in words: a menu's choice by its label, a switch on or off, a number with its unit. */
export const controlWords = (control: Pick<DeviceCameraControl, `type` | `options` | `unit`>, value: number): string => {
    switch (control.type) {
        case `menu`:
            return control.options?.find((option) => option.value === value)?.label ?? String(value);
        case `boolean`:
            return t(value === 0 ? `sandbox.deviceCamera.valueOff` : `sandbox.deviceCamera.valueOn`);
        case `range`:
            return control.unit === undefined ? String(value) : `${String(value)} ${control.unit}`;
    }
};

/** How far along its range a value is, for a slider's filled part. */
export const rangeFill = (control: Pick<DeviceCameraControl, `min` | `max`>, value: number): string =>
    control.max <= control.min ? `0%` : `${String(Math.round(((value - control.min) / (control.max - control.min)) * 100))}%`;

/** What every control is set to for "Reset": back to the camera's own hand where it has one, else its default. */
export const resetSet = (controls: readonly DeviceCameraControl[]): Record<string, number | `auto`> =>
    Object.fromEntries(controls.map((control) => [control.id, control.autoCapable ? (`auto` as const) : control.default]));
