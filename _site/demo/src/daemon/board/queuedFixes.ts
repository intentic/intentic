import { agentBlockers, blockersOf, landConflictPrompt, userBlockers } from "@intentic/sandbox-contract/events/land-conflict";
import type { QueuedFix, QueuedFixes } from "@intentic/sandbox-contract/schemas/queued-fix";
import { refuse } from "@intentic/contract-serve";
import { pushRuntime } from "../runtimePush";
import { sayOrBook } from "./queue";
import { conflictsOf } from "./review";
import { listeners, OWNER, roster } from "./roster";

// A LAND CONFLICT'S FIX PRESSED WHILE ITS CONVERSATION'S TURN RUNS, as the daemon keeps it
// (conversations/land/settle/queued-fixes.ts), held for this page's life: one per conversation, asked the moment no turn
// holds it. Asking reads the clash again first: nothing left is `resolved`, only the person's own edits in the way is
// refused, and anything a rebase reaches starts the turn that fixes it, which the record stays `asked` for until that
// turn is over. Every move is pushed as the `intents` domain.

type Ending = Pick<QueuedFix, `state`> & Partial<Pick<QueuedFix, `why` | `files` | `repos`>>;

const held = new Map<string, QueuedFix>();
let pressed = 0;

const cardOf = (id: string) => roster.agents.find((agent) => agent.id === id);
const inTurn = (id: string): boolean => cardOf(id)?.status === `running`;

const end = (fix: QueuedFix, ending: Ending): void => {
    held.set(fix.agent, { ...fix, ...ending, settledAt: Date.now() });
};

// What asking comes to once the turn is over, from the clash as the review reads it now.
const ask = (fix: QueuedFix): void => {
    if (cardOf(fix.agent) === undefined) {
        end(fix, { state: `withdrawn`, why: `gone` });
        return;
    }
    const conflicts = conflictsOf(fix.agent).conflicts ?? [];
    const blockers = blockersOf(conflicts);
    if (conflicts.length === 0) {
        end(fix, { state: `withdrawn`, why: `resolved` });
    } else if (agentBlockers(blockers).length > 0) {
        sayOrBook({ conversationId: fix.agent, prompt: landConflictPrompt(conflicts) });
        end(fix, { state: `asked` });
    } else {
        const yours = userBlockers(blockers).length;
        end(fix, yours > 0 ? { state: `refused`, why: `workspace`, files: yours } : { state: `refused`, why: `unreachable`, repos: conflicts.map((conflict) => conflict.repo) });
    }
};

// The board moved: a waiting fix whose turn is over is asked, and one asked whose turn is over is done with. Read after
// the move that called for it, as the daemon follows its conversations.
listeners.add((event) => {
    if (event.kind !== `agents`) {
        return;
    }
    queueMicrotask(() => {
        let moved = false;
        for (const fix of held.values()) {
            if (inTurn(fix.agent) || (fix.state !== `waiting` && fix.state !== `asked`)) {
                continue;
            }
            if (fix.state === `waiting`) {
                ask(fix);
            } else {
                held.delete(fix.agent);
            }
            moved = true;
        }
        if (moved) {
            pushRuntime(`intents`);
        }
    });
});

export const queueFix = (id: string): QueuedFix => {
    if (cardOf(id) === undefined) {
        return refuse(`No such agent.`, 404);
    }
    pressed += 1;
    const fix: QueuedFix = { id: `demo-queued-fix-${String(pressed)}`, agent: id, queuedAt: Date.now(), by: OWNER.email, state: `waiting` };
    held.set(id, fix);
    if (!inTurn(id)) {
        ask(fix);
    }
    pushRuntime(`intents`);
    return held.get(id) ?? fix;
};

export const queuedFixes = (): QueuedFixes => ({ fixes: [...held.values()] });

/** Takes back the conversation's fix, or puts away how it ended: only `fix` when named, so one pressed since stays. */
export const dropQueuedFix = (id: string, fix: string | undefined): void => {
    const standing = held.get(id);
    if (standing === undefined || (fix !== undefined && standing.id !== fix)) {
        return;
    }
    held.delete(id);
    pushRuntime(`intents`);
};
