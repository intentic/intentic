import { errorMessage } from "@intentic/base/errors";
import { sandboxRef } from "@intentic/extension-api";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { t } from "@intentic/ui/i18n";
import { type App, computed, effectScope, type EffectScope, getCurrentInstance, getCurrentScope, onScopeDispose, ref, shallowRef, type ShallowRef, watch } from "vue";
import { sameScope, scopeKey, workspaceView, type ViewScope } from "../../../../app/workspaceScope";
import { draftRunning } from "../../../../models/changes/landedDraft";
import { COMMIT_SCOPE, useChanges } from "../../../../models/changes/useChanges";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { commitMessageOf, landedMessage } from "../changeOrigins";
import { scheduledChip } from "../scheduledChip";
import { boxIsYours, clearCommittedMessage, commitMessage, fillCommitMessage, nameCommitAfter, namedAfter } from "./commitMessage";
import {
    askedIn,
    committingIn,
    dropHeldCommit,
    heldCommitsOffered,
    landingCommitsOffered,
    queueHeldCommit,
    queueLandingCommit,
    useHeldCommits,
    waitingIn,
    withdrawAsked,
} from "./heldCommits";
import { followHeldCommits } from "./heldCommitEndings";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS. Under a lit chip the box waits for that session's message, which a model
// may take a minute to write, and Commit used to sit greyed out through all of it: the reader had already decided to
// commit and could only watch the clock. Now the press is taken as "commit whatever it writes": it queues, the box keeps
// reporting the draft, and the commit goes the moment the message lands in the box. The press reads "Queued" from the
// click on and takes no more presses; a cross beside it takes the queue back (CommitPress.vue). They were one button
// once, and a second click, made because the first had shown nothing yet, cancelled what the first had asked for.
//
// The queue holds while what it was pressed for holds. Another chip (or none) is another commit; text typed into the box
// makes the message the reader's own, which they commit themselves; a draft that ends with nothing has nothing to commit
// with, and says so. Kept at module scope, as the message and the chip's ask are (commitMessage.ts); a reload takes it
// back, since it lives in this page alone.
//
// PRESSED ON A CHIP WHOSE WORK IS STILL LANDING (scheduledChip.ts), it queues the staging with it: the sandbox waits for
// the land, stages what it brought and commits that, so Land, the chip and Commit are three presses in a row and no wait.
// Only a sandbox that offers it can hold that one; it takes the reader's own message too, when the box has one.
//
// THE QUEUE GOES WHEREVER THE READER IS. Pressed, it is the reader walking away: to the board, to a chat, to another
// view. The watch that fires it used to live in the Changes panel, so it died with the panel and the commit sat queued
// (the rail still counting uncommitted files) until the reader came back to it. It is one of the session's runners now
// (`startQueuedCommits`, beside the drafting receipts, shell/editorRunners.ts), started again for each sandbox brought
// on screen, and reads the same module-scope facts the panel reads: the chip's
// ask (`namedAfter`), the roster's draft, the box, and the review of the copy the press was made in. The panel only
// shows the queue and takes presses; what becomes of the queue is said on its line when it is open, and as a receipt
// when it is not.
//
// THE SANDBOX HOLDS IT WHERE IT CAN (heldCommits.ts). A queue kept in this page died with a reload and was invisible to
// every other window, so a sandbox that offers it keeps the queue itself and commits with its own git the moment the
// message is written: the press records it there, "Queued" and its cross read it there, and the runner only says how it
// ended (`followHeldCommits`). What only this window knows still takes it back: text typed into the box, or the chip
// moved, by this reader, since the press. The page-held queue above stays for a sandbox that does not offer it.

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
export const stagedTargets = (repos: readonly RepoChanges[]): readonly string[] =>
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
    /** Whether the runner still runs. */
    readonly live: () => boolean;
}

/** The queue's facts and watches over one copy's review: fills the box, then commits or drops. */
const arm = (view: ViewScope, { refuse, report, firing, live }: ArmTools): void => {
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
            // The runner stopped meanwhile (the reader switched sandbox, or signed out): the commit's ledger run reports
            // it (COMMIT_RUN), and the box, the chip and the queue this would clear are another sandbox's by now.
            if (!live()) {
                return;
            }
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
            // Only the message it committed, and the naming ask with it, as the panel's own commit does.
            clearCommittedMessage(message);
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
 * The runner, a `sandbox` one (shell/editorRunners.ts: a signed-in session with a sandbox open, started again for each
 * sandbox): fills the box from the queued session's message as it arrives, and commits with it once it is there, or
 * drops the queue once what it was pressed for is gone. Idle, it reads nothing: the copy's review is read only while a
 * queue stands or its commit runs (`arm`). `app` is the one whose context the review's read is made in; a component's
 * setup that starts it has its own.
 */
export const startQueuedCommits = (app: App | undefined = getCurrentInstance()?.appContext.app): void => {
    const { report, say, warn } = useNotifications();
    const runner = getCurrentScope();
    const live = (): boolean => runner?.active !== false;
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
            const run = (): void => void scope.run(() => arm(view, { refuse, report, firing, live }));
            if (app === undefined) {
                run();
            } else {
                app.runWithContext(run);
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => armed?.stop());
    // A sandbox that keeps the queue itself makes the commit; this says how it ended, and takes back what this reader
    // took back here (heldCommitEndings.ts).
    followHeldCommits({ refuse, report, say, panelOpen: () => panelsOpen.value > 0, noMessage: (reason) => (dropNotice.value = reason) });
};

export interface QueueInputs {
    /** The lit chip's session, when a model writes for it: the reader's own chip has nothing coming. */
    readonly lit: () => string | undefined;
    readonly draft: () => LandedMessageDraft | undefined;
    /** Nothing but the message stands in Commit's way. */
    readonly onlyMessageMissing: () => boolean;
    /** The session whose landing work a press would take: the chip waiting for it, or the only one on its way. */
    readonly landing: () => string | undefined;
    /** Lights that session's chip for when its files are here, where it is not waiting already. */
    readonly schedule: (origin: string) => void;
    /** Nothing but that land stands in Commit's way: nothing else is staged for it to take. */
    readonly onlyLandMissing: () => boolean;
    /** The repositories the commit would record: those with something staged. */
    readonly targets: () => readonly string[];
    /** Resolves once the chip's staging is in the index, which a queued commit records; false when git refused it. */
    readonly staged: () => Promise<boolean>;
    /** Says why a queue was dropped, on the bar's line. */
    readonly refuse: (reason: string) => void;
}

/** The panel's side of a queued commit: whether the press may queue, the press itself, and the line a drop leaves. */
export const useQueuedCommit = (inputs: QueueInputs) => {
    const held = useHeldCommits();
    const offered = heldCommitsOffered;
    // The sandbox's own, for the copy on screen, or the press it has yet to answer; else this page's.
    const standing = computed(() => (offered() ? waitingIn(held.value, workspaceView.value) : undefined));
    const asked = computed(() => (offered() ? askedIn(workspaceView.value) : undefined));
    const waiting = computed(() => (offered() ? (asked.value ?? standing.value) : queuedCommit.value));
    const queued = computed(() => waiting.value !== undefined);
    // What it waits on, and whether that includes the work itself.
    const queuedOrigin = computed(() => waiting.value?.origin);
    const onLand = computed(() =>
        queued.value ? (asked.value ?? standing.value)?.landing === true : inputs.landing() !== undefined && landingCommitsOffered() && inputs.onlyLandMissing(),
    );
    const canQueue = computed(() => !queued.value && ((inputs.lit() !== undefined && draftRunning(inputs.draft()) && inputs.onlyMessageMissing()) || onLand.value));
    // The repositories the sandbox is committing on an earlier press, none while it makes none here. Its own word,
    // which comes seconds ahead of the review's: "Queued" used to turn back into a live "Commit" for that long.
    const making = computed<readonly string[]>(() => (offered() ? (committingIn(held.value, workspaceView.value)?.repos ?? []) : []));
    // What it waits on: the work, until its files are here to see, then its message.
    const words = computed(() => {
        if (!queued.value) {
            return undefined;
        }
        return onLand.value || scheduledChip.value === queuedOrigin.value ? t(`workspace.reviewPanel.queuedLandingLine`) : t(`workspace.reviewPanel.queuedLine`);
    });
    // The empty box says it, in the message's own place, unless it is already saying who writes that.
    const saidInBox = computed(() => queued.value && commitMessage.value.trim() === `` && !draftRunning(inputs.draft()));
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
    /** Takes the queue back, answered by the sandbox yet or not. */
    const cancel = (): void => {
        withdrawAsked(({ view }) => sameScope(view, workspaceView.value));
        queuedCommit.value = undefined;
        if (standing.value !== undefined) {
            // Refused only once it is committing, which is past taking back: its ending says how that went.
            void dropHeldCommit(standing.value.id);
        }
    };
    const refused = (error: unknown): void => inputs.refuse(errorMessage(error));
    const queueOnMessage = (lit: string): void => {
        // The runner reads the chip's ask, which a commit made under the still-lit chip has already ended.
        if (namedAfter.value !== lit) {
            nameCommitAfter(lit);
        }
        if (!offered()) {
            queuedCommit.value = { origin: lit, view: workspaceView.value };
            return;
        }
        void queueHeldCommit(lit, workspaceView.value, inputs.targets(), inputs.staged).catch(refused);
    };
    /** A press of Commit that waits: queues it, or stands behind the one queued. False when it is the press's own to make. */
    const press = (): boolean => {
        if (queued.value || making.value.length > 0) {
            return true;
        }
        const [lit, landing] = [inputs.lit(), inputs.landing()];
        if (onLand.value && landing !== undefined) {
            inputs.schedule(landing);
            void queueLandingCommit(landing, workspaceView.value, boxIsYours.value ? commitMessage.value : undefined).catch(refused);
            return true;
        }
        if (canQueue.value && lit !== undefined) {
            queueOnMessage(lit);
            return true;
        }
        return false;
    };
    /** Its chip was let go of before its work landed: a commit queued on that goes with it. */
    const release = (origin: string): void => {
        withdrawAsked((one) => one.landing && one.origin === origin);
        if (standing.value?.landing === true && standing.value.origin === origin) {
            void dropHeldCommit(standing.value.id);
        }
    };
    return { queued, queuedOrigin, onLand, canQueue, making, words, saidInBox, press, cancel, release };
};
