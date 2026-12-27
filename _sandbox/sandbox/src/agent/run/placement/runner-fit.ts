import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { credentialsTravel } from "../../../runners/runner-scheduler.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";

/* A TURN GOES TO A RUNNER ONLY ON A MODEL WHOSE SIGN-IN REACHES IT (2026-12-27). A spawned child was already refused such
   a machine (runners/child-placement.ts), a chat's own turn was sent: cart-r4pe, a new chat on Gemini put
   on "omen", was prepared there for half a minute and refused with "Connect your Google sign-in", with seventeen Google
   accounts untouched here. No runner holds a sign-in of its own, so no such turn ever ran on one.
   A new chat has nothing on the runner yet, so it opens here instead and says so. One already there has its work there,
   and a chat leaves its machine only when a person moves it (runners/move/move-here.ts), so its turn is refused with the
   way on. */

type Routed = Pick<RoutedTurn, "agent" | "harness" | "placement">;

/** The runner a turn asks its conversation onto, whether or not it can run there. */
export const askedRunner = (turn: Pick<AgentTurn, "placement">): string | undefined => (turn.placement?.kind === "runner" ? turn.placement.id : undefined);

/** The runner a new conversation opens on: the one asked for, where the turn's sign-in reaches it; undefined for here. */
export const openingRunner = (turn: Routed): string | undefined => (credentialsTravel(turn.agent, turn.harness) ? askedRunner(turn) : undefined);

const cannotRun = (turn: Routed, runner: string): string => `${providerLabel(turn.agent)} can't run on the runner "${runner}": its sign-in stays in this sandbox.`;

/** What a conversation that opened here in the runner's place says of it; undefined for one that asked for no other place. */
export const openedHereNotice = (turn: Routed): AgentEvent | undefined => {
    const runner = askedRunner(turn);
    return runner === undefined || openingRunner(turn) !== undefined
        ? undefined
        : { kind: "agent_notice", level: "info", text: `${cannotRun(turn, runner)} This chat runs here instead.` };
};

/** Why the turn of a conversation already on `runner` cannot run there; undefined when it can. */
export const unfitForRunner = (turn: Routed, runner: string): string | undefined =>
    credentialsTravel(turn.agent, turn.harness)
        ? undefined
        : `${cannotRun(turn, runner)} Press Move here under "Where this runs" to go on here with this chat's work, or pick a Claude Code model, which can run there.`;
