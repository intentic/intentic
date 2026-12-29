import { isShared, SHARED_SCOPE, sameScope, workspaceView, type ViewScope } from "../../app/workspaceScope";
import { commandRunOutcome } from "@intentic/sandbox-contract/policy/command-run";
import type { PushRun, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { HooksSkipped } from "@intentic/sandbox-contract/schemas/git/push-refusal";
import { sandboxRef, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { computed, type Ref, watch } from "vue";
import { type ActionFailure, actionBusyIn, actionFailuresIn, dismissFailure, filePushRefusal, type SyncTarget, syncAll } from "./useChanges";
import { operationAt, operationRunning, operationsUnder } from "../../workbench/operations/operations";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { type HeldPush, PUSH_RUN, PUSH_RUNS, type PushFailure, type PushProgress } from "../workspace/push/pushOperation";
import { workspaceChangedSince, workspaceChangeMark } from "../workspace/changes/useWorkspaceLive";
import { showPushTerminal, usePushRun } from "../workspace/push/usePushRun";
import { ahead, behind, unpublished } from "../workspace/push/outgoingWork";
import { credentialHostOf, pushNeedsPull, refusalSummary } from "../workspace/push/refusalSummary";
import { t } from "@intentic/ui/i18n";
import { type AgentFix, combinedFix } from "../fixes/agentFix";

// The push flow, from click to answer, kept at module level (not in the panel) so it outlives the surface
// that started it: any view calling this gets the same instance. `askSync` is the one door every push goes
// through; useChanges exports no single-repo push, so no refusal goes unasked. It reads git's actions through
// useChanges's module-level halves alone (syncAll, actionBusyIn, actionFailuresIn, dismissFailure): it once held a
// whole useChanges from whichever view called it first, whose query and checkout watcher ended with that view.
//
// - a click is an instruction: it sends at once, whether anyone's watching or not; the gate is each repository's own
//   git pre-push hook, which the push runs.
// - while running, the surface says so in place, and the rail says so from anywhere else; no dialog, since
//   there's nothing to decide yet.
// - a remote that moved on (a pull request merged meanwhile, CI's formatter) is no question: the sandbox brings its
//   commits in and the same push goes again (git/ops/push-run.ts), and the note a success leaves says how many came in,
//   since files here moved with them.
// - only a refusal raises `question`, wherever the user is: the command, git's reason, the terminal it ran in and the
//   same push again. What to do about a refusal is the owner's call; the card only says what happened.
// - nothing is lost by walking away: the question waits until it's answered.
// - closing the card is "off my screen", not "that never happened": the verdict stands (`standing`), the panel says
//   so, and the same card comes back on a press. What retires it is the world changing, never a timer: a push of its
//   own that gets through, or the repos it was about having nothing left to send (`settle`), however that came about.
// - every push, from any copy, is also a run in the operations ledger (pushOperation.ts `sendPush`), so another window,
//   and this one after a reload, sees it going. The session's runner (pushVerdicts.ts) follows the ones this window did
//   not send as they start, asks the same question when one is refused, brings back the verdicts the sandbox still holds
//   when the reader arrives, and is the one that settles a standing verdict, whichever copy it is about.
// - a push backing up sent (the back-up rule by itself, or Back up now) is followed like any, so Push holds while it goes,
//   but its refusal is never asked about here: the backup status says it, and retries where it can.

// What's about to leave, named the way the control that asked for it was labelled, so the flow echoes the
// click ("Publish", "Sync") instead of renaming it "Push".
export interface PendingPush {
    readonly view?: ViewScope;
    readonly verb: string;
    // What is going out, e.g. "3 commits across 2 repos", "intentic's branch".
    readonly what: string;
    readonly targets: readonly SyncTarget[];
}

/** A push that went, and how many commits its remote had gained that came in on the way: files here moved with those. */
export interface SentPush extends PendingPush {
    readonly pulledIn: number;
    // Why a repository's pre-push hook did not run, so a push that went is not read as one the hook passed.
    readonly hooksSkipped?: HooksSkipped | undefined;
}

// A refusal the user must answer; a pass is never phrased as a question.
export interface PushQuestion {
    // Four words at most, read at a glance from a view the user may have walked back into.
    readonly title: string;
    // The command, in the monospace it wears mid-run; absent when several repos refused at once or nothing ran.
    readonly command?: string;
    // The predicate that follows it: what happened, in prose.
    readonly detail: string;
}

// How long the panel says "Pushed": long enough to catch on the way back, short enough not to linger.
const PUSHED_NOTE_MS = 8_000;

// Everything below names commits and runs in one sandbox's /work; offering to send them from another is the most
// consequential thing a switch could carry over, so all of it is sandbox-scoped.
const pending = sandboxShallowRef<PendingPush | undefined>(() => undefined);
const sending = sandboxRef(() => false);
// When the push began, on the client's clock.
const since = sandboxRef(() => 0);
const question = sandboxShallowRef<PushQuestion | undefined>(() => undefined);

/* A FAILED PUSH'S VERDICT, WHICH OUTLIVES ITS CARD. */
export interface StandingVerdict {
    readonly push: PendingPush;
    readonly question: PushQuestion;
    readonly runs: readonly PushRun[];
    // When it settled, on the reader's clock: what the panel dates it by.
    readonly at: number;
    // Where the tree stood when it settled (workspaceChangeMark): what a write since is counted against. A count rather
    // than `at`, since a write reported in the same millisecond would read as no write at all.
    readonly mark: number;
}

const standing = sandboxShallowRef<StandingVerdict | undefined>(() => undefined);
// Whether the card on screen is a verdict being reprinted rather than one that just landed; the card says so, since
// "Push failed" reads as news and this is not news.
const fromMemory = sandboxRef(() => false);
// Push runs that settled as refused behind the question: the terminal each ran in.
const refusedRuns = sandboxShallowRef<readonly PushRun[]>(() => []);
const pushed = sandboxShallowRef<SentPush | undefined>(() => undefined);
// Expires the "Pushed" note; a switch takes the note down with its timer.
const pushedTimer = sandboxValue<ReturnType<typeof setTimeout> | undefined>(
    () => undefined,
    (timer) => clearTimeout(timer),
);

// The copy whose git actions the flow reads: the one the push in hand was sent from, else the one the Changes panel reads.
const pushView = (): ViewScope => pending.value?.view ?? workspaceView.value;
const failuresNow = (): ReadonlyMap<string, ActionFailure> => actionFailuresIn(pushView());
// The runs behind the refusal on the card, or behind the verdict a closed card left standing.
const refusalRuns = (): readonly PushRun[] => (refusedRuns.value.length > 0 ? refusedRuns.value : (standing.value?.runs ?? []));

// Pushes the ledger holds going (this window's own, one another window sent, one a reload found), by repository.
const pushesGoing = () => operationsUnder<PushRun, PushFailure, PushProgress>(PUSH_RUNS).filter((run) => run.state === `running`);
const pushGoing = (): boolean => sending.value || operationRunning(PUSH_RUNS);
// A push this flow did not send, as it names one: one copy's repositories, pushed.
const foundPush = (repos: readonly string[], view: ViewScope = SHARED_SCOPE): PendingPush => ({
    view,
    verb: useVocabulary().value.push,
    what: repos.join(`, `),
    targets: repos.map((repo) => ({ repo, pull: false, push: true })),
});
// The pushes going that this flow did not send, as one push: the first one's copy, and its repositories going there.
const goingPush = (): PendingPush | undefined => {
    const going = sending.value ? [] : pushesGoing().flatMap((run) => (run.progress === undefined ? [] : [run.progress]));
    const first = going[0];
    return first === undefined
        ? undefined
        : foundPush(
              going.filter((push) => sameScope(push.view, first.view)).map((push) => push.repo),
              first.view,
          );
};

// A push backing up sent: its refusal is the backup status's to say (BackupProblemNotices), never a question here.
// compat(daemon<1.454.0): PushRun.sentBy; absent, a refusal is taken for a Push's, as every one was before it
const sentByBackup = (run: PushRun): boolean => run.sentBy === `backup`;

// A new push supersedes whatever was being asked, standing verdict included: the hook is about to answer again.
const enter = (push: PendingPush): void => {
    pending.value = push;
    sending.value = true;
    since.value = Date.now();
    question.value = undefined;
    refusedRuns.value = [];
    standing.value = undefined;
    fromMemory.value = false;
};

/* Every refusal raises the same question and records the same verdict material. */
const raise = (push: PendingPush, asked: PushQuestion, filed: Pick<StandingVerdict, "runs" | "at">): void => {
    question.value = asked;
    refusedRuns.value = filed.runs;
    standing.value = { push, question: asked, ...filed, mark: workspaceChangeMark() };
    fromMemory.value = false;
};

// Back on screen, unchanged, at no cost: the same words, the same terminal, the same retry.
const reopen = (): void => {
    const held = standing.value;
    if (held === undefined) {
        return;
    }
    pending.value = held.push;
    question.value = held.question;
    refusedRuns.value = held.runs;
    fromMemory.value = true;
};

// The settled runs of `push`, off the ledger (pushOperation.ts `sendPush`).
const runsOf = (push: PendingPush): readonly PushRun[] =>
    push.targets.filter((target) => target.push).flatMap((target) => operationAt(PUSH_RUN(target.repo, push.view ?? SHARED_SCOPE))?.value ?? []);
const pulledInBy = (runs: readonly PushRun[]): number => runs.reduce((total, run) => total + (run.broughtIn ?? 0), 0);

/** Why the first of these runs to skip its repository's pre-push hook did; undefined when none skipped one. */
export const hooksSkippedIn = (runs: readonly PushRun[]): HooksSkipped | undefined => runs.find((run) => run.hooksSkipped !== undefined)?.hooksSkipped;
/** The same as a sentence, for a tip. */
export const hookSkippedWhy = (reason: HooksSkipped | undefined): string | undefined =>
    reason === undefined ? undefined : t(`workspace.usePushFlow.hookSkippedWhy.${reason}`);

// Back to rest, having sent what was asked; the note is the only thing left, and it expires on its own.
const done = (push: PendingPush): void => {
    pending.value = undefined;
    sending.value = false;
    question.value = undefined;
    refusedRuns.value = [];
    // The work left the machine, so nothing about it is still owed; a verdict from before it would be a warning
    // about a push that has already gone.
    standing.value = undefined;
    fromMemory.value = false;
    const runs = runsOf(push);
    pushed.value = { ...push, pulledIn: pulledInBy(runs), hooksSkipped: hooksSkippedIn(runs) };
    clearTimeout(pushedTimer.value);
    pushedTimer.value = setTimeout(() => (pushed.value = undefined), PUSHED_NOTE_MS);
};

// Waits for the busy git-action span useChanges holds during a commit/fetch/discard, since a push fired into
// it would be dropped silently; the user was invited to keep working, and the push must survive that.
const untilIdle = async (): Promise<void> => {
    if (!actionBusyIn(pushView())) {
        return;
    }
    await new Promise<void>((resolve) => {
        const stop = watch(() => actionBusyIn(pushView()), (busy) => {
            if (!busy) {
                stop();
                resolve();
            }
        });
    });
};

// Failures useChanges files per repo are the outcome; the batch carries on past a refusal.
const send = async (push: PendingPush): Promise<void> => {
    enter(push);
    await untilIdle();
    // Another ask superseded this one while it waited; whatever the flow is about now, it isn't this.
    if (pending.value !== push) {
        return;
    }
    await syncAll(push.targets, pushView());
    if (pending.value !== push) {
        return;
    }
    const failures = failuresNow();
    const refused = push.targets.flatMap(({ repo }) => {
        const failure = failures.get(repo);
        return failure === undefined ? [] : [{ repo, detail: failure.detail, run: failure.run }];
    });
    if (refused.length === 0) {
        done(push);
        return;
    }
    sending.value = false;
    const left = leftOf(push, refused.map(({ repo }) => repo));
    pending.value = left;
    raise(left, refusalQuestion(left, refused), { runs: refused.flatMap(({ run }) => run ?? []), at: Date.now() });
};

// What is left of a push some repositories refused: those alone, so a retry sends nothing that already went, and the
// verdict retires once they are level, whatever is committed elsewhere meanwhile. On 2026-12-24 one repo of eight was
// refused, and the retry pushed the other seven again before it.
const leftOf = (push: PendingPush, refused: readonly string[]): PendingPush =>
    refused.length === push.targets.length
        ? push
        : { ...push, what: refused.join(`, `), targets: push.targets.filter((target) => refused.includes(target.repo)) };

// The question a refusal raises, from what each repository that refused said.
interface RepoRefusal {
    readonly repo: string;
    readonly detail: string;
    readonly run?: PushRun | undefined;
}
const refusalQuestion = (push: PendingPush, refused: readonly RepoRefusal[]): PushQuestion => {
    const [only, ...others] = refused;
    if (only === undefined || others.length > 0) {
        // Several can't share a line; each row in the panel already carries its own reason.
        return {
            title: t(`workspace.usePushFlow.failed`, { verb: push.verb }),
            detail: t(`workspace.usePushFlow.reposRefusedEachRow`, { count: refused.length }),
        };
    }
    if (only.run === undefined) {
        // No run: a pull that failed ahead of the push, so the line names the repo itself.
        return { title: t(`workspace.usePushFlow.failed`, { verb: push.verb }), detail: `${only.repo}: ${only.detail}` };
    }
    // The run's own outcome names it; its command sits above the line, the predicate that follows.
    return { title: commandRunOutcome(only.run, push.verb), command: only.run.command, detail: only.detail };
};

/* WHICH PUSH RUNS THE MOMENT IS ABOUT: the ones a send in flight is writing, or the ones a refusal filed. Only. */
const runsInQuestion = (): readonly ReturnType<typeof usePushRun>[] => {
    if (sending.value) {
        return (pending.value?.targets ?? []).filter((target) => target.push).map((target) => usePushRun(target.repo, pending.value?.view));
    }
    return refusalRuns().map((run) => usePushRun(run.repo, (pending.value ?? standing.value?.push)?.view));
};

// The runs of the pushes in question no watcher here follows: one going that this window did not send (its progress is
// the daemon's run as last read), or a refusal heard or brought back. Each names the terminal it ran in.
const foundRuns = (): readonly PushRun[] => {
    if (sending.value) {
        return [];
    }
    const going = pushesGoing().flatMap((run) => (run.progress?.run === undefined ? [] : [run.progress.run]));
    return [...going, ...refusalRuns()];
};

// The terminal of the push in question, while it runs and for as long as its refusal stands: its watcher's, or for a
// push this window did not send, the one the daemon named.
const currentTerminal = (): { readonly session: string; readonly show: () => void } | undefined => {
    const watcher = runsInQuestion().find((candidate) => candidate.terminal.value !== undefined);
    if (watcher !== undefined) {
        return { session: watcher.terminal.value!, show: watcher.showTerminal };
    }
    const found = foundRuns().find((run) => run.session !== undefined);
    return found?.session === undefined ? undefined : { session: found.session, show: () => showPushTerminal(found) };
};

/* Closing the card leaves the standing verdict and its run available. */
const dismiss = (): void => {
    pending.value = undefined;
    sending.value = false;
    question.value = undefined;
    refusedRuns.value = [];
    fromMemory.value = false;
};

/* WHETHER THE WORLD HAS ANSWERED A REFUSED PUSH ITSELF: every repo it was for is listed, readable, and owes its remote
   nothing it was meant to carry (pushed from a terminal or by an agent, or levelled by a pull). A repo missing from the
   list or unreadable says nothing either way, so it keeps the verdict. */
const nothingLeftFor = (push: PendingPush, repos: readonly RepoChanges[]): boolean =>
    push.targets.every((target) => {
        const repo = repos.find((entry) => entry.repo === target.repo);
        if (repo === undefined || repo.error !== undefined) {
            return false;
        }
        return (!target.push || (ahead(repo) === 0 && !unpublished(repo))) && (!target.pull || behind(repo) === 0);
    });

/* A VERDICT ABOUT WORK THAT HAS SINCE GONE retires, card, badge, panel notice and each repo's own failure alike: left
   standing, it warns about a push nobody owes any more, and closing the card only hides it until the next press. Read
   against the copy the push was sent from, never another view's repos of the same name. */
const settle = (repos: readonly RepoChanges[], view: ViewScope): void => {
    const held = standing.value;
    if (held === undefined || sending.value || !sameScope(held.push.view ?? SHARED_SCOPE, view) || !nothingLeftFor(held.push, repos)) {
        return;
    }
    // The failures were filed in the push's own view, which the flow reads off `pending`: name it before clearing them.
    pending.value = held.push;
    for (const target of held.push.targets) {
        const filed = failuresNow().get(target.repo);
        // Only the refusal this verdict is about; a later failure in the same repo is news of its own.
        if (filed !== undefined && (filed.run === undefined ? held.runs.length === 0 : held.runs.includes(filed.run))) {
            dismissFailure(target.repo, pushView());
        }
    }
    dismiss();
    standing.value = undefined;
};

/** A read of one copy's repositories, as useChanges gives it. */
export type ReadRepos = (view: () => ViewScope) => { readonly repos: Readonly<Ref<readonly RepoChanges[]>> };

/**
 * Settles the standing verdict against the copy it is about, read for as long as it stands, so it retires with no panel
 * open on that copy (`read` is useChanges). While none stands, the shared tree's read is the one followed: the rail holds
 * it anyway. For the session's runner (pushVerdicts.ts), which is the one writer of a verdict's retirement by the world.
 */
export const settleStandingVerdict = (read: ReadRepos): void => {
    const view = computed(() => standing.value?.push.view ?? SHARED_SCOPE);
    const { repos } = read(() => view.value);
    watch(repos, (now) => settle(now, view.value), { immediate: true });
};

// The question a refusal heard or brought back raises, from its runs (each filed against its repository as it is raised,
// the same run, which is how `settle` knows its own refusal among a repository's).
const runsQuestion = (push: PendingPush, runs: readonly PushRun[]): PushQuestion =>
    refusalQuestion(push, runs.map((run) => ({ repo: run.repo, detail: refusalSummary(run), run })));

/**
 * A push the flow did not send from this window was refused (one found going after a reload, or one another window or
 * computer sent), from copy `view`: filed against its repository there and asked about as this window's own refusal is,
 * wherever the reader is. A send of this window's own that is out says how it went itself; the refusal is then only
 * filed. Backing up's refusals are left to the backup status.
 */
export const heardRefusal = (run: PushRun, view: ViewScope = SHARED_SCOPE): void => {
    if (sentByBackup(run)) {
        return;
    }
    if (sending.value) {
        const own = pending.value !== undefined && sameScope(pushView(), view) && pending.value.targets.some((target) => target.repo === run.repo);
        if (!own) {
            filePushRefusal(run, view);
        }
        return;
    }
    filePushRefusal(run, view);
    const push = foundPush([run.repo], view);
    pending.value = push;
    raise(push, runsQuestion(push, [run]), { runs: [run], at: Date.now() });
};

/**
 * The refusals the sandbox still holds from before this window looked (it keeps each copy's last push until the next),
 * back as the standing verdict a closed card leaves: not news, so no card. Each is filed against its repository in its
 * own copy; one verdict stands, the shared tree's where it has refusals, else the copy refused last. The world having
 * moved on since retires it as it would any verdict (`settle`). Nothing is brought back over a verdict or a push this
 * window has, nor any refusal backing up met, which the backup status says.
 */
export const restoreVerdict = (held: readonly HeldPush[]): void => {
    const refused = held.filter(({ run }) => (run.status === `failed` || run.status === `error`) && !sentByBackup(run));
    if (refused.length === 0 || pushGoing() || question.value !== undefined || standing.value !== undefined) {
        return;
    }
    for (const { run, view } of refused) {
        filePushRefusal(run, view);
    }
    const last = refused.toSorted((a, b) => (b.run.finishedAt ?? 0) - (a.run.finishedAt ?? 0))[0]!;
    const view = refused.some((push) => isShared(push.view)) ? SHARED_SCOPE : last.view;
    const runs = refused.filter((push) => sameScope(push.view, view)).map((push) => push.run);
    const push = foundPush(
        runs.map((run) => run.repo),
        view,
    );
    const at = Math.max(...runs.map((run) => run.finishedAt ?? 0));
    standing.value = { push, question: runsQuestion(push, runs), runs, at: at > 0 ? at : Date.now(), mark: workspaceChangeMark() };
};

const pushedWords = ({ what, pulledIn }: SentPush): string =>
    pulledIn > 0
        ? t(`workspace.usePushFlow.pushedAndPulledIn`, { what, count: pulledIn }, pulledIn)
        : t(`workspace.reviewPanel.pushedWhat`, { what });

export function usePushFlow() {
    const reposNeedingPull = computed(() => new Set(refusedRuns.value.filter(pushNeedsPull).map((run) => run.repo)));
    const canSyncAndRetry = computed(() => pending.value?.targets.some((target) => target.push && reposNeedingPull.value.has(target.repo)) === true);

    // Keep the existing guarded pull: it fast-forwards or replays commits, and refuses overlapping work before pushing.
    const syncAndRetry = (): void => {
        const push = pending.value;
        if (push === undefined || pushGoing() || !canSyncAndRetry.value) {
            return;
        }
        const targets = push.targets.map((target) =>
            target.push && reposNeedingPull.value.has(target.repo) ? { ...target, pull: true } : target,
        );
        void send({ ...push, targets });
    };

    // The one door every Push, Sync and Publish arrives at, so every refusal is asked about the same way. Sent from the
    // copy the Changes panel is reading unless the press names its own (a chat pushes what it committed in the shared tree).
    const askSync = (verb: string, what: string, targets: readonly SyncTarget[], view: ViewScope = workspaceView.value): void => {
        if (pushGoing()) {
            return;
        }
        void send({ verb, what, targets, view });
    };

    // The same push again, hook and all.
    const retry = (): void => {
        const push = pending.value;
        if (push !== undefined && !pushGoing()) {
            void send(push);
        }
    };

    return {
        // What is going out: the push this window sent, else the pushes it follows (another window's, or one a reload found).
        pending: computed(() => pending.value ?? goingPush()),
        since: computed(() => (sending.value ? since.value : (pushesGoing()[0]?.startedAt ?? since.value))),
        question: computed(() => question.value),
        /* The verdict is hidden while the card itself explains it. */
        held: computed(() => (question.value === undefined && !sending.value ? standing.value : undefined)),
        // Whether the tree has been written to since the verdict settled, so the hook may no longer say the same.
        heldStale: computed(() => (standing.value === undefined ? false : workspaceChangedSince(standing.value.mark))),
        // Whether the card on screen is being reprinted rather than reporting a run that just ended.
        fromMemory: computed(() => fromMemory.value),
        // When the standing verdict settled, for a surface that dates it; the clock is the reader's, not this module's.
        verdictAt: computed(() => standing.value?.at),
        // The just-sent note; the only thing this flow ever says about a success, and the words it is said in.
        pushed: computed(() => pushed.value),
        pushedLine: computed(() => (pushed.value === undefined ? undefined : pushedWords(pushed.value))),
        // How many of the remote's commits came in before the push on the card was refused all the same: they are here now,
        // so what the hook or the remote says is about them too.
        pulledIn: computed(() => pulledInBy(refusedRuns.value)),
        // Whether a push is in flight, sent here or followed; what the rail draws its spinner on.
        running: computed(() => pushGoing()),
        // The terminal of whichever run the moment is about; absent on a sandbox with no tmux wrapper, where a button
        // would only open an empty panel.
        terminal: computed(() => currentTerminal()?.session),
        // The git host whose sign-in refused the push, when connecting that account is what fixes it.
        connectHost: computed(() => refusalRuns().map(credentialHostOf).find((host) => host !== undefined)),
        failureDetails: computed(() => {
            const asked = question.value;
            if (asked === undefined) {
                return ``;
            }
            return [
                asked.title,
                asked.detail,
                ...refusedRuns.value.map((run) => `${run.repo}\n${run.command}\n${run.reason ?? ``}\n${run.output}`),
            ].join(`\n\n`);
        }),
        // What Fix with agent asks about the refusal on the card: each refused repo's own fix (gitFixes.ts), as one. None
        // where connecting an account is the fix, which no agent can do for the reader.
        fix: computed((): AgentFix | undefined => {
            const asked = question.value;
            const push = pending.value;
            if (asked === undefined || push === undefined) {
                return undefined;
            }
            if (refusalRuns().some((run) => credentialHostOf(run) !== undefined)) {
                return undefined;
            }
            const fixes = push.targets.map((target) => failuresNow().get(target.repo)?.fix).filter((fix) => fix !== undefined);
            return combinedFix(asked.title, fixes);
        }),
        canSyncAndRetry,
        syncAndRetry,
        showTerminal: (): void => currentTerminal()?.show(),
        askSync,
        retry,
        // The standing verdict back on screen, whole; what the panel's own press does.
        reopen,
        dismiss,
    };
}
