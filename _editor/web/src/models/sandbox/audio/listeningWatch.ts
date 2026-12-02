import type { AudioWatchFrame } from "@intentic/sandbox-contract/schemas/audio-sessions";
import type { ShallowRef } from "vue";
import { createWatchStore, followWatch, retryDelay, type WatchSeams, type WatchStore, watchPerScope } from "../live/watchStream";
import { audioApiOf } from "./audioApi";

// WHAT THE SANDBOX IS HEARING, KEPT LIVE (2026-12-01): one `audio.watch` stream to a sandbox for as long as anything on
// screen reads it (the rail's sensing tile, which every sandbox shell draws, and the device page), holding its last
// frame. The stream's following, retries and sharing are live/watchStream.ts's, which the cameras' watch uses too.

export type ListeningSeams = WatchSeams<AudioWatchFrame>;
export type ListeningStore = WatchStore<AudioWatchFrame>;
export { retryDelay };

/** Follows the audio watch until `signal` ends (live/watchStream.ts `followWatch`). */
export const followListening = (seams: ListeningSeams, signal: AbortSignal, onFrame: (frame: AudioWatchFrame | undefined) => void): Promise<void> =>
    followWatch(seams, signal, onFrame);

/** A store over its seams: `follow(key)` with a sandbox's key starts following it, with undefined stops. */
export const createListeningStore = (seams: ListeningSeams): ListeningStore => createWatchStore(seams);

/** The live listening frame of the sandbox the calling component stands in, held for as long as the component lives. */
export const useListening: () => ShallowRef<AudioWatchFrame | undefined> = watchPerScope(`audio.watch`, (scope, signal) => audioApiOf(scope).watch(signal));
