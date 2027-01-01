import { sandboxShallowRef } from "@intentic/extension-api";
import type { JustApproved } from "../board/queue";

// What this window said yes to in the last moments, so its card stays under the reader's hand for the hold that yes starts,
// with the way to call it back, rather than leaving for Up next as it is pressed. This window's alone: to everyone else, and
// to one that was approved earlier and comes up now, it is simply on its way.

// The daemon's hold of ten seconds, with as much again for the write's way there and the start of the run.
const STANDS_MS = 20_000;

const approved = sandboxShallowRef<JustApproved>(() => new Map());

export const justApproved = (): JustApproved => approved.value;

export const noteApproved = (id: string): void => {
    const now = Date.now();
    approved.value = new Map([...[...approved.value].filter(([, until]) => until > now), [id, now + STANDS_MS]]);
};
