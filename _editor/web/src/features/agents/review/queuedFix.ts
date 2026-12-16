import { sandboxRef } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { computed, effectScope, type EffectScope, onScopeDispose, type Ref, watch } from "vue";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { agentWork, askAgentToResolve, type ResolveAsk } from "../../../models/fleet/agentActions";
import { useAgents } from "../../../models/fleet/useAgents";
import { operationRunning, startOperation } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";

// HANDING A LAND CONFLICT BACK TO ITS AGENT, AND THE FIX THAT WAITS FOR A TURN TO END. Both are the review's presses
// (useAgentChanges), and both used to be finished by the review page itself: the fix queued mid-turn was asked by a
// watch in the page's composable, and the "the agent is on it" mark was taken down by another. The page is one the
// reader leaves, for the board or another agent's review, and whatever the turn did while it was closed went unheard:
// the queued fix never went, and the mark stood, so the review came back saying "Fixing…" with Fix and Land hidden
// until a reload. What becomes of both now runs from the workspace runtime (`startQueuedFixes`, beside the queued
// commit), reading the roster as the page reads it; the page only draws them and takes presses.

// Agents whose land conflict the user has handed back to them, from the press until the turn it started is over.
const askedByAgent = sandboxRef<ReadonlySet<string>>(() => new Set());
// Agents whose fix was pressed while a turn of theirs ran: asked when that turn ends rather than said into it, since a
// rebase steered into the middle of other work would derail both. Held in this window, like `askedByAgent`.
const fixAfterTurn = sandboxRef<ReadonlySet<string>>(() => new Set());
const without = (set: Ref<ReadonlySet<string>>, id: string): void => {
    if (!set.value.has(id)) {
        return;
    }
    const next = new Set(set.value);
    next.delete(id);
    set.value = next;
};
const forgetAsk = (id: string): void => without(askedByAgent, id);

/** Whether the user has handed this agent's conflict back to it, and the turn that started is not over. */
export const askedOf = (id: string): boolean => askedByAgent.value.has(id);
/** Whether a fix pressed mid-turn waits for that turn to end. */
export const fixQueuedOf = (id: string): boolean => fixAfterTurn.value.has(id);
/** Queues the fix for when the agent's running turn ends (startQueuedFixes asks it then). */
export const queueFix = (id: string): void => {
    fixAfterTurn.value = new Set(fixAfterTurn.value).add(id);
};
/** Takes a queued fix back before its turn ended. */
export const cancelQueuedFix = (id: string): void => without(fixAfterTurn, id);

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

/**
 * Hands a land conflict back to its agent, from wherever it was pressed (the review's Fix, its queue, the board's drop):
 * marked asked on the press, unmarked once the press turns out to start no turn, and otherwise until the turn it started
 * is over (startQueuedFixes). One way in, so a review opened after a drop on the board says the agent is on it rather
 * than offering Fix again. `send`: the press's own way of asking (Keep deleted commits the owner's deletion first).
 */
export const handBackConflict = async (id: string, send: () => Promise<ResolveAsk> = () => askAgentToResolve(id)): Promise<ResolveAsk> => {
    askedByAgent.value = new Set(askedByAgent.value).add(id);
    let ask: ResolveAsk = { kind: `dropped` };
    try {
        ask = await send();
    } finally {
        if (ask.kind !== `sent`) {
            forgetAsk(id);
        }
    }
    return ask;
};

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
    const working = computed(() => [...askedByAgent.value].filter(inTurnOf));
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

/**
 * The runner, started once for the main window (WorkspaceRuntime) and never stopped: asks each queued fix once its
 * agent's turn ends, and takes an ask's mark down once the turn it started is over, wherever the reader is. Idle, it
 * reads nothing but whether anything is asked or queued.
 */
export const startQueuedFixes = (): void => {
    const armed = computed(() => askedByAgent.value.size > 0 || fixAfterTurn.value.size > 0);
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
