import { setTimeout as sleep } from "node:timers/promises";
import type { Log } from "@intentic/local-agent";
import type { Dialed } from "../../daemon-base.js";
import { noteStateCopy, type Pairing, pairingKey, setChangeSignal } from "../config.js";
import { syncHeld } from "../holds.js";
import { flushSession, sessionName } from "../mutagen.js";
import { createStateCopies, makeStateCopy } from "./state-copy.js";
import { createFlusher, createFollowers, fetchSyncChanges, FLUSH_TIMING, followSyncChanges } from "./sync-changes.js";

// The mirror watcher's side of the change signal (sync-changes.ts): one follow per sandbox whose files this device
// syncs, fed each pass with where that sandbox is dialled and its pairing, and a flush of the workspace session while
// nothing holds it. A sandbox that starts or stops pushing has that recorded (config.ts `changeSignalSince`) and its
// pairing put back on the watcher's pending list, whose retry brings the session to the interval the record now asks for
// (mutagen.ts sandboxPollSeconds), from a settled state. What the signal says of the sandbox's own state goes to its
// copies (state-copy.ts), which the passes move on too.

export interface ChangeFollow {
    readonly update: (dialed: readonly Dialed<Pairing>[]) => void;
    readonly stopAll: () => void;
}

// The workspace session a sandbox's signal flushes, unless something holds it. Never the state copy's, which runs only
// when the sandbox offers one (state-copy.ts).
export const flushTarget = (pairing: Pairing, now: number): string | undefined =>
    pairing.mode === "sync" && pairing.localDir !== undefined && !syncHeld(pairing, now) ? sessionName(pairingKey(pairing)) : undefined;

// What a pass hands the follows: the sandboxes that sync files, have a token to ask with, and are not said to be gone.
export const followedSandboxes = (dialed: readonly Dialed<Pairing>[]): Map<string, Dialed<Pairing>> =>
    new Map(
        dialed
            .filter(({ pairing }) => pairing.mode === "sync" && pairing.syncToken !== undefined && pairing.goneSince === undefined)
            .map((held) => [held.pairing.sandboxId, held]),
    );

// Every follow ends with `run`, the watcher run that made them.
export const createChangeFollow = (mutagen: string, pending: Set<string>, say: Log, run: AbortSignal): ChangeFollow => {
    let latest = new Map<string, Dialed<Pairing>>();
    // What each sandbox was last recorded as, so an answer writes the state file only when it moved.
    const recorded = new Map<string, boolean>();
    const record = async (sandboxId: string, pushes: boolean): Promise<void> => {
        const pairing = latest.get(sandboxId)?.pairing;
        const known = recorded.get(sandboxId) ?? (pairing && pairing.changeSignalSince !== undefined);
        if (known === pushes) {
            return;
        }
        recorded.set(sandboxId, pushes);
        if (await setChangeSignal(sandboxId, pushes)) {
            pending.add(sandboxId);
            say(
                pushes
                    ? `  ${sandboxId}: the sandbox says when its files change, so file sync follows that and scans it only as a backstop`
                    : `  ${sandboxId}: the sandbox no longer says when its files change, so file sync scans it every 2 seconds again`,
            );
        }
    };
    const copies = createStateCopies({
        pairing: (sandboxId) => latest.get(sandboxId)?.pairing,
        note: noteStateCopy,
        copy: async (pairing) => await makeStateCopy(mutagen, pairing, say),
        say,
        now: Date.now,
    });
    const followers = createFollowers((sandboxId, signal) => {
        const flusher = createFlusher(
            async () => {
                const pairing = latest.get(sandboxId)?.pairing;
                const name = pairing && flushTarget(pairing, Date.now());
                if (name !== undefined) {
                    await flushSession(mutagen, name);
                }
            },
            FLUSH_TIMING,
            say,
        );
        void followSyncChanges(
            {
                target: () => {
                    const held = latest.get(sandboxId);
                    const syncToken = held?.pairing.syncToken;
                    return held === undefined || syncToken === undefined ? undefined : { base: held.base, syncToken };
                },
                ask: fetchSyncChanges,
                changed: flusher.request,
                stateCopy: (said) => copies.said(sandboxId, said),
                lost: () => copies.lost(sandboxId),
                supported: (pushes) => void record(sandboxId, pushes).catch(() => recorded.delete(sandboxId)),
                wait: async (ms, waitSignal) => await sleep(ms, undefined, { signal: waitSignal }),
            },
            signal,
        );
        return flusher.stop;
    });
    run.addEventListener("abort", () => followers.stopAll(), { once: true });
    return {
        update: (dialed) => {
            latest = followedSandboxes(dialed);
            followers.reconcile([...latest.keys()]);
            copies.pass();
        },
        stopAll: followers.stopAll,
    };
};
