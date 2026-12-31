import type { PeerServers } from "@intentic/agent-context/capability-use";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { toolSchemaDialectOf } from "@intentic/sandbox-contract/protocol/tool-schemas/tool-schema-dialect";
import { builtInRole, RolePowersSchema } from "@intentic/sandbox-contract/schemas/roles";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { type ArmPlan, armPlan, type TurnArmPlan, type TurnContext, type TurnRefusal } from "../../providers/adapter.js";
import type { TurnBriefing } from "../../prompt/turn-briefing.js";
import type { TurnTrimState } from "../../prompt/window/context-trim.js";
import { armSupervisor, disarmSupervisor } from "../../subagents/children.js";
import { dependencyDirForCommand } from "../../tools/notices/agent-deps.js";
import type { TurnBase } from "../../providers/agent-request.js";
import { type AccountMove, decideTurn, type TurnDecision } from "../decide/turn-decision.js";
import { type AccountMoved, accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { recordTurnStanding, type TurnStanding } from "../../../conversations/actor/turn-standing.js";
import { gatherTurnFacts } from "../decide/turn-facts.js";
import { profileSettings } from "../decide/harness-profile.js";
import { withTurnSafety } from "./turn-safety.js";
import { opt } from "../../../opt.js";
import type { ConversationTurn, TurnInput } from "../../../seams/turn-starter.js";
import { heldAtTheDoor, spentDoor } from "./holds/spent-door.js";
import { withComposedGuidance } from "../../prompt/guidance/runtime-guidance.js";
import { pagesOffered } from "../harness/harness-servers.js";

// Plans a turn: gatherTurnFacts reads what it stands on, decideTurn decides it without I/O (both in ../decide), and the
// adapter its (provider, harness) row names preflights it. A refusal is a value (`ok: false` + code) the route turns
// into the composer's connect-gate error frame. The adapters sit below this file and never import it.

// What planning measured about this turn, in the LEDGER's own field names so the route spreads it whole: a stamp the
// experiments registry declares (decide/experiments.ts) reaches usage.jsonl by existing, never by being listed again.
export type TurnExperimentStamps = Partial<
    Pick<
        UsageTurn,
        | "turnIndex"
        | "mapArm"
        | "mapChars"
        | "mapCohort"
        | "toolSearchArm"
        | "stablePromptArm"
        | "coldTrimArm"
        | "coldTrimmed"
        | "toolHotSetArm"
        | "guidanceOnDemandArm"
        | "guidanceOnDemandCohort"
        | "contextPruneArm"
        | "meterLineArm"
        | "homeFresh"
    >
>;

// What planTurn answers: the arm's own plan plus the facts only planning holds.
export type TurnPlan =
    | TurnRefusal
    | (Extract<TurnArmPlan, { readonly ok: true }> & {
          // Every per-turn experiment reading as one object: arms are conversation-level (fixed once a skill enters a
          // provider session), costs are per-turn, and an absent field means unmeasured rather than zero.
          readonly experiments: TurnExperimentStamps;
          // Which preamble notes this turn's card still wants. Carried out of planning because two of them (the repo
          // sync advisory, the hand-off state) only exist after it, in the route.
          readonly briefing: TurnBriefing;
          // What the model's window would not pay for and what it has taken so far, so the route can hold the two
          // notes it adds after planning to the same window and disclose one list. Absent when nothing was trimmed,
          // which is every model whose window holds a full turn.
          readonly contextTrim?: TurnTrimState;
          // Held at the door for a spent allowance (spent-door.ts): its loop answers the refusal it is held on, nothing
          // went out, and so nothing is filed against the provider for it.
          readonly door?: true;
          // The servers the turn mounted under a card's id (the owner's computers and their own browsers), which is how
          // its calls to them are told apart from any other server's as its capability use is stamped (turn-metrics.ts).
          // Absent on a turn held at the door, which makes no calls.
          readonly peers?: PeerServers;
      });

// The move as its row says it. A refusal carries the provider's own sentence for the row's details, and a spent allowance
// the reading it was moved on; the other two reasons are the sandbox's own words, which the row's line already says. A
// spent allowance was once worded as a refusal, "plan or organization does not allow it", over details saying only that
// the allowance was used up (2026-11-12).
const movedNotice = (move: AccountMove): AccountMoved => {
    if (move.reach === true || move.cold === true) {
        return { why: move.avoided === true ? "avoided" : move.reach === true ? "reach" : "cold", from: move.labels.from, to: move.labels.to };
    }
    return { why: move.spent === true ? "spent" : "refused", from: move.labels.from, to: move.labels.to, said: move.reason };
};

/**
 * The move off an account that cannot serve is the conversation's, not only this turn's: switchAccount's profile write,
 * so every later turn and every window reads where it runs now. Its session carries across (already chosen before
 * planning), and the session frame binds it to the new account. Said in the chat as well as the log, on the turn's own
 * run: the reader learns where the turn ran and why, rather than finding the chat on another account with nothing said.
 * A local turn's planning makes it (planTurn), and so does a runner's turn before it is sent (runner-account.ts).
 */
export const moveConversation = async (services: Pick<Services, "agents" | "conversations">, conversationId: string, move: AccountMove): Promise<void> => {
    await services.agents.switchAccount(conversationId, move.to);
    turnRunOf(services.conversations, conversationId)?.note(accountMovedRow(movedNotice(move)));
};

// Who the turn acts as, named for whoever reads its standing: its card, or the built-in it wears (a child inherits this).
// Absent only for a name no card carries, and for a turn planned with no role at all.
const standingRole = (role: TurnDecision["context"]["role"]): TurnStanding["role"] => {
    if (role?.role !== undefined) {
        return { id: role.role.id, name: role.role.label ?? role.role.id };
    }
    return role?.builtIn === undefined ? undefined : { id: role.builtIn, name: builtInRole(role.builtIn).label };
};

// The turn's standing as its decision settled it: what it mounted, what its role and the gates withheld, and how its
// runtime treats a secret reference.
const standingOf = (decision: TurnDecision, input: TurnInput): TurnStanding => {
    const { role } = decision.context;
    const runtime = capabilitiesOf(decision.provider, decision.harness);
    return {
        at: Date.now(),
        unattended: input.unattended === true,
        ...opt("safeguardFallback", input.safeguardFallback === true ? (true as const) : undefined),
        role: standingRole(role),
        granted: decision.granted.map((capability) => capability.id),
        withheldByRole: decision.withheldByRole,
        withheldByGate: decision.withheldByGate,
        withheldByReach: decision.withheldByReach,
        fence: role?.fence,
        accessFence: decision.accessFence,
        powers: role?.powers ?? RolePowersSchema.parse({}),
        ...opt("ceiling", decision.ceiling),
        runtime: runtime.runtime,
        secrets: runtime.secrets,
    };
};

// Each computer rides the one `devices` server, but its calls are spelled under its card's id; an owner's browser is
// mounted under its own (peers/peer-tools.ts).
const peerServersOf = (granted: TurnDecision["granted"]): PeerServers => ({
    devices: granted.filter((capability) => capability.kind === "device").map((capability) => capability.id),
    ownBrowsers: granted.filter((capability) => capability.kind === "webext").map((capability) => capability.id),
});

// This product's guidance, from what the arm just mounted, for every runtime but the Claude Code loop, which composes its
// own from the same request (runtime-guidance.ts). A failure here drops the plan before its loop ever runs, so nothing
// else would give back what the arm leased for it.
const guidedPlan = async (services: Services, plan: ArmPlan, { context, provider, harness, granted, input }: TurnDecision): Promise<ArmPlan> => {
    try {
        return await withComposedGuidance(services, plan, {
            capabilities: capabilitiesOf(provider, harness),
            granted,
            chatPages: pagesOffered((context.settings ?? (await services.sandboxSettings.get())).chatPages, context),
            compacted: context.compacted === true,
            conversationId: input.conversationId,
            anonymousBrowser: context.role?.powers.browser ?? true,
            shell: context.role?.powers.shell ?? true,
        });
    } catch (error) {
        plan.release?.();
        throw error;
    }
};

// Facts, then a decision with no I/O, then the arm: dispatched through the adapter table composition wires rather than an
// if/else chain, so the set of runtimes has one declaration and the picker's health probe sits beside the arm it predicts.
export const planTurn = async (services: Services, sent: ConversationTurn, context: TurnContext): Promise<TurnPlan> => {
    // Routed on the way in (idempotent), for a caller that plans without the port: its provider and loop are named once.
    const input = withRuntimeDefaults(sent);
    const { conversationId } = input;
    const decision = decideTurn(await gatherTurnFacts(services, input, context), input, context);
    for (const { fields, message } of decision.warnings) {
        services.logger.warn(fields, message);
    }
    // children.routes.ts and every hand-off door read this arming as their gate, so a turn whose role may not delegate
    // records none, and takes back the one an earlier turn on the conversation left. A turn refused before it runs says
    // nothing of what the conversation may do, so it leaves the arming as it was: a background `agents wait` the last
    // turn started keeps its door while the next turn waits on an account or on memory.
    if (decision.spawn && context.children !== undefined) {
        armSupervisor(services.conversations, conversationId, context.children);
    } else if (decision.ok) {
        disarmSupervisor(services.conversations, conversationId);
    }
    if (!decision.ok) {
        const { warnings: _logged, spawn: _armed, ...refusal } = decision;
        return refusal;
    }
    // What the turn reaches and why not, for the doors its own CLIs call (needs/): recorded once it is let through.
    recordTurnStanding(services.conversations, conversationId, standingOf(decision, input));
    const move = decision.accountMove;
    if (move !== undefined && context.takenOver !== true) {
        await moveConversation(services, conversationId, move);
    }
    // Nothing is planned for the turn's end: no check runs there and nothing sends the model back. CI checks what the
    // owner pushes, off everyone's clock.
    // Every runtime's gate reads the same policy, judge, install rule and ledgers (turn-safety.ts).
    const base: TurnBase = await withTurnSafety(
        services,
        input,
        {
            ...decision.context.base,
            hooks: {
                ...decision.context.base.hooks,
                // The request's one live seam, asked of the main checkout at the start folder when a command fails.
                dependencyIssue: (command) =>
                    services.dependencies.issueAt(dependencyDirForCommand(decision.dependencyDir, services.workspace.root, command)),
            },
        },
        decision.context.settings ?? (await services.sandboxSettings.get()),
    );
    // Before the arm mounts anything for a loop that would only be refused: no request, no tools to release.
    const door = context.takenOver === true ? undefined : await spentDoor(services, { ...decision.input, agent: decision.provider });
    if (door !== undefined) {
        // SAFETY of the credential: the held loop sends nothing, so the container's (which spends nothing) is what it carries.
        return {
            ...armPlan(heldAtTheDoor(door), { ...base, credential: { kind: "container" } }),
            briefing: decision.briefing,
            experiments: decision.experiments,
            door: true,
        };
    }
    // What the turn's tool listings are written in, from its harness profile (toolSchemaDialectOf, the one place that
    // decides): declared before the arm leases, so the MCP door answers every tools/list in it, and stamped on the
    // request for the Claude Code loop's in-process servers, which never pass the door.
    const profiled = decision.context.harnessProfile;
    const schemaDialect = toolSchemaDialectOf(decision.provider, profiled === undefined ? undefined : profileSettings(profiled).schemaDialect);
    services.turnMounts.listIn(conversationId, schemaDialect);
    const plan = await services.adapters
        .for(decision.provider, decision.harness)
        .preflight(services, decision.input, { ...decision.context, base: { ...base, tools: { ...base.tools, schemaDialect } } }, decision.granted);
    if (!plan.ok) {
        return plan;
    }
    const guided = await guidedPlan(services, plan, decision);
    // Carried past the arm, so the two notes the route adds after planning face the same card and the same window.
    return {
        ...guided,
        briefing: decision.briefing,
        ...opt("contextTrim", decision.contextTrim),
        experiments: decision.experiments,
        peers: peerServersOf(decision.granted),
    };
};
