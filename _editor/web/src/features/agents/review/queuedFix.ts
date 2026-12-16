import { sandboxRef } from "@intentic/extension-api";
import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { t } from "@intentic/ui/i18n";
import { computed, effectScope, type EffectScope, onScopeDispose, type Ref, watch } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { agentWork, type ResolveAsk } from "../../../models/fleet/agentActions";
import { askedAgents, askedOf, forgetAsk, handBackConflict } from "../../../models/fleet/presses/handBack";
import { useAgents } from "../../../models/fleet/useAgents";
import { operationRunning, startOperation } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { dropHeldFix, fixEnded, heldFixesOffered, queueHeldFix, useHeldFixes } from "./heldFixes";

// THE FIX THAT WAITS FOR A TURN TO END, AND THE MARK OF A CONFLICT HANDED BACK (models/fleet/presses/handBack.ts). Both
// are the review's presses (useAgentChanges), the hand-back the board's drop too, and both used to be finished by the
// review page itself: the fix queued mid-turn was asked by a
// watch in the page's composable, and the "the agent is on it" mark was taken down by another. The page is one the
// reader leaves, for the board or another agent's review, and whatever the turn did while it was closed went unheard:
// the queued fix never went, and the mark stood, so the review came back saying "Fixing…" with Fix and Land hidden
// until a reload. What becomes of both now runs from one of the session's runners (`startQueuedFixes`, beside the queued
// commit, shell/editorRunners.ts), reading the roster as the page reads it; the page only draws them and takes presses.
//
// THE SANDBOX HOLDS THE QUEUED FIX WHERE IT CAN (heldFixes.ts). A queue kept in this page died with a reload and was
// invisible to every other window, so a sandbox that offers it keeps the fix itself and asks the moment the turn ends:
// the press records it there, "Queued", Cancel and the "Fixing…" of the turn it started read it there, and the runner
// only says how one ended without asking (`followHeldFixes`), as the review's own resolve press would have. The
// page-held queue below stays for a sandbox that does not offer it.

// Agents whose fix was pressed while a turn of theirs ran: asked when that turn ends rather than said into it, since a
// rebase steered into the middle of other work would derail both. Held in this window, like the hand-back's mark.
const fixAfterTurn = sandboxRef<ReadonlySet<string>>(() => new Set());
const without = (set: Ref<ReadonlySet<string>>, id: string): void => {
    if (!set.value.has(id)) {
        return;
    }
    const next = new Set(set.value);
    next.delete(id);
    set.value = next;
};

/** Whether a fix pressed mid-turn waits for that turn to end. */
const fixQueuedOf = (id: string): boolean => fixAfterTurn.value.has(id);
/**
 * Queues the fix for when the agent's running turn ends: sandbox `at` asks it then where it keeps the queue, else
 * startQueuedFixes does. The sandbox's refusal of the press is thrown, for the press to keep as its failure.
 */
const queueFix = async (at: string | undefined, id: string): Promise<void> => {
    if (heldFixesOffered(at)) {
        await queueHeldFix(at, id);
        return;
    }
    fixAfterTurn.value = new Set(fixAfterTurn.value).add(id);
};
/** Takes a queued fix back before its turn ended: `fix`, sandbox `at`'s own one, when it holds the queue. */
export const cancelQueuedFix = (at: string | undefined, id: string, fix?: QueuedFix): void => {
    if (heldFixesOffered(at)) {
        // Refused only once it is asking, which is past taking back: the ask then shows as the turn it starts.
        void dropHeldFix(at, id, fix?.id);
        return;
    }
    without(fixAfterTurn, id);
};

/**
 * One agent's fix in sandbox `at` as the review draws it: `fix`, the sandbox's own record where it holds the queue;
 * `queued` while it waits for the turn to end; `asked` from the press until the turn it started is over, however it was
 * pressed.
 */
export const useFixStanding = (id: () => string, at: () => string | undefined) => {
    const held = useHeldFixes(at);
    const fix = computed(() => (heldFixesOffered(at()) ? held.value.find((one) => one.agent === id()) : undefined));
    const queued = computed(() => (heldFixesOffered(at()) ? fix.value?.state === `waiting` : fixQueuedOf(id())));
    const asked = computed(() => askedOf(id()) || fix.value?.state === `asking` || fix.value?.state === `asked`);
    return { fix, queued, asked };
};

/** Whether the roster has this agent in a turn: what a queued fix waits on, and what an ask lives as long as. */
export const inTurnOf = (id: string): boolean => {
    const card = useAgents().agentById(id);
    return card !== undefined && turnInFlight(card);
};

/**
 * Where the review files its presses on one agent's work: one at a time, kept in the ledger under the card rather than
 * in the page, so the queue's ask is the review's own press when the page is opened again (its busy, its error line).
 */
export const reviewWork = (id: string, at?: string): string => `${agentWork(id, at)}/review`;

// The review's press: a refusal (e.g. a stale report) is thrown, for the press to keep as its failure like any other.
const askToResolve = async (id: string, send?: () => Promise<ResolveAsk>): Promise<void> => {
    const ask = await handBackConflict(id, send);
    // A press that found nothing left and put the card right is not a declined mutation: it takes the same
    // floating receipt the board gives it, rather than this panel's error line.
    if (ask.kind === `settled`) {
        useNotifications().say(ask.why);
    }
    if (ask.kind === `refused`) {
        throw new Error(ask.why);
    }
};

/** The queue press as the ledger runs it: the sandbox's refusal of it is kept as the review's failure. */
export const queuePress = (at: string | undefined, id: string, called: string) => ({
    what: t(`agents.useAgentChanges.askingResolve`, { name: called }),
    failed: t(`agents.useAgentChanges.askResolveFailed`),
    task: () => queueFix(at, id),
});

/** The resolve press as the ledger runs it, the same words and ask whether the review's button sent it or its queue. */
export const resolvePress = (id: string, called: string, send?: () => Promise<ResolveAsk>) => ({
    what: t(`agents.useAgentChanges.askingResolve`, { name: called }),
    failed: t(`agents.useAgentChanges.askResolveFailed`),
    task: () => askToResolve(id, send),
});

// A queued fix whose turn has ended, asked under the review's own key. Not quiet, unlike the page's press: a refusal
// that ends while nobody has the review open reaches the reader as a receipt, and the page shows it when opened. A sent
// ask says nothing, since the turn it starts shows itself on the board.
const askQueued = (id: string): void => {
    without(fixAfterTurn, id);
    const called = useAgents().agentById(id)?.title ?? t(`agents.agentStatus.untitledAgent`);
    void startOperation(`${reviewWork(id)}/resolve`, { ...resolvePress(id, called), tag: `resolve`, quietWhen: () => true });
};

// Armed only while something is asked or queued. The asks first: one whose turn was seen running and is now over is
// done. Then the queue: a fix whose agent is out of its turn goes, once nothing else pressed on that review still runs
// (a land), which the page's own presses wait on too.
const follow = (): void => {
    const working = computed(() => [...askedAgents()].filter(inTurnOf));
    watch(working, (now, before) => {
        for (const id of before.filter((was) => !now.includes(was))) {
            forgetAsk(id);
        }
    });
    const due = computed(() => [...fixAfterTurn.value].filter((id) => !inTurnOf(id) && !operationRunning(reviewWork(id))));
    watch(
        due,
        (ids) => {
            for (const id of ids) {
                askQueued(id);
            }
        },
        { immediate: true },
    );
};

// Why a fix the sandbox held ended without asking, in the words the review's own press says it: undefined for a clash
// that had gone, which is good news.
const refusalOf = (fix: QueuedFix): string | undefined => {
    if (fix.state === `withdrawn`) {
        return undefined;
    }
    if (fix.why === `workspace`) {
        const files = fix.files ?? 1;
        return t(`agents.agentActions.rebaseCantReach`, { count: files }, files);
    }
    if (fix.why === `unreachable`) {
        return t(`agents.agentActions.landCouldntReach`, { repos: (fix.repos ?? []).join(`, `) });
    }
    return fix.reason ?? t(`agents.useAgentChanges.askResolveFailed`);
};

// A fix the sandbox held that ended without asking, filed under the review's own key as its queued ask was in this page:
// a refusal heard while nobody has the review open is a receipt, and the review opened again shows it; a clash that had
// gone says the agent is ready to land. Then put away, so the next window to connect does not say it again.
const tellFix = (at: string | undefined, fix: QueuedFix): void => {
    void dropHeldFix(at, fix.agent, fix.id);
    // Discarded, or no longer working on a branch of its own: nothing to say about a review that is gone.
    if (fix.why === `gone`) {
        return;
    }
    const called = useAgents().agentById(fix.agent)?.title ?? t(`agents.agentStatus.untitledAgent`);
    const why = refusalOf(fix);
    void startOperation(`${reviewWork(fix.agent)}/resolve`, {
        what: t(`agents.useAgentChanges.askingResolve`, { name: called }),
        failed: t(`agents.useAgentChanges.askResolveFailed`),
        tag: `resolve`,
        quietWhen: () => true,
        task: async () => {
            if (why !== undefined) {
                throw new Error(why);
            }
            useNotifications().say(t(`agents.agentActions.readyToLand`));
        },
    });
};

// What became of the fixes the sandbox held, said once in this window, and only to the person who pressed.
const followHeldFixes = (): void => {
    // The sandbox this runner was started for, which it follows until the next switch starts it again.
    const scope = useSandboxScope();
    const held = useHeldFixes(scope.at);
    const heard = new Set<string>();
    watch(
        held,
        (fixes) => {
            const me = useAuth().user.value?.email.toLowerCase();
            for (const fix of fixes) {
                if (fixEnded(fix) && !heard.has(fix.id) && (fix.by === undefined || fix.by.toLowerCase() === me)) {
                    heard.add(fix.id);
                    tellFix(scope.at(), fix);
                }
            }
        },
        { immediate: true },
    );
};

/**
 * The runner, a `sandbox` one (shell/editorRunners.ts: the main window's session, started again for each sandbox): asks
 * each queued fix once its agent's turn ends, and takes an ask's mark down once the turn it started is over, wherever
 * the reader is; where the sandbox holds the queue, says how each of its fixes ended without asking. Idle, it reads
 * nothing but whether anything is asked or queued, and the sandbox's list.
 */
export const startQueuedFixes = (): void => {
    followHeldFixes();
    const armed = computed(() => askedAgents().size > 0 || fixAfterTurn.value.size > 0);
    let scope: EffectScope | undefined;
    watch(
        armed,
        (on) => {
            scope?.stop();
            scope = undefined;
            if (on) {
                scope = effectScope();
                scope.run(follow);
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => scope?.stop());
};
