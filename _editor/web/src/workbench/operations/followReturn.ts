import { usePoll } from "@intentic/ui/async";
import { computed, effectScope, shallowRef, watch } from "vue";
import { z } from "zod";
import { onScreen } from "../window/onScreen";

// THE SANDBOX WENT AWAY; DID IT COME BACK ON THE NEW THING? Every run that ends in a restart asks this, and nothing can
// tell the page: the daemon that would is the thing being replaced. So a run follows it, from the work before the
// cutover (a stream, a log, the platform's status: `heard` and `over`), through the silence and the return as the
// page's connection says them, to an answer (`landed`): the build that runs, the boot that answers, the computer that
// lists it. A follow ends at whichever comes first, that answer or its patience running out, and belongs to no view: it
// goes inside the operation that caused the restart, so walking away leaves it watching.
//
// The end of the work's own stream is not what this waits for: a relayed stream can stay half-open past the cutover (one
// did for twelve minutes in WebKitGTK, with "Rebuilding" on screen all along). Nor is the silence, which a gap shorter
// than the connection's own check never makes.

/**
 * - `working`: the work before the cutover, for as long as it takes.
 * - `leaving`: that work is over, and the sandbox has not gone quiet yet.
 * - `away`: out of reach.
 * - `back`: it answers again, and has not been read on the new thing: it is still coming up, it came back without
 *   taking, or only this page's connection blinked.
 */
export type ReturnPhase = `working` | `leaving` | `away` | `back`;

/** Where a followed return stands. Plain data, so it can be kept with the run's restart across a reload. */
export interface ReturnAt {
    readonly phase: ReturnPhase;
    /** The work before the cutover: heard as it goes, going where nothing here hears it, or over. */
    readonly work: `heard` | `silent` | `over`;
    /** The sandbox has gone out of reach since the follow began. */
    readonly wentDown: boolean;
    readonly startedAt: number;
    /** When it went into this phase. */
    readonly since: number;
}

/** One kept across a reload, which is parsed rather than trusted: storage is shared with every build that ever ran in this browser. */
export const ReturnAtSchema: z.ZodType<ReturnAt> = z.object({
    phase: z.enum([`working`, `leaving`, `away`, `back`]),
    work: z.enum([`heard`, `silent`, `over`]),
    wentDown: z.boolean(),
    startedAt: z.number(),
    since: z.number(),
});

/** How long each phase may last before the follow stops waiting on it, and how often what answers is asked. */
export interface Patience {
    readonly working: number;
    readonly leaving: number;
    readonly away: number;
    readonly back: number;
    readonly everyMs: number;
}

/**
 * The patience of a container swapped where it stands, which takes about half a minute. A kind of return gives its own
 * number only where something physical takes longer (what crosses a network in a move, a platform placing a machine).
 */
export const RETURN_PATIENCE: Patience = {
    // For as long as it takes, unless a kind knows how long its work may go without a sign (`heard`).
    working: Number.POSITIVE_INFINITY,
    // Work that ended while the sandbox never went quiet was not the cutover: lost contact, once this runs out.
    leaving: 60_000,
    away: 3 * 60_000,
    // Work still heard is work still going (the page's own connection blinked mid-download): each sign of it starts this over.
    back: 3 * 60_000,
    everyMs: 5_000,
};

export interface ReturnOptions<V> {
    /** Whether the sandbox answers; undefined while another one is on screen, whose connection says nothing of this one. */
    readonly reachable: () => boolean | undefined;
    /** How it ended by what answers now, undefined while it has not. A refused read is "not yet", and is asked again. */
    readonly landed: (at: ReturnAt) => Promise<V | undefined>;
    /** What a phase outlasting its patience comes to: an ending, or the words for not knowing (thrown). Undefined goes on as `back`. */
    readonly gaveUp: (at: ReturnAt) => V | undefined;
    readonly moved: (at: ReturnAt) => void;
    readonly work?: ReturnAt[`work`];
    readonly patience?: Partial<Patience>;
    /** Where it stood before a reload. */
    readonly from?: ReturnAt | undefined;
    /** Asks while the sandbox is out of reach too: what answers is worth hearing before the page's own connection is back. */
    readonly asksAway?: boolean;
    /** Asks out of sight from the start, rather than only once the work is over. */
    readonly unseen?: boolean;
}

export interface ReturnFollow<V> {
    /** Settles once it is known how it ended, or with what `gaveUp` made of not knowing; never after `stop`. */
    readonly ended: Promise<V>;
    /** A sign of the work still going. */
    readonly heard: () => void;
    /** Asks what answers now, rather than at the next look. */
    readonly ask: () => void;
    /** Nothing more will be heard of the work: the cutover, or contact lost. */
    readonly over: () => void;
    /** It answers again, heard some other way than the page's connection. */
    readonly answered: () => void;
    /** Lets go, however it stands. */
    readonly stop: () => void;
}

// One deadline at a time, the phase's own; none while another sandbox is on screen.
const deadlines = <V>({ patience, from, reachable }: ReturnOptions<V>, ranOut: () => void) => {
    const allowed = { ...RETURN_PATIENCE, ...patience };
    // A page opened after the patience ran out still has the time of one look: the answer may have been waiting for it.
    const atLeast = from === undefined ? 0 : allowed.everyMs;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    return {
        everyMs: allowed.everyMs,
        arm: ({ phase, since }: ReturnAt): void => {
            clearTimeout(deadline);
            if (reachable() !== undefined && Number.isFinite(allowed[phase])) {
                deadline = setTimeout(ranOut, Math.max(atLeast, since + allowed[phase] - Date.now()));
            }
        },
        clear: (): void => clearTimeout(deadline),
    };
};

// Asks what answers, one look at a time; `at` says where the return stands, undefined once nobody follows it.
const looks = <V>({ reachable, landed, asksAway = false }: ReturnOptions<V>, at: () => ReturnAt | undefined, settle: (end: V) => void) => {
    let asking = false;
    let connection = 0;
    const asked = (): ReturnAt | undefined => {
        const up = reachable();
        return up === true || (up === false && asksAway) ? at() : undefined;
    };
    const look = async (): Promise<void> => {
        const before = asked();
        if (asking || before === undefined) {
            return;
        }
        asking = true;
        const observed = connection;
        // allow(silent-catch): a sandbox still coming up refuses its reads; that is "not yet", and the next look asks again
        const end = await landed(before).catch(() => undefined);
        asking = false;
        const now = asked();
        // An answer from before the connection moved says nothing of what answers now.
        if (end !== undefined && now !== undefined && observed === connection) {
            settle(end);
        } else if (end === undefined && now !== undefined && now.phase !== before.phase) {
            // It came back while this was out: asked again at once, rather than on the next look.
            void look();
        }
    };
    return {
        look,
        connectionMoved: (): void => {
            connection += 1;
        },
    };
};

// Every follow still watching, so a test can end the ones its case left behind.
const live = new Set<() => void>();

export const followReturn = <V>(options: ReturnOptions<V>): ReturnFollow<V> => {
    const { reachable, moved, from } = options;
    const begun = Date.now();
    const at = shallowRef<ReturnAt>(from ?? { phase: `working`, work: options.work ?? `heard`, wentDown: false, startedAt: begun, since: begun });
    const scope = effectScope(true);
    const { promise: ended, resolve, reject } = Promise.withResolvers<V>();
    // allow(silent-catch): patience can run out before anybody awaits this (while a stream still races it); whoever awaits it hears the refusal, and that is no unhandled one.
    ended.catch(() => undefined);
    let watching = true;

    const stop = (): void => {
        watching = false;
        patience.clear();
        scope.stop();
        live.delete(stop);
    };
    const patience = deadlines(options, () => {
        try {
            const end = options.gaveUp(at.value);
            if (end === undefined) {
                go({ phase: `back` });
                return;
            }
            stop();
            resolve(end);
        } catch (error) {
            stop();
            reject(error);
        }
    });
    const { look, connectionMoved } = looks(
        options,
        () => (watching ? at.value : undefined),
        (end) => {
            stop();
            resolve(end);
        },
    );
    const go = (patch: Partial<ReturnAt>): void => {
        if (!watching) {
            return;
        }
        at.value = { ...at.value, since: Date.now(), ...patch };
        moved(at.value);
        patience.arm(at.value);
        // The cutover may be over already by the time the work's end is heard, and a return is worth asking about at once.
        if (patch.phase === `back` || patch.phase === `leaving`) {
            void look();
        }
    };

    live.add(stop);
    moved(at.value);
    scope.run(() => {
        watch(
            reachable,
            (up) => {
                connectionMoved();
                if (up === false) {
                    go(at.value.phase === `away` ? { since: at.value.since } : { phase: `away`, wentDown: true });
                } else if (up === true && at.value.wentDown) {
                    go({ phase: `back` });
                } else {
                    patience.arm(at.value);
                }
            },
            { immediate: true },
        );
        const visible = computed(() => options.unseen === true || at.value.phase !== `working` || onScreen.value);
        // allow(product-polling): a restart runs where nothing can push to this page; bounded by the phases' patience, and out of sight only once the work is over
        usePoll({ everyMs: patience.everyMs, check: look, immediate: from !== undefined, visible }).start();
    });

    return {
        ended,
        heard: () => {
            if (watching && (at.value.phase === `working` || at.value.phase === `back`)) {
                at.value = { ...at.value, since: Date.now() };
                patience.arm(at.value);
            }
        },
        ask: () => void look(),
        over: () => {
            if (at.value.work !== `over`) {
                const { phase, since } = at.value;
                go({ work: `over`, ...(phase === `working` ? { phase: `leaving` } : phase === `away` ? { since } : {}) });
            }
        },
        answered: () => go({ phase: `back`, wentDown: true }),
        stop,
    };
};

/** Test seam: a follow outlives its view on purpose, and one left watching would follow one test into the next. */
export const forgetReturns = (): void => {
    // A Set iterates on past the entry each stop deletes, so no copy is needed.
    for (const stop of live) {
        stop();
    }
};
