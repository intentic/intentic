import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentHarness, AgentProvider, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf, sendableThinking } from "@intentic/sandbox-contract/models/agent-catalog";
import { decideEffort } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { ArmPlan, TurnArmPlan, TurnContext } from "../../providers/adapter.js";
import { readableProviderText } from "../../../engines/provider-error-text.js";
import { classifyFailure, type ErrorFrame, type FailureQueries } from "../frames/classify-failure.js";
import { throttleAsOutage } from "../frames/limits/limit-cause.js";
import { codedFailure } from "../frames/error-frames.js";
import { recordQueries } from "../frames/failure-queries.js";
import { servedEndpointModel } from "../../prompt/window/context-budget.js";
import { fileFailureWrites, providerAnswered } from "../frames/frame-effects.js";
import { type SealedDeadline, sealedDeadline } from "./sealed-deadline.js";
import { endedAfterStop } from "../frames/stop-grace.js";
import { SpentAllowanceError } from "./spent-allowance-error.js";
import { admittedPlacement, assertAgentExecutionContext, type AgentExecutionContext } from "../../../workload/agent-execution.js";

// A helper job (a title, a commit subject, a verdict, a route) as a request on the turn's own seam: planned by the
// runtime's arm (adapter.preflight), run by its loop (plan.run), its failures classified and filed by the turn's own
// classifier, into the same records the next turn's account choice reads. What sets it apart is the profile it carries,
// `policy.sealed` (agent-request.ts): the prompt is everything the model reads, so the privacy shield reads the request
// whole instead of refusing its runtime (privacy-shield.ts `seal`), and no conversation, transcript or board row is
// made for it. One prompt in, one string out, under a deadline of its own.

// What a helper is told besides its prompt, under every runtime. Nothing about who the model is: an identity line is
// exactly what Google's channel refuses (runtimes/gemini/gemini-provider.ts).
const SEALED_SYSTEM_PROMPT = "Answer with exactly what the prompt asks for and nothing else. No preamble, no explanation, no code fences.";

// The whole call's ceiling, longer for a model asked to think; the sentence always names the fast-path figure.
// A job whose answer is long names a ceiling of its own (`SealedAsk.budgetMs`).
const DEADLINE_MS = 20_000;
const THINKING_DEADLINE_MS = 90_000;
// A picture's: Codex's image generation took 26.8 s for a square one (2026-12-14) and a large or edited one takes up to
// two minutes, so five leaves room for the provider's own queue and for references to upload, while a request that hangs
// still ends. Nobody waits on it the way a commit box waits on a subject: the `images` tool runs it as a background job.
const PICTURE_DEADLINE_MS = 5 * 60_000;

// How long a provider's own retry may be waited out: long enough to survive a blip, short enough not to hold a caller.
const MAX_RETRY_WAIT_MS = 15_000;

// How long a stopped attempt's loop gets to wind down before the request walks away from it, and how far past its
// deadline a runtime's own clock may run. 2026-11-17, the shinobi-society audit: a Devin helper (ACP) told to stop kept
// its loop waiting on a prompt that never settled, and with no cap of its own it rode the runtime's 30-minute turn
// default while the caller waited for its 20 seconds.
const SEALED_STOP_GRACE_MS = 2_000;

export interface SealedAsk {
    // The daemon-issued execution context the request runs under (workload/agent-execution.ts): where its runtime is
    // launched, and the authority to launch it at all. A helper with no live context, or one whose admission chose a
    // domain it has no placement in, is refused rather than run as root.
    readonly execution: AgentExecutionContext;
    // Whose credential and catalog it runs on, and the loop the pin names; the adapter table picks the runtime.
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    readonly model: string;
    // The account the pin names (a setup entry's `account`), which the arm places the request on as it would a turn
    // naming one; absent leaves it to the arm's own pick.
    readonly account?: string | undefined;
    // How the pin says to run it; absent means no thinking, no effort, no speed request.
    readonly effort?: string | undefined;
    readonly thinking?: boolean | undefined;
    readonly fast?: boolean | undefined;
    readonly prompt: string;
    // The conversation the job is for, where it has one (a land's commit subject, a chat's title): a grant the owner
    // made there counts for it, on the wire and in the shield's own reading alike.
    readonly conversationId?: string | undefined;
    // How long the whole answer may take where it is longer than a line; absent is the one-line deadline.
    readonly budgetMs?: number | undefined;
    // The caller's cancel: a second click, a closed panel.
    readonly signal: AbortSignal;
}

// A picture asked of a model that draws (the `images` tool's): the same request, its loop's picture tool left on
// (agent-request.ts `policy.drawing`), with the images it is to edit or follow handed over as the turn's attachments are.
export interface SealedPictureAsk extends SealedAsk {
    // Absolute paths of images, already checked to be inside the workspace; the arm turns them into image inputs.
    readonly references?: readonly string[];
}

// What a picture ask answers: the model's own words, if any, and every picture it made, as workspace paths under the
// execution's root (Codex files each one there, runtimes/codex/codex-image-artifacts.ts).
export interface SealedPicture {
    readonly text: string;
    readonly pictures: readonly string[];
}

// What one request wants back: a one-line answer, or a picture made with its references.
interface SealedWant {
    readonly drawing: boolean;
    readonly references: readonly string[];
}

const TEXT_WANT: SealedWant = { drawing: false, references: [] };

// A sealed request belongs to no conversation, so classification never asks it a conversation's questions: nothing is
// held for a resume, there is no ladder to climb. `askedAt` is when its one request went out.
const sealedQueries = (services: Services, askedAt: number): FailureQueries => ({
    ...recordQueries(services, askedAt),
    breakPolicy: () => Promise.reject(new Error("a sealed request has no conversation to hold")),
    stopLadder: () => {
        throw new Error("a sealed request has no conversation to resume");
    },
});

// The request every arm builds on, with nothing but the words, where they run, and the knobs the pin named. Where they
// run is the issued context's view and the isolation it was admitted with, which armPlan holds the request to
// (agent/providers/adapter.ts): a helper borrowing a worktree or anchored turn's context (a hand-off summary, the
// command judge) is launched inside that turn's namespace, and without the isolation it would be refused outright.
// `capMs` is the runtime's own hard cap (TurnSpec.turnCapMs), a backstop just past the request's deadline: the deadline
// is what ends the call, and the cap is what ends a loop that did not hear it.
const sealedContext = (services: Services, ask: SealedAsk, prompt: string, signal: AbortSignal, capMs: number, want: SealedWant): TurnContext => {
    const root = ask.execution.cwd;
    return {
        base: {
            execution: ask.execution,
            spec: {
                prompt,
                cwd: root,
                ...opt("isolation", admittedPlacement(ask.execution)),
                model: ask.model,
                ...opt("effort", ask.effort),
                ...opt("fast", ask.fast),
                systemPromptMode: "custom",
                systemPrompt: SEALED_SYSTEM_PROMPT,
                turnCapMs: capMs,
            },
            policy: want.drawing ? { sealed: true, drawing: true } : { sealed: true },
            tools: {},
            // No card is ever raised by a request that can call nothing; the seam is required, not used.
            hooks: { cards: services.cards },
            signal,
        },
        attachmentPaths: [...want.references],
        localCwd: root,
        effectiveCwd: root,
        cliEnv: {},
        steering: undefined,
    };
};

// One run of a planned request, as far as it got.
interface SealedRun {
    readonly ask: SealedAsk;
    readonly plan: ArmPlan;
    readonly sessionId: string | undefined;
    readonly answered: boolean;
    readonly askedAt: number;
}

// How one planned run ended: the answer, or the provider's refusal, filed by then, and whether it was a spent allowance
// (a fact about the account that served it, which another account may not share).
type RunOutcome = { readonly answer: SealedPicture } | { readonly refusal: Error; readonly spent: boolean };

// What a run's frames said, as they come: the prose, every picture filed, and why a picture tool call failed.
interface RunReading {
    text: string;
    // The runtime closed the prose it was writing, before any stop.
    closed: boolean;
    readonly pictures: string[];
    readonly failedPictures: string[];
}

// A tool call's update read for pictures: each image it carries filed, and a failed call's words kept for the refusal.
const readPictures = (event: Extract<AgentEvent, { kind: "tool_call_update" }>, reading: RunReading): void => {
    for (const content of event.content ?? []) {
        if (content.type === "image") {
            reading.pictures.push(content.path);
        } else if (content.type === "text" && event.status === "failed") {
            reading.failedPictures.push(content.text);
        }
    }
};

// The answer a finished run gives: its prose for a one-line ask, which must not be empty; for a picture, the pictures it
// made, and with none its own words or the tool's failure as the refusal. Empty covers every quiet ending alike; only the
// clock is worth naming. Prose a stop cut off is no answer either, however much of it there is: a summary that ended
// mid-sentence at the deadline opened the next session as if it were whole (6 of 14 read, 2026-12-30). Prose the runtime
// had closed is whole, though its loop was still winding down when the clock ran out.
const finished = (reading: RunReading, want: SealedWant, deadline: SealedDeadline, stopped: boolean): RunOutcome => {
    const text = reading.text.trim();
    if (!want.drawing) {
        if (text === "" || (stopped && !reading.closed)) {
            throw deadline.unanswered();
        }
        return { answer: { text, pictures: [] } };
    }
    if (reading.pictures.length > 0) {
        return { answer: { text, pictures: [...reading.pictures] } };
    }
    const said = [...reading.failedPictures, text].filter((line) => line.trim() !== "").join(" ");
    if (said === "") {
        throw deadline.unanswered();
    }
    throw new Error(`no picture was made: ${said}`);
};

// A failure frame as the turn reads it, classified and filed (a spent allowance against its account and model, a refused
// credential against its provider) before the next plan reads those records back, and said in the provider's own words.
const failure = async (services: Services, raw: ErrorFrame, ran: SealedRun): Promise<RunOutcome> => {
    const { ask, plan } = ran;
    // No conversation here even when the job is for one: what a conversation's failure holds is that conversation's.
    const turn = { prompt: plan.request.spec.prompt, agent: ask.provider, harness: ask.harness, model: ask.model };
    const queries = sealedQueries(services, ran.askedAt);
    // A throttle spends no allowance, so it is not the spent refusal another account is planned after (limit-cause.ts).
    const event = throttleAsOutage(raw, { provider: ask.provider, model: plan.request.spec.model, turn }, queries.gatewayRefused);
    try {
        const classified = await classifyFailure(
            event,
            {
                turn,
                turnId: randomUUID(),
                provider: ask.provider,
                model: plan.request.spec.model,
                account: plan.account,
                attribution: opt("account", plan.account),
                sessionId: ran.sessionId,
                answered: ran.answered,
                remint: undefined,
                limitReset: undefined,
                outage: undefined,
                standing: { state: "no-code", paths: [], check: undefined },
                checklist: undefined,
                contextTokens: undefined,
                now: Date.now(),
            },
            queries,
        );
        await fileFailureWrites(services, classified.writes);
    } catch (error) {
        services.logger.warn({ err: error, provider: ask.provider }, "sealed request: the failure could not be filed");
    }
    const spent = event.code === "rate_limit";
    const said = readableProviderText(event.message);
    return { refusal: spent ? new SpentAllowanceError(said) : new Error(said), spent };
};

// Runs the planned request to its last frame and answers with its prose. A retry the provider defers past what a helper
// can wait is the end of it; so is an error frame, once filed.
// Leaving early stops the attempt BEFORE the loop is closed: closing a runtime's frames waits for its loop to wind down,
// and a loop waiting out a provider's deferred retry winds down only once it is aborted, so closing first would hold the
// caller until the deadline and then misname the refusal as the clock.
// A stopped attempt (the deadline, the caller's cancel) whose loop does not wind down is walked away from after a short
// grace, as a stopped turn's is (stop-grace.ts), so the call ends on its clock whatever the runtime does.
const runOnce = async (
    services: Services,
    ask: SealedAsk,
    plan: ArmPlan,
    deadline: SealedDeadline,
    attempt: { readonly signal: AbortSignal; readonly stop: () => void; readonly want: SealedWant },
): Promise<RunOutcome> => {
    const { stop } = attempt;
    const reading: RunReading = { text: "", closed: false, pictures: [], failedPictures: [] };
    let sessionId: string | undefined;
    let answered = false;
    // The one request goes out no earlier than this: what its answer may settle (providerAnswered).
    const askedAt = Date.now();
    const frames: AsyncIterable<AgentEvent> = endedAfterStop(
        plan.run(plan.request.spec),
        attempt.signal,
        () => services.logger.warn({ provider: ask.provider, harness: ask.harness }, "sealed request: the runtime did not wind down after its stop, so it was walked away from"),
        SEALED_STOP_GRACE_MS,
    );
    for await (const event of frames) {
        if (event.kind === "session") {
            sessionId = event.sessionId;
        } else if (event.kind === "delta" && event.parentToolUseId === undefined) {
            reading.text += event.text;
            reading.closed = false;
        } else if (event.kind === "text_end" && event.parentToolUseId === undefined) {
            // A runtime told to stop closes what it was writing too, which says nothing of its being whole.
            reading.closed = !attempt.signal.aborted;
        } else if (event.kind === "tool_call_update") {
            readPictures(event, reading);
        } else if (event.kind === "provider_retry" && (event.nextAttemptAt ?? 0) - Date.now() > MAX_RETRY_WAIT_MS) {
            stop();
            throw new Error(`the model did not answer (retry deferred ${Math.round(((event.nextAttemptAt ?? 0) - Date.now()) / 1000)}s)`);
        } else if (event.kind === "error" && endsTurn(event.code)) {
            // Coded by its words as a turn's frame is at stream-agent's door (codedFailure): an ACP agent's spent allowance
            // (Devin's "weekly usage quota has been exhausted") arrives uncoded, and uncoded it was neither filed against
            // the account nor retried on a sibling, so the next turn went to the same spent account (2026-10-29).
            const refused = await failure(services, codedFailure(event), { ask, plan, sessionId, answered, askedAt });
            stop();
            return refused;
        }
        // The first words on the wire, or the first picture filed, settle what this provider and account last refused,
        // as a turn's do.
        if (!answered && (reading.text !== "" || reading.pictures.length > 0)) {
            answered = true;
            providerAnswered(services, ask.provider, plan.account, plan.request.spec.model, askedAt);
        }
    }
    return finished(reading, attempt.want, deadline, attempt.signal.aborted);
};

// Plans and runs the request, and plans it once more after a spent allowance: the refusal filed against one account is
// what sends the arm's account choice to a sibling with room, the move a turn's limit makes through its conversation's
// booking (models/limit-way.ts), which a sealed request has none of. Past that, or back on an account already refused,
// there is nothing left to try here, and a helper's chain has other models.
// Each attempt runs on a signal of its own under the request's, so one can be stopped without ending the request.
const answerOf = async (
    services: Services,
    ask: SealedAsk,
    plan: (signal: AbortSignal) => Promise<TurnArmPlan>,
    request: AbortSignal,
    deadline: SealedDeadline,
    want: SealedWant,
): Promise<SealedPicture> => {
    const refused = new Set<string>();
    let last: Error | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const own = new AbortController();
        // the second plan reads what the first run's refusal filed
        const signal = AbortSignal.any([request, own.signal]);
        const planned = await plan(signal);
        if (!planned.ok) {
            throw last ?? new Error(planned.message);
        }
        if (planned.account !== undefined && refused.has(planned.account)) {
            break;
        }
        // one run at a time, on the account the plan just chose
        const outcome = await runOnce(services, ask, planned, deadline, { signal, stop: () => own.abort(), want });
        if ("answer" in outcome) {
            return outcome.answer;
        }
        if (!outcome.spent || planned.account === undefined) {
            throw outcome.refusal;
        }
        refused.add(planned.account);
        last = outcome.refusal;
    }
    throw last ?? deadline.unanswered();
};

// A helper job's pinned effort, held to what its model's endpoint declares as a turn's is (decideEffort) but never refused
// over it: a job nobody watches leaves out an effort its model would not take rather than failing on it, or reaching a
// template that refuses it in words that read as the model being gone.
const withSendableEffort = async (services: Services, ask: SealedAsk): Promise<SealedAsk> => {
    const served = await servedEndpointModel(services, ask.provider, ask.model);
    const verdict = decideEffort(ask.effort, served?.row.reasoning, capabilitiesOf(ask.provider, ask.harness).runtime);
    return { ...ask, effort: verdict.kind === "send" ? verdict.effort : undefined };
};

// One request, whichever it wants: planned, run and classified on one path, under the deadline that takes.
const runSealed = async (services: Services, asked: SealedAsk, want: SealedWant): Promise<SealedPicture> => {
    assertAgentExecutionContext(asked.execution);
    const ask = await withSendableEffort(services, asked);
    const adapter = services.adapters.for(ask.provider, ask.harness);
    if (adapter.sealed !== true) {
        throw new Error(`${adapter.runtime} runs no helper, so there is nothing to ask it one line with.`);
    }
    // Read whole before any runtime has it, and masked where the provider is untrusted on a wire the gateway can't cover.
    const sealed = await services.privacyShield.seal({
        provider: ask.provider,
        harness: ask.harness,
        conversationId: ask.conversationId,
        prompt: ask.prompt,
    });
    // The shield's read does not hold the authority for the request: checked again right before a runtime is planned.
    assertAgentExecutionContext(ask.execution);
    // Cancelled while the shield read: there is nobody left to answer, so nothing is planned.
    ask.signal.throwIfAborted();
    // The caller's cancel is forwarded rather than passed through, since an answer must tear the loop down too. Covers
    // every attempt: a rung the chain is waiting on must not double its budget by being planned again.
    const abort = new AbortController();
    const plain = want.drawing ? PICTURE_DEADLINE_MS : (ask.budgetMs ?? DEADLINE_MS);
    const budget = !want.drawing && sendableThinking(ask.effort, ask.thinking) === true ? Math.max(plain, THINKING_DEADLINE_MS) : plain;
    const deadline = sealedDeadline(ask.signal, budget, () => abort.abort(), plain);
    const input: RoutedAgentTurn = {
        prompt: sealed.prompt,
        agent: ask.provider,
        harness: ask.harness,
        model: ask.model,
        ...opt("account", ask.account),
        ...opt("effort", ask.effort),
        ...opt("thinking", ask.thinking),
        ...opt("fast", ask.fast),
        // What the gateway reads a conversation's grant by, for a runtime behind it.
        ...opt("conversationId", ask.conversationId),
    };
    try {
        const plan = (signal: AbortSignal): Promise<TurnArmPlan> =>
            adapter.preflight(services, input, sealedContext(services, ask, sealed.prompt, signal, budget + SEALED_STOP_GRACE_MS, want), []);
        const answer = await answerOf(services, ask, plan, abort.signal, deadline, want);
        return { ...answer, text: sealed.restore(answer.text) };
    } catch (error) {
        // A failure once the clock ran out is the clock's, whatever the torn-down loop threw instead.
        throw ask.signal.aborted && !deadline.expired() ? error : deadline.claim(error);
    } finally {
        deadline.release();
        abort.abort();
    }
};

/** A helper's one prompt, answered with one string. */
export const runSealedRequest = async (services: Services, asked: SealedAsk): Promise<string> => (await runSealed(services, asked, TEXT_WANT)).text;

/**
 * A picture asked of a model whose loop draws (provider-traits.ts `draws`): the same request with its picture tool left on
 * and its references handed over as images, under a deadline long enough for one. Answers once a picture was made; a run
 * that made none is refused in the model's own words, or the tool's.
 */
export const runSealedPicture = async (services: Services, asked: SealedPictureAsk): Promise<SealedPicture> =>
    runSealed(services, asked, { drawing: true, references: asked.references ?? [] });
