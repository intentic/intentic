import { capabilitiesOf, signInKeptBy } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { RunnerHub } from "../runner-peer.js";

/* WHICH RUNNERS A TURN'S SIGN-IN REACHES (2026-12-27). A runner is this sandbox on another computer, so what runs here
   runs there: it holds no sign-in of its own and reads this sandbox's in their place (lent-stores.ts), whichever provider
   and loop the turn is on. Until that day only the Claude Code loop asked this sandbox for its credential, every other
   loop read the runner's empty stores, and cart-r4pe, a chat on Gemini put on "omen", was refused with "Connect your
   Google sign-in" beside seventeen Google accounts. What is left are two facts, never a list of providers:
   - `program`: the sign-in is a vendor program's own, kept and renewed in its home here (signInKeptBy). A second copy
     would sign the first one out, so no runner is given one.
   - `older`: the runner's build is from before it could ask for the rest (RUNNER_CAPABILITIES `lent-sign-ins`), and
     knows the Claude Code loop's alone. An update ends it. */

export type Unreached = "program" | "older";

// The Claude Code loop's credential is asked for turn by turn (runner-credentials.ts), which every runner build does.
const askedPerTurn = (provider: AgentProvider, harness: AgentHarness): boolean => capabilitiesOf(provider, harness).runtime === "claude-code";

/** Whether this sandbox can lend the turn's sign-in to a runner at all, whichever build that runs. */
export const signInLends = (provider: AgentProvider, harness: AgentHarness): boolean =>
    askedPerTurn(provider, harness) || signInKeptBy(provider, harness) === "sandbox";

/** Why the turn's sign-in does not reach this runner; undefined when it does. A runner that has not said hello since this
 *  daemon started counts as reached: the dispatch asks again once it is there (runner-dispatch.ts). */
export const unreachedOn = (
    services: { readonly runnerHub: Pick<RunnerHub, "state"> },
    runner: string,
    turn: { readonly agent: AgentProvider; readonly harness: AgentHarness },
): Unreached | undefined => {
    if (askedPerTurn(turn.agent, turn.harness)) {
        return undefined;
    }
    if (!signInLends(turn.agent, turn.harness)) {
        return "program";
    }
    const { announced } = services.runnerHub.state(runner);
    return announced === undefined || announced.capabilities?.includes("lent-sign-ins") === true ? undefined : "older";
};
