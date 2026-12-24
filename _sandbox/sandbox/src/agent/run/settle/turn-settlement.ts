import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SettledTurn } from "../frames/settled-usage.js";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { mintedVariants } from "@intentic/sandbox-contract/models/provider-specs";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { TurnProof } from "@intentic/sandbox-contract/schemas/agents";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type TurnTime, turnTimeOf, turnTimeSentence } from "@intentic/sandbox-contract/time/turn-time";
import type { Services } from "../../../composition.js";
import type { TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import type { RefreshOptions } from "../../../usage/headroom.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import { ERROR_MESSAGE_CHARS } from "../frames/classify-failure.js";
import type { Attribution } from "../frames/frame-decorators.js";
import type { TurnActivity } from "../frames/frame-effects.js";
import type { TurnFailure, TurnFrames } from "../frames/frame-reducers.js";
import type { ReachFrames } from "../../verification/agent-reach.js";
import { opt } from "../../../opt.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import type { NoteTouch } from "../../../notes/note-touches.js";
import type { TurnPlan } from "../turn/turn-plan.js";
import type { UsageFrame } from "../turn/turn-usage.js";
import { type CommandRunLine, commandRunLines } from "../../../logs/command-runs-log.js";
import type { HeldTurn } from "../turn/holds/held-turn.js";
import { extensionSpentFor, jobOf, type SpentForDeps } from "./spent-for.js";
import { type TurnWaits, turnWaitsSince } from "../../../seams/turn-time/turn-waits.js";
import { liveRunOf } from "../../../conversations/actor/conversation-holdings.js";

// What a finished turn leaves behind, decided as data from its readings: the records a held turn is re-run from, the
// row that closes it in the activity log, its ledger row, the re-read it owes, and what its card records of the proof it
// showed. Nothing here sends the turn back: checks run after the work lands. settle-turn.ts carries it out.

// How much of the check that spoke the ledger keeps; a command is a line, not a script.
const VERIFICATION_CHECK_CHARS = 200;

// A turn shorter than this says nothing of where its time went in its transcript (its ledger row still does): a minute
// of anything is not what anyone is waiting to understand.
const TIME_NOTICE_MS = 60_000;

// How fresh a reading must be before a settled turn re-reads it; a fleet costs one sweep.
export const SETTLE_MAX_AGE_MS = 10_000;

export type TurnOutcome = "ok" | "error" | "cancelled";

// A held turn, proof the run got somewhere (which resets the stop ladder), or nothing without a conversation.
export type TurnHold =
    { readonly kind: "held"; readonly held: HeldTurn } | { readonly kind: "got-somewhere"; readonly conversationId: string } | undefined;

// What a conversation's card records of the turn that just ended: the proof it showed of its own work, read off its
// tool calls. Absent for a turn that touched no code and looked at nothing, which leaves the card's last record standing,
// since the work on the branch has not changed; and for a spawned child, whose parent's report carries its proof.
interface ProofNote {
    readonly conversationId: string;
    readonly proof: TurnProof;
}

// A ledger row as the store is handed it; the store stamps the instant and the day.
type UsageRow = Parameters<Services["usage"]["record"]>[0];

export interface SettlementPlan {
    readonly hold: TurnHold;
    readonly completion: TurnActivity;
    // A routed turn's files are re-read, since it never learns which auth file served it.
    readonly headroomRefresh: RefreshOptions | undefined;
    // The durable ledger row every turn lands on, unbilled failures included.
    readonly usage: UsageRow;
    readonly proof: ProofNote | undefined;
    // What its tool calls say of where its work went besides its branch, for the close to finish reading (turn-reach.ts);
    // undefined without a conversation, which has no card to say it on.
    readonly reach: ReachFrames | undefined;
    // The label of the main tree's turn-end snapshot; undefined for an isolated turn, which never touches it.
    readonly snapshot: string | undefined;
    // What the account's allowance is re-read from once the turn has settled, never awaited (frames/settled-usage.ts).
    readonly settledUsage?: SettledTurn;
    // Its failed commands and clean runs, for the command record (logs/command-runs-log.ts); empty when it ran none.
    readonly commands: readonly CommandRunLine[];
    // Where its wall time went, said at the foot of a long turn's transcript; undefined for a short one or none in a
    // conversation.
    readonly timeNotice: { readonly conversationId: string; readonly row: TranscriptRow } | undefined;
    // The skills it loaded, each once, for the Skills list's weekly count (store/skills/skill-uses.ts).
    readonly skills: readonly string[];
    // The markdown files it opened or wrote, for the notes list's count of who opened what (notes/note-uses.ts).
    readonly notes: { readonly conversationId: string; readonly touches: readonly NoteTouch[] };
}

// What settling reads of the request: the model it resolved, and what the allowance re-read is made with, where known.
type SettledRequest = { readonly spec: Pick<AgentRequest["spec"], "model"> } & Partial<Pick<AgentRequest, "credential" | "policy">>;

// How the turn ended, as far as settling it goes.
export interface TurnEnd {
    readonly input: RoutedTurn;
    // The turn's id in the activity log and the failure lines, and the run whose id its transcript rows carry: the
    // ledger row names both, so a turn can be followed from either side. Absent where a caller had none.
    readonly turnId?: string | undefined;
    readonly run?: string | undefined;
    readonly provider: AgentProvider;
    // The stored account that served it, where one did.
    readonly account?: string | undefined;
    readonly attribution: Attribution;
    // The request the runtime was handed: its resolved model, and the credential and policy a settled re-read needs. A
    // runner's turn (runner-settlement.ts) names only its model, since its request was built on the runner.
    readonly request: SettledRequest;
    readonly aborted: boolean;
    readonly isolated: boolean;
    // A spawned child's proof is its parent's report to carry, not a card of its own.
    readonly spawnedChild: boolean;
    // The namespace the turn ran in, if it entered one.
    readonly isolation: TurnPlacement | undefined;
    readonly experiments: Extract<TurnPlan, { readonly ok: true }>["experiments"];
    // The servers it mounted under a card's id, which place its calls to the owner's computers and browsers; absent
    // where planning named none (a runner's turn, a turn held at the door).
    readonly peers?: Extract<TurnPlan, { readonly ok: true }>["peers"];
    readonly frames: Pick<TurnFrames, "readings" | "verification" | "viewing" | "reach" | "metrics" | "clock" | "commands" | "skills" | "notes">;
    // When the runtime was started (epoch ms): the turn's own clock, for the duration a provider did not report.
    readonly startedAt: number;
    // When the run began, before the sandbox prepared the turn (its worktree, its plan); absent, the runtime's start.
    readonly preparedAt?: number | undefined;
    // What held it that its frames cannot say: the memory gate, the sandbox's hooks (seams/turn-time/turn-waits.ts); read as it settles.
    readonly waits?: TurnWaits | undefined;
    // The extension its spend is for (publisher.name), where one opened its conversation or declares its job
    // (spent-for.ts); read before the plan is made, since it takes a file read the plan itself does not make.
    readonly extension?: string | undefined;
}

// What settling reads of the plan: the stamps planning took, and the servers it mounted under a card's id.
export const plannedOf = (plan: Extract<TurnPlan, { readonly ok: true }>): Pick<TurnEnd, "experiments" | "peers"> => ({
    experiments: plan.experiments,
    ...opt("peers", plan.peers),
});

// Nothing held on a conversation is the run getting somewhere, the one thing that puts the stop ladder back at its start.
const holdOf = (end: TurnEnd): TurnHold => {
    const { held } = end.frames.readings();
    if (held !== undefined) {
        return { kind: "held", held };
    }
    return { kind: "got-somewhere", conversationId: end.input.conversationId };
};

// The check that spoke, cut to a line.
const checkOf = ({ check }: { readonly check: string | undefined }): { readonly check?: string } => opt("check", check?.slice(0, VERIFICATION_CHECK_CHARS));

// How the turn ended beyond its outcome, gated on the provider speaking rather than on being billed.
const endingOf = (
    end: TurnEnd,
): Pick<
    UsageRow,
    "verification" | "check" | "filesEdited" | "toolCalls" | "compactions" | "checklistTotal" | "checklistOpen" | "contextTokens" | "contextWindow"
> => {
    const { silence, checklist, compactions, context } = end.frames.readings();
    if (!silence.answered) {
        return {};
    }
    const proven = end.frames.verification.standing();
    return {
        verification: proven.state,
        ...checkOf(proven),
        filesEdited: end.frames.verification.edited().length,
        // Recorded on every turn, not just the quiet ones: zero is only legible beside the turns that acted.
        toolCalls: end.frames.metrics.calls(),
        compactions,
        ...(checklist !== undefined
            ? {
                  checklistTotal: checklist.length,
                  // Pending and in-progress both count as work started but not finished.
                  checklistOpen: checklist.filter((item) => item.status !== "completed").length,
              }
            : {}),
        ...(context !== undefined ? { contextTokens: context.tokens, contextWindow: context.contextWindow } : {}),
    };
};

// The ledger's own name for each model: what ran, and what was asked for when a pick was made. Empty is no pick: the
// wire allows `model: ""`, the catalog default.
const modelsOf = (end: TurnEnd): Pick<UsageRow, "model" | "modelRequested"> => ({
    ...opt("model", end.request.spec.model),
    ...(end.input.model !== undefined && end.input.model !== "" ? { modelRequested: end.input.model } : {}),
});

const failureOf = (failure: TurnFailure | undefined): Pick<UsageRow, "errorCode" | "errorMessage"> =>
    failure === undefined ? {} : { ...opt("errorCode", failure.code), errorMessage: failure.message.slice(0, ERROR_MESSAGE_CHARS) };

// What the turn cost, zero where the provider billed nothing; a billed turn with no count of its own is one turn.
// `costKnown` is false when the runtime reported tokens but no price (Codex, Cursor), so the ledger's zero is a
// placeholder rather than a real cost, and a spend ceiling cannot trust it.
export const costOf = (
    usage: UsageFrame | undefined,
): Pick<
    UsageRow,
    | "turns"
    | "inputTokens"
    | "outputTokens"
    | "cacheReadTokens"
    | "cacheCreationTokens"
    | "costUsd"
    | "costKnown"
    | "durationMs"
    | "openingCacheReadTokens"
    | "openingCacheCreationTokens"
    | "promptFingerprint"
    | "outputRepairs"
    | "contextPrune"
> => {
    const bill = usage ?? { kind: "usage" };
    // A turn with usage frames that carried tokens but no costUsd is unpriced, distinct from a turn with no usage
    // (unbilled) and a turn that was explicitly free (costUsd: 0).
    const priced = usage === undefined || bill.costUsd !== undefined;
    return {
        turns: bill.numTurns ?? (usage === undefined ? 0 : 1),
        inputTokens: counted(bill.inputTokens),
        outputTokens: counted(bill.outputTokens),
        cacheReadTokens: counted(bill.cacheReadTokens),
        cacheCreationTokens: counted(bill.cacheCreationTokens),
        costUsd: counted(bill.costUsd),
        ...(!priced ? { costKnown: false } : {}),
        durationMs: counted(bill.durationMs),
        ...opt("openingCacheReadTokens", bill.openingCacheReadTokens),
        ...opt("openingCacheCreationTokens", bill.openingCacheCreationTokens),
        ...opt("promptFingerprint", bill.promptFingerprint),
        // What the Pi extension repaired in a weak model's output, summed over the turn's frames.
        ...opt("outputRepairs", bill.outputRepairs),
        // What the agent cleared from its own context, summed over the turn's frames (context-prune.ts).
        ...opt("contextPrune", bill.contextPrune),
    };
};

const counted = (value: number | undefined): number => value ?? 0;

// Where the turn's wall time went, from its calls' own moments and what the daemon saw hold it besides.
const timeOf = (end: TurnEnd, now: number): TurnTime => {
    const { calls, providerWaitMs } = end.frames.clock.reading();
    const from = end.preparedAt !== undefined && end.preparedAt <= end.startedAt ? end.preparedAt : end.startedAt;
    return turnTimeOf({
        from,
        runtimeAt: end.startedAt,
        until: Math.max(now, end.startedAt),
        calls,
        providerWaitMs,
        memoryWaitMs: end.waits?.memory,
        callHooksMs: end.waits?.callHooks,
        turnHooksMs: end.waits?.turnHooks,
    });
};

// The row a long turn's transcript ends on: its time split, in English for agents and older apps, by code for the rest.
const timeNoticeOf = (end: TurnEnd, time: TurnTime): SettlementPlan["timeNotice"] => {
    const { conversationId } = end.input;
    if (time.wallMs < TIME_NOTICE_MS || !end.frames.readings().silence.answered) {
        return undefined;
    }
    return {
        conversationId,
        row: { role: "notice", text: turnTimeSentence(time), noticeCode: noticeCode({ code: "timeSpent", params: { ...time.parts, wallMs: time.wallMs } }) },
    };
};

const usageOf = (end: TurnEnd, outcome: TurnOutcome, now: number, time: TurnTime): UsageRow => {
    const { input } = end;
    const { usage, failure } = end.frames.readings();
    return {
        provider: end.provider,
        ...end.attribution,
        ...modelsOf(end),
        harness: input.harness,
        // The loop that served it, which a reader can no longer work out from old rows' requested harness.
        runtime: capabilitiesOf(end.provider, input.harness).runtime,
        outcome,
        ...failureOf(failure),
        ...opt("conversationId", input.conversationId),
        // What it ran for: its job as routing reads it (turn-routing.ts), and the extension that spent it.
        ...opt("job", jobOf(input)),
        ...opt("extension", end.extension),
        ...opt("turnId", end.turnId),
        ...opt("run", end.run),
        ...opt("sessionId", end.frames.readings().sessionId),
        ...costOf(usage),
        // The provider's own figure where it gave one; a failed or stopped turn seldom sends the frame that carries it,
        // and a zero would read as a turn that took no time, so the daemon's own clock stands in.
        durationMs: usage?.durationMs ?? Math.max(0, now - end.startedAt),
        // How it ended, past its cost: what changed, what proved it, what's left open.
        ...endingOf(end),
        ...(usage === undefined ? {} : end.frames.metrics.reading(end.frames.verification.edited(), end.peers)),
        // Every reading planning took, spread whole and already under the ledger's own field names: a stamp reaches the
        // row by existing, never by being named a second time here.
        ...end.experiments,
        // Marked on the turn the Auto judge picked for alone; undefined drops on the way out, so an ordinary turn
        // carries no field rather than a false one.
        autoPicked: input.autoPicked,
        time,
    };
};

// The proof the turn showed, for its card: whether a check it ran passed after its last edit to code, and how many
// rendered files it changed without looking at them since. A turn that touched no code and left no surface unlooked
// says nothing new about the branch, so it records nothing and the last record stands.
const proofOf = (end: TurnEnd, now: number): ProofNote | undefined => {
    const { conversationId } = end.input;
    if (end.spawnedChild || !end.frames.readings().silence.answered) {
        return undefined;
    }
    const proven = end.frames.verification.standing();
    const unviewed = end.frames.viewing.verdict()?.paths.length ?? 0;
    if (proven.state === "no-code" && unviewed === 0) {
        return undefined;
    }
    return {
        conversationId,
        proof: {
            at: now,
            verification: proven.state,
            ...checkOf(proven),
            ...(unviewed > 0 ? { unviewed } : {}),
        },
    };
};

const outcomeOf = (end: TurnEnd): TurnOutcome => {
    if (end.aborted) {
        return "cancelled";
    }
    return end.frames.readings().failure === undefined ? "ok" : "error";
};

// What the account's allowance is re-read from once the turn has settled; nothing for a request that does not say how
// it authenticated.
const settledOf = (end: TurnEnd): SettledTurn | undefined => {
    const { credential, policy } = end.request;
    return credential === undefined || policy === undefined
        ? undefined
        : { provider: end.provider, account: end.account, request: { credential, policy }, aborted: end.aborted };
};

// The accounts whose allowance the sweep re-reads: every one of a routed provider's, since the turn's requests were
// placed across them, and a minted provider's one the turn ran on. Any other native turn's is read off the turn itself
// (settledOf) or off the frames it said.
const refreshOf = ({ provider, account }: TurnEnd): RefreshOptions | undefined => {
    if (KeyedProviderSchema.safeParse(provider).success) {
        return { scope: { providers: [provider] }, maxAgeMs: SETTLE_MAX_AGE_MS };
    }
    return mintedVariants(provider) !== undefined && account !== undefined ? { scope: { providers: [provider], account }, maxAgeMs: SETTLE_MAX_AGE_MS } : undefined;
};

export const settleTurn = (end: TurnEnd, now: number = Date.now()): SettlementPlan => {
    const outcome = outcomeOf(end);
    const { kind: _kind, ...billed } = end.frames.readings().usage ?? { kind: "usage" };
    const time = timeOf(end, now);
    return {
        hold: holdOf(end),
        completion: { type: "turn.completed", ...(end.frames.readings().usage === undefined ? {} : { extra: billed }) },
        headroomRefresh: refreshOf(end),
        usage: usageOf(end, outcome, now, time),
        proof: proofOf(end, now),
        // Every turn's, a spawned child's too: unlike its proof, where its work went is its own card's to say.
        reach: end.frames.reach.reading(),
        snapshot: end.isolated ? undefined : end.input.prompt,
        ...opt("settledUsage", settledOf(end)),
        commands: commandRunLines(
            {
                at: now,
                conversationId: end.input.conversationId,
                turnId: end.turnId,
                runtime: capabilitiesOf(end.provider, end.input.harness).runtime,
                model: end.request.spec.model,
            },
            end.frames.commands.reading(),
        ),
        skills: end.frames.skills.reading(),
        notes: { conversationId: end.input.conversationId, touches: end.frames.notes.reading() },
        timeNotice: timeNoticeOf(end, time),
    };
};

// The same plan once the turn's last shell edits are read (each scan bounded), so its proof counts every edit it made, and
// once the extension it was spent for is read.
export const settleProvenTurn = async (services: SpentForDeps & Pick<Services, "conversations">, end: TurnEnd, now?: number): Promise<SettlementPlan> => {
    const [, extension] = await Promise.all([end.frames.verification.settled(), extensionSpentFor(services, end.input)]);
    const { conversationId } = end.input;
    // The live run the turn is part of began before the sandbox prepared it: its worktree, its plan.
    const preparedAt = end.preparedAt ?? liveRunOf(services.conversations, conversationId)?.startedAt;
    const waits = turnWaitsSince(conversationId, preparedAt ?? end.startedAt);
    return settleTurn({ ...end, extension, preparedAt, waits }, now);
};
