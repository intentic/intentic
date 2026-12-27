import {
    type FleetAdvice,
    type FleetMachine,
    type FleetUnfit,
    type MachineStanding,
    type SessionUnfit,
    SessionUnfitSchema,
} from "@intentic/sandbox-contract/schemas/offload";
import { reactive } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";

// What the composer does with the fleet advice for one draft (settings `offload.sessions`): which machine its strip
// offers, and where an automatic placement puts it. Pure decisions over the advice and what happened to the draft on
// this page, kept apart from the query (fleetAdvice.ts) so each is pinned without a sandbox to ask.

const RANK = { calm: 0, busy: 1, full: 2 } as const satisfies Readonly<Record<MachineStanding, number>>;

// What happened to one draft's placement on this page: who placed it (the fleet by itself, or the person), whether
// they answered that it stays here (the offer waved away, or this sandbox picked from the places), and the runner the
// strip last offered, which it keeps offering while that machine stays a good answer rather than hopping between equals.
export interface DraftFleet {
    by: `fleet` | `person` | undefined;
    dismissed: boolean;
    offered: string | undefined;
}

// Memory only: a reload forgets who placed a draft, and reads a placed one as the person's, which nothing moves again.
const drafts = new WeakMap<Conversation, DraftFleet>();
export const draftFleet = (conversation: Conversation): DraftFleet => {
    let state = drafts.get(conversation);
    if (state === undefined) {
        state = reactive<DraftFleet>({ by: undefined, dismissed: false, offered: undefined });
        drafts.set(conversation, state);
    }
    return state;
};

const fitMachine = (advice: FleetAdvice, runner: string | undefined): FleetMachine | undefined =>
    runner === undefined ? undefined : advice.machines.find((machine) => machine.runner === runner && machine.unfit === undefined);

// Whether a machine the fleet already chose is still a good answer: fit, measured, and no worse off than here. Kept while
// it is, so a draft does not bounce between two machines as either crosses a threshold.
const stillGood = (advice: FleetAdvice, runner: string | undefined): FleetMachine | undefined => {
    const machine = fitMachine(advice, runner);
    return machine?.load !== undefined && RANK[machine.load.standing] <= RANK[advice.here.standing] ? machine : undefined;
};

// The runner the strip offers: the one it already offered while that stays good and this machine is still not calm,
// else the advice's own suggestion. Undefined while there is nothing to say.
export const offeredMachine = (advice: FleetAdvice | undefined, offered: string | undefined): FleetMachine | undefined => {
    if (advice === undefined || advice.mode === `off` || advice.here.standing === `calm`) {
        return undefined;
    }
    return stillGood(advice, offered) ?? fitMachine(advice, advice.suggestion?.runner);
};

// Where an automatic placement should put a draft now, or undefined to leave it as it is. Only in `auto`, only a draft
// the person has not placed or waved away, and only one that is here or where the fleet put it: a draft the fleet moved
// stays while that machine is still a good answer, follows a better suggestion once it is not, and comes back here when
// there is none.
export const autoPlacement = (
    advice: FleetAdvice | undefined,
    draft: Pick<DraftFleet, `by` | `dismissed`> & { readonly runner: string | undefined },
): { readonly runner: string | undefined } | undefined => {
    if (advice === undefined || advice.mode !== `auto` || draft.by === `person` || draft.dismissed) {
        return undefined;
    }
    if (draft.by === `fleet`) {
        if (stillGood(advice, draft.runner) !== undefined) {
            return undefined;
        }
        const next = advice.suggestion?.runner;
        return next === draft.runner ? undefined : { runner: next };
    }
    // Placed before this page knew of it (a restored tab): somebody's choice, which the fleet does not overrule.
    if (draft.runner !== undefined) {
        return undefined;
    }
    return advice.suggestion === undefined ? undefined : { runner: advice.suggestion.runner };
};

// Why this draft cannot start on a runner awake and with room: a reason of its own, which holds for every runner, or
// that runner's build being too old for its sign-in, which an update ends.
export type DraftUnfit = SessionUnfit | `outdated`;

// The runner this draft cannot start on, and why.
export interface UnfitRunner {
    readonly runner: string;
    readonly name: string;
    readonly unfit: DraftUnfit;
    // This sandbox's agents running there now: an update would cut them.
    readonly agents: number;
}

// What the strip above a draft's composer says (ChatFleetSuggestion): that the draft starts here though it was put on a
// runner, which cannot use its sign-in (the daemon opens it here, runner-fit.ts); that the fleet moved the draft; the
// machine this draft could start on instead; or, with nowhere this draft can go, how this machine stands, with the
// machine that has room and why this draft cannot start there (`elsewhere`). Nothing while it is placed (the composer's
// chip names where) or once the person answered that it stays here; a placement taken back is no such answer, so the
// offer returns.
export type StripView =
    | { readonly kind: `stays`; readonly elsewhere: UnfitRunner }
    | { readonly kind: `moved`; readonly runner: string }
    | { readonly kind: `offer`; readonly machine: FleetMachine }
    | { readonly kind: `status`; readonly elsewhere?: UnfitRunner | undefined };

export interface StripFacts {
    // This draft's advice, and the machines' one read every draft shares (the same advice from a daemon without it).
    readonly advice: FleetAdvice | undefined;
    readonly fleet: FleetAdvice | undefined;
    readonly draft: Pick<DraftFleet, `by` | `dismissed`> & { readonly runner: string | undefined };
    // The machine the strip offers this draft (`offeredMachine`).
    readonly offered: FleetMachine | undefined;
    // Whether a press of "Free memory" is there for this person (fleetWords.ts offersReclaim, and the owner's alone).
    readonly reclaim: boolean;
}

// Not a runner that is asleep or never measured: those have no room to speak of.
const isDraftUnfit = (unfit: FleetUnfit | undefined): unfit is DraftUnfit => unfit === `outdated` || SessionUnfitSchema.safeParse(unfit).success;

const unfitRunner = (advice: FleetAdvice, runner: string | undefined): UnfitRunner | undefined => {
    const machine = advice.machines.find((entry) => entry.runner === runner);
    return machine !== undefined && isDraftUnfit(machine.unfit)
        ? { runner: machine.runner, name: machine.name, unfit: machine.unfit, agents: machine.load?.agents ?? 0 }
        : undefined;
};

/* SAID OF THE MACHINE, NOT OF THE DRAFT (2026-11-29). The strip showed only with an offer, so of two drafts open on rog
   while it was short of memory, the one whose model could not go to a runner said nothing at all, and the other said
   it only once its own read came back. Whether the strip shows is now decided by the machines' read every draft
   shares (a machine with room, or memory a press could free), and only what this draft can do about it is its own. */
export const stripView = ({ advice, fleet, draft, offered, reclaim }: StripFacts): StripView | undefined => {
    if (advice === undefined) {
        return undefined;
    }
    // Only the sign-in: a runner the privacy shield or the person's folders forbid refuses the chat, and never opens it here.
    const placed = unfitRunner(advice, draft.runner);
    if (placed?.unfit === `credentials` || placed?.unfit === `outdated`) {
        return { kind: `stays`, elsewhere: placed };
    }
    if (draft.by === `fleet` && draft.runner !== undefined) {
        return { kind: `moved`, runner: draft.runner };
    }
    if (advice.mode === `off` || advice.here.standing === `calm` || draft.dismissed || draft.runner !== undefined) {
        return undefined;
    }
    if (offered !== undefined) {
        // `auto` moves a draft that fits by itself (autoPlacement): the line that says so follows.
        return advice.mode === `suggest` ? { kind: `offer`, machine: offered } : undefined;
    }
    const elsewhere = unfitRunner(advice, fleet?.suggestion?.runner);
    return elsewhere !== undefined || reclaim ? { kind: `status`, elsewhere } : undefined;
};
