import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { parseJsonWith } from "@intentic/base/json";
import { computed, type ComputedRef, shallowRef, watch } from "vue";
import { z } from "zod";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { removeStoredValue, storedValue, storeValue } from "../../../app/storage/browserStorage";
import { sandboxScopeOf } from "../../../client/sandbox/scope/useSandboxScope";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { answering } from "../../capabilities/connect/hosts/swapLanding";
import { expectRestart } from "../../../models/sandbox/live/sandboxRestart";
import {
    beginHandover,
    type Handover,
    type HandoverEnd,
    type HandoverEvent,
    handoverProbeDue,
    handoverReceipt,
    handoverShown,
    type HandoverStart,
    stepHandover,
} from "../../../models/sandbox/devices/placement/handover";
import { useNotifications } from "../../../workbench/notifications/notifications";

// THE MOVE OF THIS WINDOW'S OWN SANDBOX, KEPT AND FOLLOWED FROM THE ROOT (2026-12-10). The run that pressed it ends at the
// daemon's `handover` (useSandboxMove.ts arms this), and the screen that pressed it is gone the moment the gate draws the
// move in its place, so the following is the session's (a runner, shell/editorRunners.ts): the sandbox going quiet, answering again,
// then one fresh read of the devices to say where it runs now (models/sandbox/devices/placement/handover.ts decides).
//
// Kept in storage like the restart ledger, since the container serving this page is the thing that moves: a reader who
// reloads mid-move needs the calm state more than anyone. The restart ledger is armed beside it, so every surface that
// already reads a silence this browser asked for (the recovery panel's patience, the phone's tile) reads this one too.

const KEY = `intentic.move.handover`;
// A record from a tab closed mid-move describes a move nobody is waiting for after this long.
const GOOD_FOR_MS = 2 * 60 * 60_000;
// How often, and how many times, the devices are asked where it runs before the page gives up on a location; the same
// gap spaces the looks for a return too quiet to be heard.
const LOCATE_TRIES = 6;
const LOCATE_GAP_MS = 5_000;

const EndSchema = z.object({ key: z.string(), name: z.string() });
const StoredSchema = z.object({
    sandbox: z.string(),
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
    startedAt: z.number(),
    // Only a move still under way is kept; a settled one has nothing left to draw.
    phase: z.enum([`leaving`, `away`, `checking`]),
    quietAt: z.number().optional(),
    bootedAt: z.number().optional(),
});

// Storage is shared with every build that ever ran in this browser: a record is parsed, not trusted.
const readStored = (): Handover | undefined => {
    const stored = parseJsonWith(storedValue(KEY) ?? `null`, StoredSchema);
    if (stored === undefined || Date.now() - stored.startedAt > GOOD_FOR_MS) {
        removeStoredValue(KEY);
        return undefined;
    }
    const progress = stored.progress;
    return {
        sandbox: stored.sandbox,
        slug: stored.slug,
        name: stored.name,
        from: stored.from,
        to: stored.to,
        progress:
            progress === undefined
                ? undefined
                : {
                      step: progress.step,
                      words: progress.words,
                      done: progress.done,
                      total: progress.total,
                      offline: progress.offline,
                      handover: progress.handover,
                      warmed: progress.warmed,
                  },
        bytes: stored.bytes,
        expectedMs: stored.expectedMs,
        startedAt: stored.startedAt,
        phase: stored.phase,
        quietAt: stored.quietAt,
        found: undefined,
        refusal: undefined,
        bootedAt: stored.bootedAt,
    };
};

// allow(module-state): the one move of this window's own sandbox, kept across a reload on purpose
const current = shallowRef<Handover | undefined>(readStored());
// allow(module-state): the restart ledger's claim for that move, ended with it
let endRestart: (() => void) | undefined;
// allow(module-state): puts the pressing run's "coming back" line away once the move is read; page memory only, since a
// reload took that run with it
let putAway: (() => void) | undefined;

const write = (next: Handover | undefined): void => {
    current.value = next;
    if (next === undefined || !handoverShown(next)) {
        removeStoredValue(KEY);
        return;
    }
    storeValue(KEY, JSON.stringify(next));
};

const claimRestart = (handover: Handover): void => {
    endRestart?.();
    const title = t(`sandbox.placement.handover.title`, { to: handover.to.name });
    endRestart = expectRestart({
        sandbox: handover.sandbox,
        id: `move`,
        what: title,
        quiet: { title, detail: t(`sandbox.placement.handover.reconnects`) },
        untilAnswered: true,
    });
};

/** The stream said `handover`: the sandbox serving this page is about to stop and cross. `done` puts the run that
 * pressed it away once where it runs is read. */
export const armHandover = (start: HandoverStart, done?: () => void): void => {
    const handover = beginHandover(start);
    putAway = done;
    write(handover);
    claimRestart(handover);
};

/** One event for the move in flight, if there is one. */
export const tellHandover = (event: HandoverEvent): void => {
    const handover = current.value;
    if (handover !== undefined) {
        write(stepHandover(handover, event));
    }
};

/** The active sandbox's move while the window draws it in place of the page. */
export const useHandover = (): ComputedRef<Handover | undefined> =>
    computed(() => {
        const handover = current.value;
        // allow(sandbox-scope): the move drawn is the window's own sandbox's, in front of its page, which a switch replaces
        return handover !== undefined && handover.sandbox === activeSandboxId.value && handoverShown(handover) ? handover : undefined;
    });

// Where the sandbox runs by a fresh read of the devices, as the sandbox that moved reads them: the computer whose engine
// lists it running.
const locate = async (handover: Handover): Promise<HandoverEnd | undefined> => {
    const answer = await queryClient.fetchQuery({ ...sandboxScopeOf(handover.sandbox).query(`system.devices`), staleTime: 0, retry: false });
    const machine = machinesOf(answer.devices).find((held) =>
        held.environments.some((device) => (device.sandboxes ?? []).some((box) => box.slug === handover.slug && box.running)),
    );
    return machine === undefined ? undefined : { key: machine.key, name: machine.label };
};

// Back, where it runs: nothing while no list says, until the last look, which says it is not known.
const located = async (handover: Handover, last: boolean): Promise<HandoverEvent | undefined> => {
    // allow(silent-catch): an unread list is the sandbox still finding its feet, looked at again on the clock
    const on = await locate(handover).catch(() => undefined);
    return on !== undefined || last ? { kind: `located`, on } : undefined;
};

// Before a return is heard: whether a daemon booted since the handover answers; with no boot to compare (a daemon older
// than `running`, or one that stopped before it was read) only a landing on the new computer can be told, by where the
// devices list it.
const probe = async (handover: Handover): Promise<HandoverEvent | undefined> => {
    if (handover.bootedAt === undefined) {
        return located(handover, false);
    }
    // allow(silent-catch): no answer is the move still under way, looked at again on the clock
    const running = await answering().catch(() => undefined);
    return running !== undefined && running.bootedAt !== handover.bootedAt ? { kind: `booted` } : undefined;
};

export const startHandoverWatch = (): void => {
    const { reachable } = useSandbox();
    const { report } = useNotifications();
    const active = useHandover();

    // The silence and the return, as the connection says them. Immediate, so a tab reloaded mid-move reads the state
    // it opened into.
    watch(
        // allow(sandbox-scope): the window's connection is to its active sandbox, the only one a move of its own carries
        [reachable, activeSandboxId],
        ([up, id]) => {
            if (current.value?.sandbox === id) {
                tellHandover(up ? { kind: `answered`, at: Date.now() } : { kind: `quiet`, at: Date.now() });
            }
        },
        { immediate: true },
    );

    // One look at a time. Before a return is heard, past the plan's estimate, what answers: a gap too short for the
    // connection to notice. Once back, where it runs: at once, then on the clock, LOCATE_TRIES looks in all.
    let looking = false;
    let lookedAt = 0;
    let tries = 0;
    const look = (handover: Handover, at: number): void => {
        looking = true;
        lookedAt = at;
        const checking = handover.phase === `checking`;
        tries = checking ? tries + 1 : 0;
        void (checking ? located(handover, tries >= LOCATE_TRIES) : probe(handover)).then((event) => {
            looking = false;
            if (event !== undefined && current.value?.sandbox === handover.sandbox) {
                tellHandover(event);
            }
        });
    };

    // The clock that ends a wait (the old daemon never going quiet, the move never coming back) and spaces the looks.
    // It runs in a hidden tab too: the window behind another one is still the one waiting.
    const now = useNow(
        computed(() => active.value !== undefined),
        1_000,
        { whileHidden: true },
    );
    watch(now, (at) => {
        const handover = active.value;
        if (handover === undefined) {
            return;
        }
        tellHandover({ kind: `tick`, at });
        const due = handover.phase === `checking` ? tries < LOCATE_TRIES : handoverProbeDue(handover, at);
        if (!looking && due && at - lookedAt >= LOCATE_GAP_MS) {
            look(handover, at);
        }
    });
    watch(
        () => current.value?.phase,
        (phase) => {
            const handover = current.value;
            tries = 0;
            if (phase === `checking` && handover !== undefined && !looking) {
                look(handover, Date.now());
            }
        },
        { immediate: true },
    );

    // Settled: say where it runs, put the run's "coming back" line away, and let go of the silence it explained. A
    // refusal said before the stop is the run's own failure, which its card and the ledger's receipt already say.
    watch(
        () => current.value?.phase,
        (phase) => {
            const handover = current.value;
            if (handover === undefined || handoverShown(handover) || phase === undefined) {
                return;
            }
            const receipt = handover.refusal === undefined ? handoverReceipt(handover) : undefined;
            if (receipt !== undefined) {
                report(receipt);
            }
            if (handover.refusal === undefined) {
                putAway?.();
            }
            putAway = undefined;
            void queryClient.invalidateQueries({ queryKey: sandboxScopeOf(handover.sandbox).key(`system.devices`) });
            endRestart?.();
            endRestart = undefined;
            current.value = undefined;
        },
        { immediate: true },
    );
};
