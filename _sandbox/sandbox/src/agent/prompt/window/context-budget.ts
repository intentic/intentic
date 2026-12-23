import { charsOfTokens, estimateTokens, tokensOfChars } from "@intentic/base/format";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../../../composition.js";
import { servedWindowFix } from "../../../endpoints/endpoint-catalog.js";
import { endpointConfigOf } from "../../../endpoints/local-model.js";
import { routedModel } from "../../providers/harness-credentials.js";
import { harnessFloor, OUTPUT_RESERVE_TOKENS } from "./harness-floors.js";

// Whether a model's context window can hold a turn at all, checked before anything is sent; trimming the prompt cannot
// fix a window that is fundamentally too small. Deliberately approximate and biased toward letting a turn through: an
// unknown window (no `contextWindow`) is never gated.

// A one-shot helper's reply: a commit subject, a session title, a verdict and at most a short document. Far below a
// turn's reserve because nothing here writes code.
const HELPER_REPLY_TOKENS = 1_000;

const withCommas = (value: number): string =>
    Math.round(value)
        .toString()
        .replace(/\B(?=(\d{3})+(?!\d))/gu, ",");

// How many characters of prompt a one-shot helper may spend on a model that declared a window (role-model.ts).
//
// Characters at four to a token, not the turn's estimateTokens: the room is handed to a prompt builder before there is a
// text to estimate (limit-handoff.ts renderRecord, commit-message.ts sizedCommitMessagePrompt), and helperOverflow checks
// the built prompt by the same rate, so the room and its check agree.
//
// The arithmetic is not the turn's below, and deliberately: a helper carries no tools, no session and no transcript
// (a sealed request, agent/run/sealed/sealed-request.ts, is planned with `tools: {}` and no conversation), so the
// harness floor that makes turns fail simply is not there. The whole window minus room to answer is genuinely the
// helper's to spend.
//
// Infinity where the window is unknown, so a caller can size against it arithmetically without branching, and so an
// unknown window never makes a helper send less than it would have.
export const helperPromptRoom = (declared: DeclaredWindow | undefined): number =>
    declared === undefined ? Number.POSITIVE_INFINITY : Math.max(0, charsOfTokens(declared.window - HELPER_REPLY_TOKENS));

// Why a rung was not asked, in the words the owner can act on: what it would have taken, what the model accepts, and
// the two places either number is changed. Undefined means it fits.
export const helperOverflow = (prompt: string, room: number, declared: DeclaredWindow | undefined): string | undefined => {
    if (prompt.length <= room || declared === undefined) {
        return undefined;
    }
    const fix = declared.onACard
        ? `Raise "Conversation window" on this model's card in Connections`
        : `Raise the context size its server was started with (OLLAMA_CONTEXT_LENGTH for Ollama, the model's context length in LM Studio)`;
    // The owner's own Ollama or LM Studio has steps of its own, which stand in place of the general sentence.
    const raise = declared.ownFix === undefined ? `${fix}, or set` : `${declared.ownFix} Or set`;
    return (
        `this job needs about ${withCommas(tokensOfChars(prompt.length))} tokens and the model accepts ` +
        `${withCommas(declared.window)} in one request. ${raise} a model with a larger window for this job in ` +
        `Sandbox ▸ Agent ▸ Jobs.`
    );
};

// The same check for typed questions (engines/decision.ts), against the whole window: a decision model answers by picking,
// so no room is kept for a reply. No larger window is advised, since the one it is served with is what it was sized to
// (schemas/capabilities.ts LOCAL_DECISION_WINDOW).
export const decisionOverflow = (request: string, declared: DeclaredWindow | undefined): string | undefined =>
    declared === undefined || request.length <= charsOfTokens(declared.window)
        ? undefined
        : `this question is about ${withCommas(tokensOfChars(request.length))} tokens and the model reads ${withCommas(declared.window)} at once.`;

export interface ContextShortfall {
    // What the server said it will accept; what the turn was measured against.
    readonly window: number;
    readonly needed: number;
    // The user-facing sentence: the three numbers, then the three things that change the answer.
    readonly message: string;
}

// Carries whether the window came from a card in this app (fixable here) or a user's own server (fixable only there),
// since the refusal's advice depends on which.
export interface DeclaredWindow {
    readonly window: number;
    readonly onACard: boolean;
    // How this window is raised where the owner's own Ollama or LM Studio serves the model, and that it is an assumed
    // one where the server has not loaded the model yet (endpoint-catalog.ts servedWindowFix). Said in place of the
    // general sentence about servers.
    readonly ownFix?: string | undefined;
}

// What an endpoint's catalog publishes for the model a turn resolves to, for endpoint providers only: a native
// subscription publishes neither a window nor a helper-only mark, so the common case is one string comparison. The
// catalog read is cached, so this costs nothing extra. Resolved once per turn by the planner and handed to every reader
// of it — the trim that decides what to compose (context-trim.ts), the window refusal below and the helper-only one —
// since two reads could disagree across a catalog refresh mid-plan.
// Two seams: which capability serves the provider, and what its catalog publishes for the resolved model.
export interface ServedEndpointModel {
    readonly row: Model;
    // Whether this app's own card serves it (fixable here) rather than a user's server (fixable only there).
    readonly onACard: boolean;
}

export const servedEndpointModel = async (
    services: Pick<Services, "capabilities" | "endpointModels">,
    provider: AgentProvider,
    model: string | undefined,
): Promise<ServedEndpointModel | undefined> => {
    const id = endpointIdOf(provider);
    if (id === undefined) {
        return undefined;
    }
    const capability = await services.capabilities.get(id);
    const config = capability === undefined ? undefined : endpointConfigOf(capability);
    if (config === undefined) {
        // Not an endpoint this sandbox holds; the plan turns the turn away by name (turn-decision.ts, `endpoint-gone`).
        return undefined;
    }
    const catalog = await services.endpointModels.models(id, config);
    const resolved = routedModel(catalog, model);
    // One that writes no text is served beside the list, and is itself wherever it is named: a helper's rung is bounded by
    // its window, and a turn on it is refused by name.
    const row = catalog.others?.find((entry) => entry.id === model) ?? catalog.models.find((entry) => entry.id === resolved) ?? catalog.others?.[0];
    return row === undefined ? undefined : { row, onACard: capability?.kind === "localmodel" };
};

export const windowOf = (served: ServedEndpointModel | undefined): DeclaredWindow | undefined =>
    served?.row.contextWindow === undefined
        ? undefined
        : { window: served.row.contextWindow, onACard: served.onACard, ownFix: served.onACard ? undefined : servedWindowFix(served.row) };

// The window alone, for a reader that needs nothing else of the row (a helper's rung, role-model.ts).
export const declaredWindow = async (
    services: Pick<Services, "capabilities" | "endpointModels">,
    provider: AgentProvider,
    model: string | undefined,
): Promise<DeclaredWindow | undefined> => windowOf(await servedEndpointModel(services, provider, model));

// Undefined means send it: either the window is unknown, or it fits the floor plus what was composed. `prompt` is
// counted as sent, notes and all, not just the user's words. The floor is the loop's measured fixed cost on the turn's
// profile (harness-floors.ts); a runtime nothing measured gates nothing.
export const contextShortfall = (turn: {
    readonly runtime: AgentCapabilities["runtime"];
    // The turn's harness profile; absent is the full one, as a request built before one was resolved is.
    readonly profile?: HarnessProfile | undefined;
    // The window the planner already resolved (declaredWindow), so the check and the trim measure the same number.
    readonly declared: DeclaredWindow | undefined;
    readonly prompt: string;
}): ContextShortfall | undefined => {
    const floor = harnessFloor(turn.runtime, turn.profile);
    if (floor === undefined || turn.declared === undefined) {
        return undefined;
    }
    const { window, onACard, ownFix } = turn.declared;
    const promptTokens = estimateTokens(turn.prompt);
    const needed = floor + OUTPUT_RESERVE_TOKENS + promptTokens;
    if (needed <= window) {
        return undefined;
    }
    // Points at a sandbox card when this app can fix it, or a server flag when only the owner elsewhere can.
    const general = onACard
        ? `Raise "Conversation window" on this model's card in Connections (each step up costs memory, the card ` +
          `prices it), pick a model with a larger window, or keep this one for the small jobs (titles, commit ` +
          `messages) it can do as a one-shot helper.`
        : `Raise the context size the server was started with (OLLAMA_CONTEXT_LENGTH for Ollama, the model's context ` +
          `length in LM Studio), pick a model with a larger window, or keep this ` +
          `one for the small jobs (titles, commit messages) it can do as a one-shot helper.`;
    // The owner's own Ollama or LM Studio has steps of its own, which stand in place of the general sentence.
    const fix =
        ownFix === undefined
            ? general
            : `${ownFix} Or pick a model with a larger window, or keep this one for the small jobs (titles, commit ` +
              `messages) it can do as a one-shot helper.`;
    return {
        window,
        needed,
        message:
            `This model accepts ${withCommas(window)} tokens in one request and this turn needs about ` +
            `${withCommas(needed)}, so nothing was sent. Roughly ${withCommas(floor)} of that is the agent loop ` +
            `itself, its instructions and one definition per tool it can call, before your message ` +
            `(~${withCommas(promptTokens)}) and room to answer. ${fix}`,
    };
};

// A harness profile's own floor (HarnessProfileSettings.minimumWindow, lean's 32k), checked before anything is composed:
// under it no turn is sent whatever the loop, since nothing composed for such a window leaves room to work in. Undefined
// means send it: the profile has no floor, the window is undeclared, or it reaches the floor.
export const windowFloorShortfall = (declared: DeclaredWindow | undefined, floor: number | undefined): ContextShortfall | undefined => {
    if (floor === undefined || declared === undefined || declared.window >= floor) {
        return undefined;
    }
    const { window, onACard, ownFix } = declared;
    const general = onACard
        ? `Raise "Conversation window" on this model's card in Connections to ${withCommas(floor)} or more (each step up ` +
          `costs memory, the card prices it)`
        : `Raise the context size the server was started with to ${withCommas(floor)} or more (OLLAMA_CONTEXT_LENGTH for ` +
          `Ollama, the model's context length in LM Studio, --ctx-size for llama.cpp)`;
    // The owner's own Ollama or LM Studio has steps of its own, which stand in place of the general sentence.
    const raise = ownFix === undefined ? `${general}, pick` : `${ownFix} Or pick`;
    return {
        window,
        needed: floor,
        message:
            `This model accepts ${withCommas(window)} tokens in one request, and an agent turn needs at least ` +
            `${withCommas(floor)} to hold its instructions, its tools and room to work, so nothing was sent. ${raise} a ` +
            `model with a larger window, or keep this one for the small jobs (titles, commit messages) it can do as a ` +
            `one-shot helper.`,
    };
};
