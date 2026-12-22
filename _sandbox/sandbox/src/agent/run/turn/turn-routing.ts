import { pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import { type AgentTurn, type ModelPin, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { roleRunModel, runRoleModel, unpinnedRunProvider } from "../../models/run-role-model.js";
import { sessionFor } from "../../../conversations/registry/routing.js";
import { givenRole } from "../../../conversations/home/home-role.js";

// Which provider, model and loop a turn runs on, decided once for every turn the daemon starts, whichever door it comes
// through (turn-doors.ts: `start`, `run`, `stream`). A run journals its turn again once it is resolved, so a restart keeps
// the model it started on rather than a changed setting. The role's ladder is asked before the role's; if neither answers, the
// turn keeps no pin.

// Each knob fills only where the turn is silent about it, since these can arrive independently of the model (a surface
// may pin effort but leave the model to the setting). One table, so this list and the settings-row footer agree.
const PIN_KNOBS = ["effort", "thinking", "fast", "harness"] as const;

const pinnedKnobs = (turn: AgentTurn, pin: ModelPin): Partial<AgentTurn> =>
    Object.fromEntries(
        PIN_KNOBS.filter((knob) => turn[knob] === undefined && pin[knob] !== undefined && pin[knob] !== "").map((knob) => [knob, pin[knob]]),
    );

// The account a setup entry names (ModelPinSchema `account`), where the turn names none: the job runs on the account its
// owner put it on, which the ladder already found connected and not spent (run-role-model.ts). Not marked a person's
// pick (`accountPicked`): nobody pressed for this turn, so the sandbox's own answers to an account that cannot serve
// (spent-door.ts, a limit's move to a sibling) still apply to it.
const pinnedAccountOf = (turn: AgentTurn, pin: ModelPin): Partial<AgentTurn> => {
    const account = pinnedAccount(pin);
    return turn.account !== undefined || account === undefined ? {} : { account };
};

// The pin answers for a turn nobody picked a model for, whoever is watching it: its job and `actsAs` are the only
// things that can answer, so an ordinary chat carrying neither is left alone by that alone. Whether anyone is watching
// (`unattended`) is a separate question and not one this pin may read.
const withRoleModel = async <T extends AgentTurn>(services: Services, turn: T): Promise<T> => {
    // Naming either model or agent already answers this: the pin carries a provider with its model, so filling over a
    // chosen agent would move it to a different provider (breaking an intentional cross-provider race). This is also what
    // keeps a turn that walked its own ladder (an automation's fire, a runner's dispatched turn) on the rung it chose.
    if (turn.model !== undefined || turn.agent !== undefined) {
        return turn;
    }
    // `job` names any job, an extension's included; `runRole` the ones every daemon knows (model-roles.ts RunRoleSchema).
    const job = turn.job ?? turn.runRole;
    const pinned = (await roleRunModel(services, turn.actsAs)) ?? (job === undefined ? undefined : await runRoleModel(services, job));
    if (pinned === undefined) {
        // A job the sandbox started with no pin runs on a provider that can serve it, never on one nobody connected.
        const fallback = job === undefined ? undefined : await unpinnedRunProvider(services);
        return fallback === undefined ? turn : { ...turn, agent: fallback };
    }
    // The pin's provider must travel with its model: a model id is only meaningful to the provider that vends it, and so
    // must the account it names, which is only one of that provider's.
    return { ...turn, agent: pinned.provider, model: pinned.model, ...pinnedKnobs(turn, pinned), ...pinnedAccountOf(turn, pinned) };
};

// The role a person's assistant was given stands whatever the turn names, and before the role names a model: which one it
// wears is not the turn's to say (conversations/home/home-role.ts).
const withGivenRole = async <T extends AgentTurn>(services: Services, turn: T): Promise<T> => {
    const given = await givenRole(services, turn.conversationId);
    return given === undefined || given === turn.actsAs ? turn : { ...turn, actsAs: given };
};

// The one preamble every door applies as a turn comes in: the role its conversation was given is put on it, the role or
// run role has the chance to name the provider, model and knobs, then whatever is still unnamed takes the wire's defaults
// (withRuntimeDefaults). Idempotent, so a door downstream of another may route again.
export const routeTurn = async <T extends AgentTurn>(services: Services, sent: T) => withRuntimeDefaults(await withRoleModel(services, await withGivenRole(services, sent)));

// The turn on the session its conversation continues, judged on the routing it was just given (sessionFor): a pinned model
// can move a turn to another provider than the one its caller built it for, and the session minted elsewhere is no use there.
export const onItsSession = (
    services: Pick<Services, "agents" | "conversations">,
    routed: RoutedTurn,
): RoutedTurn => {
    const { sessionId: named, ...rest } = routed;
    return { ...rest, ...opt("sessionId", sessionFor(services, { ...routed, sessionId: named })) };
};
