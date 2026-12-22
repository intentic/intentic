import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { QueuedCommit, QueuedCommitWhy } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import type { Logger } from "pino";
import type { DomainEvents } from "../../seams/domain-events.js";
import { opt } from "../../opt.js";
import { gitViewKey } from "../review/git-view.js";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS, KEPT HERE RATHER THAN IN A WINDOW (contract schemas/git/queued-commit.ts).
// Under a lit chip the Changes panel's message is one a model is still writing for that conversation's landed work, and
// a press then means "commit whatever it writes". The editor held that promise in the window that took the press, so a
// reload or a closed tab took it back and another window never knew of it. Here it waits on the drafting's own end
// (`landing.described`, conversations/land/message/landed-subject.ts) and commits with the panel's own commit (index.routes.ts),
// whoever is looking. What becomes of it is kept as its record for every window to read, one that connects later
// included, until it is put away or replaced. Memory only, like the drafting it waits on, which a restart also ends.
//
// It holds while what it was pressed for holds. A drafting that ends with no message, or a conversation or copy that is
// discarded, withdraws it; at the moment it would commit, a conflict or an index with nothing staged refuses it, and a
// git refusal fails it with git's words. One per copy: a second press there replaces the first.
//
// PRESSED WHILE THE WORK IS STILL LANDING (`queueLanding`), it has a step before that one: it waits for the land to end
// and lights the conversation's chip itself, in the index, so nobody has to be there to press either. Then it is a
// commit waiting on its message like any other, or, pressed with the reader's own message, commits at once.

// How long an ended one is kept for a window to hear, and how many at most.
const KEPT_MS = 24 * 60 * 60 * 1000;
const MOST_KEPT = 20;

/** What a queued commit reads of its conversation's message, as the card holds it. */
export interface DraftReading {
    /** A model is still writing it. */
    readonly writing: boolean;
    /** The commit message the written sentence makes; undefined while none is written. */
    readonly message: string | undefined;
}

/** How the queue commits in one copy: the panel's own commit there (index.routes.ts), signed for whoever pressed. */
export interface CommitDoor {
    /** Stages what `origin` has in the copy, as its chip does; answers the repositories where any of it is staged now. */
    readonly stage: (origin: string) => Promise<readonly string[]>;
    /** Whether `repo` holds an unmerged path, which git refuses to commit over. */
    readonly conflicted: (repo: string) => Promise<boolean>;
    /** Commits what `repo`'s index holds; false when it held nothing. Throws with git's reason. */
    readonly commit: (repo: string, message: string, member: string | undefined) => Promise<boolean>;
}

export interface QueuedCommitDeps {
    readonly events: Pick<DomainEvents, "subscribe">;
    /** Undefined for a conversation the registry no longer holds. */
    readonly drafting: (origin: string) => DraftReading | undefined;
    /** Resolves once no land of the conversation is under way; true when the last one was not refused. */
    readonly landed: (origin: string) => Promise<boolean>;
    /** Whether the copy is still there: a conversation's private copy goes with the conversation. */
    readonly copyExists: (view: GitView | undefined) => boolean;
    readonly doorFor: (view: GitView | undefined) => CommitDoor;
    /** Every window hears the queue moved (runtime domain `intents`). */
    readonly changed: () => void;
    readonly logger: Pick<Logger, "warn" | "info">;
    readonly now?: () => number;
}

export interface QueueCommitRequest {
    readonly view: GitView | undefined;
    readonly origin: string;
    readonly repos: readonly string[];
    /** Who pressed, as shown. */
    readonly by: string | undefined;
    /** Who the commit is signed for (commit-attribution.ts memberOfCaller). */
    readonly member: string | undefined;
}

export interface QueueLandingRequest extends Omit<QueueCommitRequest, "repos"> {
    /** The reader's own message; undefined to wait for the one being written. */
    readonly message: string | undefined;
}

/** A take-back of one already committing, which is past taking back. */
export class QueuedCommitFiring extends Error {
    constructor() {
        super("the queued commit is already being made");
    }
}

export interface QueuedCommits {
    /** Queues the commit, replacing whatever stood in the same copy; it commits at once when the message is written. */
    readonly queue: (request: QueueCommitRequest) => QueuedCommit;
    /** The same for work still landing: once it has, stages it, then commits as a queued one does. */
    readonly queueLanding: (request: QueueLandingRequest) => QueuedCommit;
    /** Oldest first. */
    readonly list: () => readonly QueuedCommit[];
    /** Takes back a waiting one, or puts away an ended one; false for none. Throws QueuedCommitFiring while it commits. */
    readonly drop: (id: string) => boolean;
    readonly stop: () => void;
}

interface Held {
    record: QueuedCommit;
    readonly member: string | undefined;
    /** The message it was pressed with, when it waits for none. */
    readonly message: string | undefined;
}

const ENDED: ReadonlySet<QueuedCommit["state"]> = new Set(["committed", "withdrawn", "refused", "failed"]);

type Ending = Pick<QueuedCommit, "state"> & Partial<Pick<QueuedCommit, "why" | "reason" | "message">>;

// What stands, by id, and how an ended one is kept for the windows to hear.
const keeperOf = (deps: QueuedCommitDeps) => {
    const now = deps.now ?? Date.now;
    const held = new Map<string, Held>();
    // Ended ones past their keep, and past the most kept, oldest first; never one still waiting or committing.
    const prune = (): void => {
        const ended = [...held.values()].filter((one) => ENDED.has(one.record.state));
        const cutoff = now() - KEPT_MS;
        ended.forEach((one, index) => {
            if ((one.record.settledAt ?? 0) < cutoff || index < ended.length - MOST_KEPT) {
                held.delete(one.record.id);
            }
        });
    };
    const settle = (one: Held, ending: Ending): void => {
        if (held.get(one.record.id) !== one) {
            return;
        }
        one.record = { ...one.record, ...ending, settledAt: now() };
        deps.logger.info({ queued: one.record.id, origin: one.record.origin, state: one.record.state, why: one.record.why }, "queued commit: ended");
        prune();
        deps.changed();
    };
    const withdraw = (one: Held, why: QueuedCommitWhy): void => settle(one, { state: "withdrawn", why });
    const add = (request: Omit<QueueCommitRequest, "member">, rest: Omit<Held, "record">, landing: boolean): Held => {
        const key = gitViewKey(request.view);
        for (const one of held.values()) {
            if (one.record.state !== "committing" && gitViewKey(one.record.view) === key) {
                held.delete(one.record.id);
            }
        }
        const one: Held = {
            record: {
                id: randomUUID(),
                ...opt("view", request.view),
                origin: request.origin,
                repos: [...request.repos],
                ...(landing ? { landing } : {}),
                queuedAt: now(),
                ...opt("by", request.by),
                state: "waiting",
            },
            ...rest,
        };
        held.set(one.record.id, one);
        deps.logger.info({ queued: one.record.id, origin: request.origin, repos: request.repos, landing }, "queued commit: waiting");
        return one;
    };
    const waitingOn = (match: (record: QueuedCommit) => boolean): Held[] =>
        [...held.values()].filter((one) => one.record.state === "waiting" && match(one.record));
    return { held, add, settle, withdraw, waitingOn };
};
type Keeper = ReturnType<typeof keeperOf>;

// The commit itself, through the copy's own door: refused while a path is unmerged, or when nothing was staged.
const commitWith =
    (deps: QueuedCommitDeps, keep: Keeper) =>
    async (one: Held, message: string): Promise<void> => {
        const { view, repos } = one.record;
        one.record = { ...one.record, state: "committing" };
        deps.changed();
        try {
            const door = deps.doorFor(view);
            for (const repo of repos) {
                if (await door.conflicted(repo)) {
                    keep.settle(one, { state: "refused", why: "conflicts" });
                    return;
                }
            }
            let committed = false;
            for (const repo of repos) {
                committed = (await door.commit(repo, message, one.member)) || committed;
            }
            keep.settle(one, committed ? { state: "committed", message } : { state: "refused", why: "nothing-staged" });
        } catch (error) {
            deps.logger.warn({ err: error, queued: one.record.id }, "queued commit: git refused it");
            keep.settle(one, { state: "failed", reason: errorMessage(error) });
        }
    };

// A press made while the work was landing: once it has landed, the work is staged and the commit waits as any other. One
// taken back or replaced meanwhile stages nothing further and is left alone.
const landWith =
    (deps: QueuedCommitDeps, keep: Keeper, step: (one: Held) => void) =>
    async (one: Held): Promise<void> => {
        const { origin, view } = one.record;
        const stands = (): boolean => keep.held.get(one.record.id) === one && one.record.state === "waiting";
        try {
            const landed = await deps.landed(origin);
            if (!stands()) {
                return;
            }
            if (!landed) {
                keep.withdraw(one, "not-landed");
                return;
            }
            const repos = await deps.doorFor(view).stage(origin);
            if (!stands()) {
                return;
            }
            const { landing: _in, ...record } = one.record;
            one.record = { ...record, repos: [...repos] };
            if (repos.length === 0) {
                keep.settle(one, { state: "refused", why: "nothing-staged" });
                return;
            }
            deps.changed();
            step(one);
        } catch (error) {
            deps.logger.warn({ err: error, queued: one.record.id }, "queued commit: its landed work could not be staged");
            keep.settle(one, { state: "failed", reason: errorMessage(error) });
        }
    };

// What moves a waiting one: its message's drafting ending, and its conversation or its copy discarded.
const followWith = (deps: QueuedCommitDeps, keep: Keeper, step: (one: Held) => void): (() => void)[] => [
    deps.events.subscribe("landing.described", ({ conversationId, outcome }) => {
        // One still landing reads how its own land's drafting went once its work is staged.
        for (const one of keep.waitingOn((record) => record.origin === conversationId && record.landing !== true)) {
            // A failed or withdrawn drafting may leave an older land's sentence on the card: that is not this message.
            if (outcome === "written") {
                step(one);
            } else {
                keep.withdraw(one, "unwritten");
            }
        }
    }),
    deps.events.subscribe("conversations.forgotten", ({ ids }) => {
        const gone = new Set(ids);
        for (const one of keep.waitingOn((record) => gone.has(record.origin) || (record.view?.agent !== undefined && gone.has(record.view.agent)))) {
            keep.withdraw(one, "gone");
        }
    }),
];

export const createQueuedCommits = (deps: QueuedCommitDeps): QueuedCommits => {
    const keep = keeperOf(deps);
    const { held, withdraw } = keep;
    const commit = commitWith(deps, keep);
    // Conversations whose land has reached the tree and whose message is still to come, the asking not begun included.
    const describing = new Set<string>();

    // What a waiting one does now: wait on a message still being written, commit with a written one, or let go.
    const step = (one: Held): void => {
        if (one.record.state !== "waiting" || one.record.landing === true) {
            return;
        }
        const reading = deps.drafting(one.record.origin);
        if (reading === undefined || !deps.copyExists(one.record.view)) {
            withdraw(one, "gone");
            return;
        }
        if (one.message !== undefined) {
            void commit(one, one.message);
            return;
        }
        if (reading.writing || describing.has(one.record.origin)) {
            return;
        }
        if (reading.message === undefined) {
            withdraw(one, "unwritten");
            return;
        }
        void commit(one, reading.message);
    };
    const land = landWith(deps, keep, step);
    const unsubscribe = [
        deps.events.subscribe("landing.describing", ({ conversationId }) => void describing.add(conversationId)),
        // Before the ones that act on it.
        deps.events.subscribe("landing.described", ({ conversationId }) => void describing.delete(conversationId)),
        deps.events.subscribe("conversations.forgotten", ({ ids }) => ids.forEach((id) => describing.delete(id))),
        ...followWith(deps, keep, step),
    ];

    return {
        queue: (request) => {
            const one = keep.add(request, { member: request.member, message: undefined }, false);
            step(one);
            deps.changed();
            return one.record;
        },
        queueLanding: ({ message, member, ...request }) => {
            const one = keep.add({ ...request, repos: [] }, { member, message }, true);
            deps.changed();
            void land(one);
            return one.record;
        },
        list: () => [...held.values()].map((one) => one.record),
        drop: (id) => {
            const one = held.get(id);
            if (one === undefined) {
                return false;
            }
            if (one.record.state === "committing") {
                throw new QueuedCommitFiring();
            }
            held.delete(id);
            deps.changed();
            return true;
        },
        stop: () => {
            for (const off of unsubscribe) {
                off();
            }
        },
    };
};
