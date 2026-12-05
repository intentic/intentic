import { canonicalHarness, endpointIdOf, isTrialProvider, loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { type HarnessProfile, resolveHarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { runtimeRoute } from "../../../privacy/privacy-trust.js";
import { turnRole } from "../../../roles/roles.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { servedEndpointModel } from "../../prompt/window/context-budget.js";
import { harnessFactsOf, profileSettings } from "./harness-profile.js";

/* THE LOOP A PROFILE PICKS (2026-12-05).

   An endpoint turn naming no loop of its own (`native`, the provider's default: Claude Code) runs on the first loop its
   harness profile lists (contract models/harness/harness-profile.ts `loops`) that the endpoint offers and this sandbox
   can run. Lean lists Pi first: a local model's turn on Claude Code opened on 36k to 49k tokens of prompt through the
   translator, where Pi opens on its four tools and a short prompt and talks to the server itself
   (runtimes/pi/pi-endpoint.ts). Where the image carries no Pi new enough, or the privacy shield will not let the
   conversation leave by Pi's route, the turn stays on Claude Code with the lean settings (profile-loop.ts).

   Decided before preflight, on the routed turn the rest of the turn reads, so the session it resumes is asked of the
   loop it runs on (turn-preflight-input.ts sessionToResume). The conversation keeps `native` on record: the next turn is
   decided again, and one whose loop changed opens a fresh session seeded from the record, since the other loop holds
   no session by that id. A loop the person picked outright is theirs and is never changed here; the free trial is
   Claude Code's alone (agent-catalog.ts TRIAL_LOOPS). */

/** What the choice reads: the turn's profile, and whether Pi can run it here (present, new enough, and allowed). */
export interface ProfileLoopFacts {
    readonly profile: HarnessProfile;
    readonly pi: boolean;
}

// Whether the turn's loop is the profile's to choose: an endpoint turn on its default loop, the trial aside.
const profileChooses = (turn: { readonly agent: AgentProvider; readonly harness: AgentHarness }): boolean =>
    turn.harness === "native" && endpointIdOf(turn.agent) !== undefined && !isTrialProvider(turn.agent);

/** The harness the turn runs on once its profile is read. Pure. */
export const profileHarness = (turn: { readonly agent: AgentProvider; readonly harness: AgentHarness }, facts: ProfileLoopFacts): AgentHarness => {
    if (!profileChooses(turn)) {
        return turn.harness;
    }
    const offered = loopsOf(turn.agent);
    const loop = profileSettings(facts.profile).loops.find((entry) => offered.includes(entry) && (entry !== "pi" || facts.pi));
    return loop === undefined ? turn.harness : canonicalHarness(turn.agent, loop);
};

export type TurnLoopDeps = Pick<Services, "capabilities" | "endpointModels" | "piVersion" | "privacyShield" | "roles">;

// The turn's profile as planning will resolve it (turn-premise.ts): the model's, the endpoint card's, the role card's.
const turnProfile = async (services: TurnLoopDeps, turn: RoutedTurn): Promise<HarnessProfile> => {
    const [installed, served, roles] = await Promise.all([
        services.capabilities.list(),
        servedEndpointModel(services, turn.agent, turn.model),
        services.roles.list(),
    ]);
    const facts = harnessFactsOf(turn.agent, turn.model, installed, served?.row);
    const role = turnRole({ roles, actsAs: turn.actsAs, unattended: turn.unattended === true }).role?.harnessProfile;
    return resolveHarnessProfile({ ...facts, overrides: { ...facts.overrides, role } });
};

// Whether Pi can run the turn: the card's command or the image's binary answers at the daemon's floor, and the shield
// lets the conversation reach the endpoint by Pi's route.
const piRuns = async (services: TurnLoopDeps, turn: RoutedTurn): Promise<boolean> => {
    const [version, refusal] = await Promise.all([
        services.capabilities.list().then((installed) => services.piVersion(installed)),
        services.privacyShield.refusal({ provider: turn.agent, conversationId: turn.conversationId, route: runtimeRoute(turn.agent, "pi") }),
    ]);
    return version !== undefined && refusal === undefined;
};

/** The routed turn with the loop its profile picks; the same turn wherever the profile has no say or picks its default. */
export const withProfileLoop = async <T extends RoutedTurn>(services: TurnLoopDeps, turn: T): Promise<T> => {
    if (!profileChooses(turn)) {
        return turn;
    }
    const profile = await turnProfile(services, turn);
    // Only a profile that lists a loop other than the default first can move the turn; only Pi's is asked about.
    if (profileSettings(profile).loops[0] !== "pi") {
        return turn;
    }
    const harness = profileHarness(turn, { profile, pi: await piRuns(services, turn) });
    return harness === turn.harness ? turn : { ...turn, harness };
};
