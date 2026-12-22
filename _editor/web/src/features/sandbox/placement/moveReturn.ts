import { parseJsonWith } from "@intentic/base/json";
import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { removeStoredValue, storedValue } from "../../../app/storage/browserStorage";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { type Handover, type HandoverEnd, handoverPatience, handoverProbeDue } from "../../../models/sandbox/devices/placement/handover";
import { followReturn, type ReturnAt, ReturnAtSchema, type ReturnFollow } from "../../../workbench/operations/followReturn";
import type { RestartEnding } from "../../../workbench/operations/operations";
import { keptFollow } from "../../../workbench/operations/operationRestarts";
import { answering } from "../../capabilities/connect/hosts/swapLanding";

// THE MOVE OF THIS WINDOW'S OWN SANDBOX, PAST ITS HANDOVER (2026-12-10). The daemon carrying the move's stream is the
// thing that moves, so from its `handover` the move's run (useSandboxMove.ts) follows the return instead: the sandbox
// going quiet, answering again, then a fresh read of the devices to say where it runs now. The screen that pressed it is
// gone the moment the gate draws the move in its place, which is why the run is the ledger's.
//
// Kept with the run's restart (RestartEnding.follow), since the container serving this page is the thing that moves: a
// reader who reloads mid-move needs the calm state more than anyone.

/** Where a move past its handover ended: on a computer, as the devices list it (or say nothing), or not back in its time. */
export type MoveEnding = { readonly kind: `read`; readonly on: HandoverEnd | undefined } | { readonly kind: `overdue` };

const EndSchema = z.object({ key: z.string(), name: z.string() });
const KeptSchema = z.object({
    slug: z.string(),
    name: z.string(),
    from: EndSchema,
    to: EndSchema,
    progress: z
        .object({
            step: z.string().optional(),
            words: z.string().optional(),
            done: z.number().optional(),
            total: z.number().optional(),
            offline: z.boolean(),
            handover: z.boolean(),
            warmed: z.boolean(),
        })
        .optional(),
    bytes: z.number().optional(),
    expectedMs: z.number().optional(),
    bootedAt: z.number().optional(),
    quietAt: z.number().optional(),
});
type Kept = z.infer<typeof KeptSchema>;

const handoverFrom = (kept: Kept, at: ReturnAt): Handover => ({
    slug: kept.slug,
    name: kept.name,
    from: kept.from,
    to: kept.to,
    progress:
        kept.progress === undefined
            ? undefined
            : { ...kept.progress, step: kept.progress.step, words: kept.progress.words, done: kept.progress.done, total: kept.progress.total },
    bytes: kept.bytes,
    expectedMs: kept.expectedMs,
    bootedAt: kept.bootedAt,
    quietAt: kept.quietAt,
    at,
});

// The move an editor from before 2026-12-21 kept, in a key of its own: read once by the page that takes over from it.
const OLD_KEY = `intentic.move.handover`;
const OLD_GOOD_FOR_MS = 2 * 60 * 60_000;
const OldSchema = KeptSchema.extend({ sandbox: z.string(), startedAt: z.number(), phase: z.enum([`leaving`, `away`, `checking`]) });
const oldKept = (sandbox: string): Handover | undefined => {
    const old = parseJsonWith(storedValue(OLD_KEY) ?? `null`, OldSchema);
    if (old !== undefined && old.sandbox !== sandbox && Date.now() - old.startedAt <= OLD_GOOD_FOR_MS) {
        return undefined;
    }
    removeStoredValue(OLD_KEY);
    if (old === undefined || Date.now() - old.startedAt > OLD_GOOD_FOR_MS) {
        return undefined;
    }
    const phase = old.phase === `checking` ? `back` : old.phase;
    return handoverFrom(old, { phase, work: `over`, wentDown: phase !== `leaving`, startedAt: old.startedAt, since: old.quietAt ?? old.startedAt });
};

/** The move of `sandbox` a page before this one was following, under a run's key starting with `scope`. */
export const keptHandover = (sandbox: string, scope: string): Handover | undefined => {
    const kept = KeptSchema.extend({ at: ReturnAtSchema }).safeParse(keptFollow(sandbox, `${scope}/`));
    return kept.success ? handoverFrom(kept.data, kept.data.at) : oldKept(sandbox);
};

/** A move's restart, as every surface that reads a silence this browser asked for says it, and what a reload goes on from. */
const endingOf = (sandbox: string, handover: Handover): RestartEnding => ({
    sandbox,
    quiet: { title: t(`sandbox.placement.handover.title`, { to: handover.to.name }), detail: t(`sandbox.placement.handover.reconnects`) },
    follow: handover,
});

// Where the sandbox runs by a fresh read of the devices, as the sandbox that moved reads them: the computer whose engine
// lists it running.
const locate = async (sandbox: string, slug: string): Promise<HandoverEnd | undefined> => {
    const answer = await queryClient.fetchQuery({ ...sandboxScopeOf(sandbox).query(`system.devices`), staleTime: 0, retry: false });
    const machine = machinesOf(answer.devices).find((held) =>
        held.environments.some((device) => (device.sandboxes ?? []).some((box) => box.slug === slug && box.running)),
    );
    return machine === undefined ? undefined : { key: machine.key, name: machine.label };
};

/** Follows a move from its handover (or on from where a page before this one was) until it is known where it runs. */
export const followMoveReturn = (
    sandbox: string,
    started: Handover,
    moved: (now: Handover, ending: RestartEnding) => void,
): ReturnFollow<MoveEnding> => {
    let now = started;
    const read = async (): Promise<HandoverEnd | undefined> => locate(sandbox, now.slug);
    const { reachable } = useSandbox();
    const follow = followReturn<MoveEnding>({
        // The window's connection is to the sandbox on screen: once another one is, it says nothing of this one.
        reachable: () => (activeSandboxId.value === sandbox ? reachable.value : undefined),
        from: started.at,
        patience: handoverPatience(started),
        // The window behind another one is still the one waiting, and what answers may be the new daemon before the page's
        // own connection has found it.
        asksAway: true,
        moved: (at) => {
            now = { ...now, at, quietAt: at.phase === `away` ? at.since : now.quietAt };
            moved(now, endingOf(sandbox, now));
        },
        landed: async (at) => {
            // Back, wherever it runs is the answer; while no list says, it is looked at again.
            if (at.phase === `back`) {
                const on = await read();
                return on === undefined ? undefined : { kind: `read`, on };
            }
            if (!handoverProbeDue(now, Date.now())) {
                return undefined;
            }
            // Before a return is heard, whether a daemon booted since the handover answers. With no boot to compare (a daemon
            // older than `running`, or one that stopped before it was read) the old computer still listing it may only mean
            // it has not stopped yet, so only the new one listing it settles anything.
            if (now.bootedAt === undefined) {
                const on = await read();
                return on?.key === now.to.key ? { kind: `read`, on } : undefined;
            }
            const running = await answering();
            if (running !== undefined && running.bootedAt !== now.bootedAt) {
                follow.answered();
            }
            return undefined;
        },
        // The old daemon never going quiet: where it runs is read anyway. Never back: the usual outage reading takes over.
        // Back, and no list says where: it is taken as landed.
        gaveUp: ({ phase }) => (phase === `leaving` ? undefined : phase === `away` ? { kind: `overdue` } : { kind: `read`, on: undefined }),
    });
    return follow;
};
