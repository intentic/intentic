import type { AudioWatchFrame } from "@intentic/sandbox-contract/schemas/audio-sessions";
import type { ShallowRef } from "vue";
import { sharedWatch } from "../live/watchStream";
import { audioApi } from "./audioApi";

// WHAT THE SANDBOX IS HEARING, KEPT LIVE (2026-12-01): one `audio.watch` stream to a sandbox for as long as anything on
// screen reads it (the rail's sensing tile, which every sandbox shell draws, and the device page), holding its last
// frame. The stream's following, retries and sharing are live/watchStream.ts's, which the cameras' watch uses too.

/** The live listening frame of the sandbox on screen, held for as long as the calling component lives. */
export const useListening: () => ShallowRef<AudioWatchFrame | undefined> = sharedWatch(`audio.watch`, audioApi.watch);
