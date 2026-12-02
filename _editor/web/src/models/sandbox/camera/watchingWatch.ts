import type { CameraWatchFrame } from "@intentic/sandbox-contract/schemas/camera-sessions";
import type { ShallowRef } from "vue";
import { watchPerScope } from "../live/watchStream";
import { cameraApiOf } from "./cameraApi";

// WHAT THE SANDBOX IS SEEING, KEPT LIVE (2026-12-02): one `camera.watch` stream to a sandbox for as long as anything on
// screen reads it (the rail's sensing tile and the device page), holding its last frame: every watching session, and
// every camera a computer is being watched through now. Followed, retried and shared as the sound's is
// (live/watchStream.ts).

/** The live camera frame of the sandbox the calling component stands in, held for as long as the component lives. */
export const useWatching: () => ShallowRef<CameraWatchFrame | undefined> = watchPerScope(`camera.watch`, (scope, signal) => cameraApiOf(scope).watch(signal));
