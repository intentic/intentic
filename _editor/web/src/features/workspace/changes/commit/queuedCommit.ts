import { sandboxRef } from "@intentic/extension-api";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { t } from "@intentic/ui/i18n";
import { computed, effectScope, type EffectScope, getCurrentInstance, onScopeDispose, ref, shallowRef, type ShallowRef, watch } from "vue";
import { scopeKey, workspaceView, type ViewScope } from "../../../../app/workspaceScope";
import { draftRunning } from "../../../../models/changes/landedDraft";
import { COMMIT_SCOPE, useChanges } from "../../../../models/changes/useChanges";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { commitMessageOf, landedMessage } from "../changeOrigins";
import { boxIsYours, commitMessage, fillCommitMessage, nameCommitAfter, namedAfter } from "./commitMessage";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS. Under a lit chip the box waits for that session's message, which a model
// may take a minute to write, and Commit used to sit greyed out through all of it: the reader had already decided to
// commit and could only watch the clock. Now the press is taken as "commit whatever it writes": it queues, the box keeps
// reporting the draft, and the commit goes the moment the message lands in the box. The press reads "Queued" and, under
// the pointer, "Cancel", so taking it back is the same press. Ctrl+Enter queues as the press does but never takes a
// queue back (ReviewPanel's `@submit`): a chord pressed twice means "commit", not "don't".
//
// The queue holds while what it was pressed for holds. Another chip (or none) is another commit; text typed into the box
// makes the message the reader's own, which they commit themselves; a draft that ends with nothing has nothing to commit
// with, and says so. Kept at module scope, as the message and the chip's ask are (commitMessage.ts); a reload takes it
// back, since it lives in this page alone.
//
// THE QUEUE GOES WHEREVER THE READER IS. Pressed, it is the reader walking away: to the board, to a chat, to another
// view. The watch that fires it used to live in the Changes panel, so it died with the panel and the commit sat queued
// (the rail still counting uncommitted files) until the reader came back to it. It runs from the workspace runtime now
// (`startQueuedCommits`, beside the drafting receipts), reading the same module-scope facts the panel reads: the chip's
// ask (`namedAfter`), the roster's draft, the box, and the review of the copy the press was made in. The panel only
// shows the queue and takes presses; what becomes of the queue is said on its line when it is open, and as a receipt
// when it is not.

export interface QueuedCommit {
    /** The session whose message the commit waits for: the chip lit at the press. */
    readonly origin: string;
    /** The copy the press was made in, which the commit records whatever the reader looks at next. */
    readonly view: ViewScope;
}

const queuedCommit = sandboxRef<QueuedCommit | undefined>(() => undefined);

export interface QueueFacts {
    readonly queued: QueuedCommit | undefined;
    /** The lit chip's session; undefined for none, or the reader's own chip, which no model writes for. */
    readonly lit: string | undefined;
    /** The lit chip's draft report off the roster. */
    readonly draft: LandedMessageDraft | undefined;
    /** The box's text. */
    readonly message: string;
    /** The box holds text the reader typed, not the chip's fill. */
    readonly boxIsYours: boolean;
}

export type QueueStep =
    /** Still waiting on the message. */
    | { readonly kind: `wait` }
    /** The message is in the box: commit with it. */
    | { readonly kind: `fire` }
    /** What the press was for is gone: `moved` to another chip or none, `typed` over, or `unwritten`, the draft ended empty. */
    | { readonly kind: `drop`; readonly why: `moved` | `typed` | `unwritten` };

/** What a standing queue does now; undefined when nothing is queued. */
export const queueStep = (facts: QueueFacts): QueueStep | undefined => {
    if (facts.queued === undefined) {
        return undefined;
    }
    if (facts.lit !== facts.queued.origin) {
        return { kind: `drop`, why: `moved` };
    }
    if (facts.boxIsYours) {
        return { kind: `drop`, why: `typed` };
    }
    if (facts.message.trim() !== ``) {
        return { kind: `fire` };
    }
    // `written` with a blank box is the message on its way: the outcome and the sentence can arrive on separate reads.
    return facts.draft === undefined || facts.draft.outcome === `failed` ? { kind: `drop`, why: `unwritten` } : { kind: `wait` };
};

/** What the commit records under a lit chip: the index of every repo with something staged (the chip staged it). */
const stagedTargets = (repos: readonly RepoChanges[]): readonly string[] =>
    repos.filter((repo) => repo.error === undefined && repo.staged.length > 0).map((repo) => repo.repo);

// How many Changes panels are open to say what became of a queue on their line; none, and it is a receipt instead.
const panelsOpen = ref(0);
// A dropped queue's reason, for the open panel's line; read and cleared by it.
const dropNotice = shallowRef<string | undefined>(undefined);

/** What the runner hands each armed copy: where a drop's reason goes, the receipt channel, and the commit's own view. */
interface ArmTools {
    readonly refuse: (reason: string) => void;
    readonly report: ReturnType<typeof useNotifications>[`report`];
    readonly firing: ShallowRef<ViewScope | undefined>;
}

/** The queue's facts and watches over one copy's review: fills the box, then commits or drops. */
const arm = (view: ViewScope, { refuse, report, firing }: ArmTools): void => {
    const changes = useChanges(view);
    const origin = computed(() => queuedCommit.value?.origin);
    const agent = computed(() => (origin.value === undefined ? undefined : useAgents().fleet.value.find((entry) => entry.id === origin.value)));
    const draft = computed(() => agent.value?.landedMessageDraft);
    // Roster first, then the review's own record, which survives the session being archived (as the panel reads it).
    const written = computed(() =>
        origin.value === undefined ? undefined : commitMessageOf(landedMessage(agent.value, changes.originAgents.value[origin.value])),
    );
    const target = computed(() => stagedTargets(changes.repos.value));
    const conflicted = computed(() => changes.repos.value.some((repo) => repo.error === undefined && repo.conflicted.length > 0));
    // Another git action, or a commit or discard still running in a repo this one records: each ends on its own.
    const busy = computed(
        () => changes.actionBusy.value || target.value.some((repo) => changes.committing.value.includes(repo) || changes.discarding.value.includes(repo)),
    );
    const ready = computed(() => changes.loaded.value && target.value.length > 0 && commitMessage.value.trim() !== `` && !conflicted.value && !busy.value);
    const stuck = computed(() => {
        if (!changes.loaded.value) {
            return undefined;
        }
        if (conflicted.value) {
            return t(`workspace.reviewPanel.blockedByConflicts`);
        }
        return target.value.length === 0 ? t(`workspace.reviewPanel.nothingToCommit`) : undefined;
    });
    const step = computed(() =>
        queueStep({ queued: queuedCommit.value, lit: namedAfter.value, draft: draft.value, message: commitMessage.value, boxIsYours: boxIsYours.value }),
    );

    const commit = async (): Promise<void> => {
        const message = commitMessage.value;
        const face = { label: t(`workspace.reviewPanel.commit`), count: changes.stagedCount.value };
        const groups = target.value.map((repo) => ({ repo }));
        firing.value = view;
        queuedCommit.value = undefined;
        try {
            const recorded = await changes.commitRepos(groups, message, false, face);
            // A failure is filed where the panel draws it, with its fix; away from it, the receipt says so.
            const failure = changes.failures.value.get(COMMIT_SCOPE);
            if (failure !== undefined) {
                if (panelsOpen.value === 0) {
                    report({ tone: `problem`, title: failure.action, detail: failure.detail });
                }
                return;
            }
            if (!recorded) {
                refuse(t(`workspace.reviewPanel.nothingToCommit`));
                return;
            }
            // Only the message it committed: text typed into the box while it ran is the next commit's.
            if (commitMessage.value === message) {
                commitMessage.value = ``;
            }
            // Ends the naming ask with the commit that fulfilled it, as the panel's own commit does.
            nameCommitAfter(undefined);
        } finally {
            firing.value = undefined;
        }
    };

    // A message written while the box sat unread reaches it here, so the queue it was pressed for finds it.
    watch(
        written,
        (message) => {
            if (queuedCommit.value !== undefined && message !== undefined) {
                fillCommitMessage(message);
            }
        },
        { immediate: true },
    );
    watch(
        [step, ready, stuck],
        ([now, isReady, why]) => {
            if (now === undefined || now.kind === `wait`) {
                return;
            }
            if (now.kind === `drop`) {
                queuedCommit.value = undefined;
                // Moved or typed over says itself: the press is plain Commit again. A draft that ended empty does not, on
                // the panel's line; away from it, the drafting receipt already says no message came (draftingReceipts.ts).
                if (now.why === `unwritten` && panelsOpen.value > 0) {
                    dropNotice.value = t(`workspace.reviewPanel.noMessageWritten`);
                }
            } else if (isReady) {
                void commit();
            } else if (why !== undefined) {
                queuedCommit.value = undefined;
                refuse(why);
            }
        },
        { immediate: true },
    );
};

/**
 * The runner, started by WorkspaceRuntime and living as long as it does (a signed-in session with a sandbox open): fills the box from the queued session's
 * message as it arrives, and commits with it once it is there, or drops the queue once what it was pressed for is gone.
 * Idle, it reads nothing: the copy's review is read only while a queue stands or its commit runs (`arm`).
 */
export const startQueuedCommits = (): void => {
    const { report, warn } = useNotifications();
    const app = getCurrentInstance()?.appContext.app;
    // The copy being committed in once the queue has gone, so its run's answer is read where it was filed.
    const firing = shallowRef<ViewScope | undefined>(undefined);
    const aimed = computed(() => queuedCommit.value?.view ?? firing.value);

    const refuse = (reason: string): void => {
        if (panelsOpen.value > 0) {
            dropNotice.value = reason;
        } else {
            warn(reason);
        }
    };

    // One scope per copy aimed at, so the review's read lives exactly as long as the queue and its commit. Run in the
    // app's context: the query layer finds its client by injection, which a scope made after setup does not have.
    let armed: EffectScope | undefined;
    watch(
        () => (aimed.value === undefined ? undefined : scopeKey(aimed.value)),
        (key) => {
            armed?.stop();
            armed = undefined;
            const view = aimed.value;
            if (key === undefined || view === undefined) {
                return;
            }
            const scope = effectScope();
            armed = scope;
            const run = (): void => void scope.run(() => arm(view, { refuse, report, firing }));
            if (app === undefined) {
                run();
            } else {
                app.runWithContext(run);
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => armed?.stop());
};

export interface QueueInputs {
    /** The lit chip's session, when a model writes for it: the reader's own chip has nothing coming. */
    readonly lit: () => string | undefined;
    readonly draft: () => LandedMessageDraft | undefined;
    /** Nothing but the message stands in Commit's way. */
    readonly onlyMessageMissing: () => boolean;
    /** Says why a queue was dropped, on the bar's line. */
    readonly refuse: (reason: string) => void;
}

/** The panel's side of a queued commit: whether the press may queue, the press itself, and the line a drop leaves. */
export const useQueuedCommit = (inputs: QueueInputs) => {
    const queued = computed(() => queuedCommit.value !== undefined);
    const canQueue = computed(() => inputs.lit() !== undefined && draftRunning(inputs.draft()) && inputs.onlyMessageMissing());
    panelsOpen.value += 1;
    onScopeDispose(() => {
        panelsOpen.value -= 1;
    });
    watch(
        dropNotice,
        (reason) => {
            if (reason !== undefined) {
                dropNotice.value = undefined;
                inputs.refuse(reason);
            }
        },
        { immediate: true },
    );
    /** A press of Commit: takes a queue back, or queues one. False when it is the press's own to make. */
    const press = (): boolean => {
        const lit = inputs.lit();
        if (queued.value) {
            queuedCommit.value = undefined;
            return true;
        }
        if (canQueue.value && lit !== undefined) {
            // The runner reads the chip's ask, which a commit made under the still-lit chip has already ended.
            if (namedAfter.value !== lit) {
                nameCommitAfter(lit);
            }
            queuedCommit.value = { origin: lit, view: workspaceView.value };
            return true;
        }
        return false;
    };
    return { queued, canQueue, press };
};
