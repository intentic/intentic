import { errorMessage } from "@intentic/base/errors";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type AutoFixCandidate, autoFixPicks, jobOnLadder, type JobPlacement } from "@intentic/sandbox-contract/state/fixes/auto-fix";
import { agentAsked } from "../owed.js";
import type { Item } from "../wire.js";
import { FORGE_FIX, type FixOutcome } from "./fix.js";
import { fixBase } from "./snapshot.js";

/* AN AGENT ON AN ITEM WITHOUT A PRESS (2026-12-21). Until then every item waited for somebody to press Fix or Review
   with agent, however plainly the press was the next move: a bump pull request whose checks failed sat in the Inbox at
   "Checks fail · Review with agent" for five hours. After each round the backend now presses it itself, as the
   extension, for the items the press is asked for and no agent was ever on, by the rule every source of findings shares
   (the contract's state/fixes/auto-fix.ts): only while this extension's job is on a rung of the model ladder (Sandbox ▸
   Agent ▸ Jobs), once per item, what moved in the last three days, a few at a time and a day's ceiling.

   And only for an item whose author could already write to the repository. Whoever opens an issue or a pull request
   writes part of the brief, and an agent that starts by itself on anybody's words is a way to spend the owner's
   allowance from outside: a stranger's item keeps waiting for a person's press, or for an automation on this
   extension's listener, which the owner's floor for strangers holds (wake.ts). What the agent does is the press's own
   turn: an issue's fix waits on its branch for review, a pull request's review reports to the owner, and nothing is
   written on the forge. A batch of security alerts is about the default branch, which only writers push to, so it
   starts too; it is cut at most once a day a repository (alerts.ts), and malware at once. */

// GitHub's word for an author who can push to the repository: its owner, a member of its organisation, a collaborator.
// GitLab's lists carry none, so there only the connected account's own items start unasked.
const WRITERS: ReadonlySet<string> = new Set([`OWNER`, `MEMBER`, `COLLABORATOR`]);

/** Whether an item is one the backend presses the agent press for: the press is the item's next move, no agent was
 *  ever joined to it (a press's, or an automation's wake), and its author can already write to the repository. */
export const startsUnasked = (item: Item): boolean =>
    item.agent === undefined && agentAsked(item) && (item.own || item.alerts !== undefined || WRITERS.has(item.association ?? ``));

// What an agent was started on, for the log.
const WHAT: Readonly<Record<Item[`kind`], string>> = {
    issue: `an issue nobody was on`,
    pull: `a pull request to review`,
    malware: `malware nobody was on`,
    "code-scanning": `code scanning alerts nobody was on`,
};

const candidateOf = (item: Item): AutoFixCandidate<Item> => ({ base: fixBase(item.id), since: item.updatedAt, of: item });

// Whether a conversation is one of this extension's own attempts, by the family `fixBase` mints.
const mine = (conversationId: string): boolean => conversationId.startsWith(`forge-`);

export interface AutoDeps {
    // The jobs as the daemon serves them now, each with the setup it is on.
    readonly jobs: () => Promise<readonly JobPlacement[]>;
    // The board's items, joined with the agent on each.
    readonly items: () => Promise<readonly Item[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
    readonly archivedIds: () => Promise<readonly string[]>;
    // The press itself, with nobody pressing.
    readonly fix: (item: Item) => Promise<FixOutcome>;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

export interface AutoFixer {
    // One pass over the board, leaving out the items named (what the round just handed the listener); answers the items
    // an agent was started on.
    readonly pass: (leave?: ReadonlySet<string>) => Promise<readonly Item[]>;
}

export const createAutoFixer = (deps: AutoDeps): AutoFixer => {
    // When this backend started an agent without a press, for the day's ceiling. In memory: a restart forgets the count,
    // never the items, since an item an attempt exists for is not started again.
    const started: number[] = [];
    return {
        pass: async (leave = new Set()) => {
            if (!jobOnLadder(await deps.jobs(), FORGE_FIX)) {
                return [];
            }
            const candidates = (await deps.items()).filter((item) => !leave.has(item.id) && startsUnasked(item)).map(candidateOf);
            if (candidates.length === 0) {
                return [];
            }
            const picks = autoFixPicks(candidates, { roster: await deps.roster(), archivedIds: await deps.archivedIds(), mine, started, now: deps.now() });
            const begun: Item[] = [];
            for (const item of picks) {
                try {
                    const outcome = await deps.fix(item);
                    if (outcome.kind === `started`) {
                        started.push(deps.now());
                        begun.push(item);
                        deps.log(`started ${outcome.conversationId} on ${item.id} without a press: ${WHAT[item.kind]}`);
                    }
                } catch (error) {
                    // The daemon refused the start (no model can serve, the sandbox is full): the item stays the reader's.
                    deps.log(`could not start an agent on ${item.id} without a press: ${errorMessage(error)}`);
                }
            }
            return begun;
        },
    };
};
