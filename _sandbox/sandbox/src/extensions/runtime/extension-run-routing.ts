import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { callingExtension } from "../../auth/grants.js";
import type { Services } from "../../composition.js";
import type { AgentDoorCaller } from "../backend/caller-assertion.js";

// THE OWNER'S SETUP IS BINDING ON AN EXTENSION'S OWN RUNS (2026-12-14). An extension names the job a run is for
// (`contributes.modelRoles`) and the owner puts that job on a model setup in Sandbox ▸ Agent ▸ Jobs; until now the setup
// was only a default, since a turn naming its model or provider skips it (turn-routing.ts withRoleModel), and the body
// could name the account that pays too. So at POST /agent, a request carrying an extension's token and no person's
// assertion loses every routing choice it named before the turn is routed: the job's setup decides, or for a run naming no
// job, what an unpinned turn runs on. A person who pressed the extension's button and picked a model in the host's
// picker rides along through `api.daemon.asCaller`, and their pick is honoured as their own would be; so is a press on a
// sandbox without sign-in, which is the owner's own machine. A person's bearer, a panel, an agent or a program carries no
// extension token, and is left as it was.

// Who serves the turn and how: the provider, its model and that model's knobs, the loop, the account that pays and
// whether a person picked it, and whether the Auto judge chose the model. Everything a setup's entry answers, and what
// must not survive without the person who chose it.
const ROUTING_FIELDS = ["agent", "model", "account", "accountPicked", "harness", "effort", "thinking", "fast", "autoPicked"] as const satisfies readonly (keyof AgentTurn)[];
export type RoutingField = (typeof ROUTING_FIELDS)[number];

/** A turn without its routing choices, and which of them it named. */
export const withoutRouting = <T extends Pick<AgentTurn, RoutingField>>(turn: T) => {
    const { agent, model, account, accountPicked, harness, effort, thinking, fast, autoPicked, ...kept } = turn;
    const named: Pick<AgentTurn, RoutingField> = { agent, model, account, accountPicked, harness, effort, thinking, fast, autoPicked };
    return { turn: kept, dropped: ROUTING_FIELDS.filter((field) => named[field] !== undefined) };
};

// The daemon line a dropped choice leaves: which extension, what it named, for which conversation and job.
export type DroppedLine = {
    readonly extension: string;
    readonly dropped: readonly RoutingField[];
    readonly conversationId: string | undefined;
    readonly job: string | undefined;
};

/**
 * At POST /agent, before the turn is routed: the turn as the extension may have it. A request carrying an extension's
 * token with no person's assertion beside it (`acting` is what callerAtAgentDoor made of the assertion) answers as
 * usual, but on the setup the owner gave its job, whatever model, provider or account it named; one daemon line names the
 * extension and what was dropped, for an author wondering why their model was not used. Anything else passes untouched.
 */
export const extensionRunRouting = <T extends Pick<AgentTurn, RoutingField | "conversationId" | "job">>(
    services: Pick<Services, "extensionBackend"> & { readonly logger: { readonly info: (fields: DroppedLine, message: string) => void } },
    header: (name: string) => string | null | undefined,
    acting: Exclude<AgentDoorCaller, { readonly refused: string }>,
    turn: T,
): Omit<T, RoutingField> => {
    if (acting.kind !== "none") {
        return turn;
    }
    const extension = callingExtension(services.extensionBackend.verifyExtensionToken, header);
    if (extension === undefined) {
        return turn;
    }
    const { turn: kept, dropped } = withoutRouting(turn);
    if (dropped.length > 0) {
        services.logger.info(
            { extension: extension.id, dropped, conversationId: turn.conversationId, job: turn.job },
            "extension run: the model, provider or account it named was dropped; its job's setup decides (a person's pick rides only through asCaller)",
        );
    }
    return kept;
};
