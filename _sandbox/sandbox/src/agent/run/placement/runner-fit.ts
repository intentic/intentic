import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { type Unreached, unreachedOn } from "../../../runners/sign-ins/reach.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";

/* A TURN GOES TO A RUNNER ITS SIGN-IN REACHES, which is every runner on this sandbox's build, for every sign-in this
   sandbox keeps (runners/sign-ins/reach.ts). For the two that are left, a program's own sign-in and a runner on an older
   build, it is said before anything is sent there (2026-12-27, cart-r4pe: prepared on "omen" for half a minute, then
   refused). A new chat has nothing on the runner yet, so it opens here instead and says so. One already there has its
   work there: on an older build its turn goes on to the dispatch, which updates the runner for it (runner-dispatch.ts),
   and on a program's own sign-in, which no update brings there, it is refused with the way on. */

type Routed = Pick<RoutedTurn, "agent" | "harness" | "placement">;
type Runners = Pick<Services, "runnerHub">;

/** The runner a turn asks its conversation onto, whether or not it can run there. */
export const askedRunner = (turn: Pick<AgentTurn, "placement">): string | undefined => (turn.placement?.kind === "runner" ? turn.placement.id : undefined);

const askedInVain = (services: Runners, turn: Routed): { readonly runner: string; readonly why: Unreached } | undefined => {
    const runner = askedRunner(turn);
    const why = runner === undefined ? undefined : unreachedOn(services, runner, turn);
    return runner === undefined || why === undefined ? undefined : { runner, why };
};

/** The runner a new conversation opens on: the one asked for, where the turn's sign-in reaches it; undefined for here. */
export const openingRunner = (services: Runners, turn: Routed): string | undefined => (askedInVain(services, turn) === undefined ? askedRunner(turn) : undefined);

const cannotRun = (turn: Routed, runner: string, why: Unreached): string => {
    const label = providerLabel(turn.agent);
    return why === "older"
        ? `The runner "${runner}" runs an older build, which can't use this sandbox's ${label} sign-in. Update it under Devices.`
        : `${label} can't run on the runner "${runner}" this way: this sign-in belongs to a program that keeps it in this sandbox.`;
};

/** What a conversation that opened here in the runner's place says of it; undefined for one that asked for no other place. */
export const openedHereNotice = (services: Runners, turn: Routed): AgentEvent | undefined => {
    const vain = askedInVain(services, turn);
    return vain === undefined ? undefined : { kind: "agent_notice", level: "info", text: `${cannotRun(turn, vain.runner, vain.why)} This chat runs here instead.` };
};

/** Why no build of `runner` could run the turn of a conversation already on it; undefined when one can. */
export const unfitForRunner = (services: Runners, turn: Routed, runner: string): string | undefined =>
    unreachedOn(services, runner, turn) === "program" ? `${cannotRun(turn, runner, "program")} Move the chat here to go on with its work.` : undefined;
