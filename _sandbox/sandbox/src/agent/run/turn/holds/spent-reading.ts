import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { type ModelChoice, rungModel } from "@intentic/sandbox-contract/models/model-pins";
import { bindingWindow, SPENT_UTILIZATION, usageAt } from "@intentic/sandbox-contract/models/plan-pools";
import type { Services } from "../../../../composition.js";
import { opt } from "../../../../opt.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import { FRESH_MS } from "../../../../usage/headroom.js";
import { type JudgedAccount, judgedAccounts } from "../../../../usage/serviceability/serviceability.js";
import type { ErrorFrame } from "../../frames/classify-failure.js";
import { routedTurn } from "../../frames/limits/limit-cause.js";
import { handPicked, spentAhead, spentDoor } from "./spent-door.js";

/* A PERSON'S TURN INTO A SPENT ALLOWANCE IS ANSWERED BEFORE ITS WORKSPACE IS SET UP, OFF A READING JUST TAKEN. On
   2026-12-26 a person pressed Send now on a chat whose three Codex accounts had each been read at 100% seconds before.
   The turn cut eleven worktrees, rebased, read its preflight and started Codex, 54 of its 62 seconds, to be refused by
   the first two requests it sent; the checkout's build caches went on copying for another minute.

   A person's message is not held on old records, since they may know what those do not: a limit reset claimed, a plan
   upgraded, a reading gone stale. A reading taken now knows all of that. So where the records call the turn spent with a
   reopening ahead, the accounts it could run on are read again, unless they were within the last minute, and the turn is
   held only where every one of them still shows a pool it spends full.

   A usage read is a page the provider serves for free. No model is asked anything here: the first version sent one small
   request to hear the refusal itself, and the owner turned it down, as no turn spends tokens to learn that it cannot run.

   What a reading cannot say never holds a person: one that could not be taken in time, an account with paid credits
   behind its plan (they may choose to spend those), and a refusal for an allowance no reading shows (an admin's credit, a
   pool the plan does not publish, a provider that publishes nothing). Those turns are set up and sent as they always were.
   A turn the sandbox started by itself is held on the records alone, here rather than after the same setup. */

// How long a person's turn waits for the readings before it is sent without them.
const READING_WAIT_MS = 5_000;
const READING_STATUS = "allowance";

export const HELD_ON_READING = "That was checked just now, before anything was sent. This message is held for when the allowance reopens.";

// What one account's reading says of the model: `full` where it was taken after `since` and shows a pool the model spends
// used up; `old` where taking it again could say so; `silent` where no reading of this account settles it.
type Said = "full" | "old" | "silent";

const saidOf = ({ facts: { usage } }: JudgedAccount, on: ModelChoice, since: number): Said => {
    if (usage === undefined) {
        return "silent";
    }
    if (usage.measuredAt <= since) {
        return "old";
    }
    const binding = bindingWindow(usageAt(usage, Date.now()), rungModel(on));
    return usage.paidCredits !== true && binding !== undefined && binding.utilization >= SPENT_UTILIZATION ? "full" : "silent";
};

// An account whose allowance is what stands in the way. One with its sign-in or its seat in the way serves no turn
// whatever is read of it, so it has nothing to say here.
const heldByAllowance = ({ state }: JudgedAccount): boolean => state.kind === "spent" || (state.kind === "blocked" && state.fix === "wait");

/**
 * The refusal a turn is held on before its workspace is set up, or undefined to set it up and send it: the records' own
 * for a turn the sandbox started (spentDoor), and for a person's, a reading of every account it could run on taken within
 * the last minute (FRESH_MS), here where none is on file. Judged on the account a person picked by hand, else on every
 * account, since a turn on a spent one moves to any other with room (turn-facts.ts accountRouteOf); a routed turn is
 * bound to none. Says it is checking while it reads.
 */
export async function* spentBeforeSetup(
    services: Services,
    input: RoutedTurn,
    signal: AbortSignal | undefined,
): AsyncGenerator<AgentEvent, ErrorFrame | undefined> {
    const known = await spentDoor(services, input);
    if (known !== undefined) {
        return known;
    }
    const { agent: provider, model, conversationId } = input;
    const picked = handPicked(input) && !routedTurn(provider, input.harness) ? input.account : undefined;
    const on: ModelChoice = { provider, model: model ?? "", ...opt("account", picked) };
    const startedAt = Date.now();
    const since = startedAt - FRESH_MS;
    // The records as they stand: undefined where they do not call it spent, else that verdict and what each account says.
    const read = async () => {
        const spent = await spentAhead(services, on);
        if (spent === undefined) {
            return undefined;
        }
        const accounts = (await judgedAccounts(services, provider, rungModel(on))).filter(
            (account) => (picked === undefined || account.id === picked) && heldByAllowance(account),
        );
        return { spent, said: accounts.map((account) => saidOf(account, on, since)) };
    };
    // Never the turn's failure: it goes where its accounts cannot be judged, as it would with nothing on file.
    const judge = () =>
        read().catch((error: Error) => {
            services.logger.warn(
                { err: error, conversationId, provider },
                "allowance checked before a turn: its accounts could not be judged, so the turn goes",
            );
            return undefined;
        });
    let now = await judge();
    if (now === undefined || now.said.includes("silent")) {
        return undefined;
    }
    const reread = now.said.includes("old");
    if (reread) {
        yield { kind: "agent_status", key: READING_STATUS, text: `Checking whether ${providerLabel(provider)}'s allowance is back…` };
        // Watched: the person who sent it is waiting on the answer. The bound still keeps it to one read a minute.
        await services.headroom.refresh({
            scope: { providers: [provider], ...opt("account", picked) },
            maxAgeMs: FRESH_MS,
            watched: true,
            withinMs: READING_WAIT_MS,
        });
        yield { kind: "agent_status", key: READING_STATUS, text: null };
        signal?.throwIfAborted();
        now = await judge();
    }
    const held = now !== undefined && now.said.length > 0 && now.said.every((said) => said === "full");
    services.logger.info(
        {
            conversationId,
            provider,
            ...opt("model", model),
            held,
            reread,
            tookMs: Date.now() - startedAt,
            ...(now === undefined ? {} : { said: now.said, reopensAt: new Date(now.spent.reopensAt * 1000).toISOString() }),
        },
        held
            ? "turn held before its workspace was set up: every account it could run on was just read as spent"
            : "allowance checked before a turn: the readings do not settle that it is spent, so the turn goes",
    );
    return held && now !== undefined
        ? { kind: "error", code: "rate_limit", message: `${now.spent.reason} ${HELD_ON_READING}`, resetsAt: now.spent.reopensAt }
        : undefined;
}
