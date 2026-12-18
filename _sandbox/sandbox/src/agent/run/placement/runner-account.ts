import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Services } from "../../../composition.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { credentialsTravel } from "../../../runners/runner-scheduler.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import type { TurnRefusal } from "../../providers/adapter.js";
import { accountRefusal, routedInput, routeWarnings } from "../decide/turn-decision.js";
import { accountRouteFor } from "../decide/turn-facts.js";
import { refusalFrame } from "../frames/error-frames.js";
import { dispatchSettled } from "../settle/runner-settlement.js";
import { moveConversation } from "../turn/turn-plan.js";

/* A RUNNER'S TURN IS ROUTED TO ITS ACCOUNT HERE, BEFORE IT IS SENT. A local turn is moved off an account that cannot serve
   it as it is planned (turn-facts.ts accountRouteOf: an account its organisation switched off, one the records call
   spent, a cold cache onto clearly more room, then the reach of the people it works for). A turn placed on a runner is
   planned there, by a daemon that holds none of this sandbox's accounts: it borrows the credential of whichever account
   the turn names, or the conversation remembers, through the credential door (runner-credentials.routes.ts), which lends
   a named account as named. So a conversation on a runner whose account was switched off was sent there turn after turn
   to be refused, beside another account that could serve it (found by the 2026-09-26 audit of the move off a blocked
   account, fixed 2026-12-17). The route is now taken here, by the same code a local turn plans with, and the runner is
   sent the account it lands on. A loop whose credential does not travel (every runtime but Claude Code's) runs on the
   runner's own sign-in, which nothing here can judge, and goes as it came. */

/** A runner's turn as it goes, on the account its route lands on, or the refusal it is held with. */
export type RunnerAccountRoute = { readonly ok: true; readonly input: RoutedTurn & { readonly conversationId: string } } | TurnRefusal;

/**
 * Routes a turn bound for a runner to its account, as a local turn's planning does: the route read (turn-facts.ts
 * accountRouteFor), the refusal decided (turn-decision.ts accountRefusal), the move written and said (turn-plan.ts
 * moveConversation), and the turn named for the account it runs on (turn-decision.ts routedInput).
 */
export const runnerAccountRoute = async (services: Services, input: RoutedTurn & { readonly conversationId: string }): Promise<RunnerAccountRoute> => {
    if (!credentialsTravel(input.agent, input.harness)) {
        return { ok: true, input };
    }
    const route = await accountRouteFor(services, input);
    const refused = accountRefusal(route, input);
    for (const { fields, message } of refused?.warnings ?? routeWarnings(route, input)) {
        services.logger.warn({ ...fields, runner: true }, message);
    }
    if (refused !== undefined) {
        const { warnings: _logged, spawn: _none, ...refusal } = refused;
        return refusal;
    }
    if (route.kind === "move") {
        await moveConversation(services, input.conversationId, route);
    }
    const { account } = routedInput(input, services.agents.entry(input.conversationId), route);
    return { ok: true, input: account === input.account ? input : { ...input, account } };
};

/**
 * A runner's turn sent on the account its route lands on and settled here (runner-settlement.ts dispatchSettled), or
 * refused before anything is sent, with the frame a local turn's planning refusal draws.
 */
export async function* dispatchAccountRouted(
    services: Services,
    input: RoutedTurn & { readonly conversationId: string },
    runner: string,
    worktree: ConversationWorktree,
    signal: AbortSignal | undefined,
): AsyncGenerator<AgentEvent> {
    const routed = await runnerAccountRoute(services, input);
    if (!routed.ok) {
        yield refusalFrame(routed, input.unattended === true);
        yield { kind: "done" };
        return;
    }
    yield* dispatchSettled(services, routed.input, runner, worktree, signal);
}
