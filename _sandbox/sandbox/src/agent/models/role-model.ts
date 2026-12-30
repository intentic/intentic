import { errorMessage } from "@intentic/base/errors";
import { endpointProvider, isEndpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { followLatest, followsLatest, jobPins, type ModelChoice, modelPinKey, type ModelSource, pinnedAccount, pinDraws, pinKinds, readyChain, rungKey, turnPins } from "@intentic/sandbox-contract/models/model-pins";
import type { AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ModelRole, PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { makes } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { ladderIsEmpty, ladderPins, roleLadder, type SetupLadder, setupLadder } from "@intentic/sandbox-contract/models/model-setups";
import type { Services } from "../../composition.js";
import { endpointConfigOf } from "../../endpoints/local-model.js";
import { DecisionServerAsleepError } from "../../endpoints/decisions/systemone.js";
import type { EndpointModels } from "../../endpoints/endpoint-catalog.js";
import { decisionOverflow, type DeclaredWindow, declaredWindow, helperOverflow, helperPromptRoom } from "../prompt/window/context-budget.js";
import { type RoleAsk, type RoleDecision, readRoleAnswer, UnusableAnswerError } from "../../engines/role-answer.js";
import { spentRung, withNamedAccounts } from "./role-model-quota.js";
import { RoleModelUnsetError } from "../../seams/role-model-unset.js";
import { runSealedDecision } from "../run/sealed/sealed-decision.js";
import { runSealedRequest } from "../run/sealed/sealed-request.js";
import { SpentAllowanceError } from "../run/sealed/spent-allowance-error.js";
import { sealedDeadline, SealedDeadlineError } from "../run/sealed/sealed-deadline.js";
import { opt } from "../../opt.js";
import { AgentDomainRefusedError, assertAgentExecutionContext, type AgentExecutionContext } from "../../workload/agent-execution.js";
import { createRepeatGate } from "../../logs/repeat-gate.js";

// Resolves what a role's chain actually runs on (connected accounts, catalogs, the walk itself); the contract
// (model-setups.ts, model-pins.ts) decides the setup and the order, this file supplies the facts and executes it. Every
// ask names its own role and reads that role's setup rather than one shared chain.

type Catalog = Pick<ModelSource, "models" | "efforts" | "produces">;

const NO_CATALOG: Catalog = { models: [] };

// What a catalog's rows offer a ladder, less what cannot run a turn (a preset setup is worked out from it and feeds whole
// sessions too) and the ids that are one thinking level of a row already here. What writes no text is named by what it
// gives back alone, for the jobs that take it.
const offeredBy = (catalog: { readonly models: readonly Model[]; readonly others?: readonly Model[] }): Catalog => {
    const offered = catalog.models.filter((model) => model.helperOnly === undefined && model.foldedInto === undefined);
    return {
        produces: Object.fromEntries(
            [...catalog.models, ...(catalog.others ?? [])].flatMap((model) => (model.produces === undefined ? [] : [[model.id, model.produces] as const])),
        ),
        models: offered.map((model) => model.id),
        efforts: Object.fromEntries(offered.flatMap((model) => (model.efforts === undefined ? [] : [[model.id, model.efforts] as const]))),
    };
};

// One provider's catalog, from the same table `/providers/{provider}/models` serves. A read failure degrades to an empty
// list rather than failing the whole resolution.
const catalogOf = async (services: Services, provider: NativeProvider): Promise<Catalog> => {
    const catalog = await services.providerCatalogs[provider].models().catch(() => undefined);
    return catalog === undefined ? NO_CATALOG : offeredBy(catalog);
};

// Which providers a resolution needs the models of; every other one is not read.
type Wanted = (provider: AgentProvider) => boolean;

// Local-model endpoints as sources: ready simply by being installed, so there is no separate credential to check. One
// with nothing published just never wins.
const endpointSources = async (services: Pick<Services, "capabilities" | "endpointModels">, wanted: Wanted): Promise<ModelSource[]> => {
    const endpoints = (await services.capabilities.list()).flatMap((capability) => {
        const config = endpointConfigOf(capability);
        return config === undefined || !wanted(endpointProvider(capability.id)) ? [] : [{ id: capability.id, config, installed: capability.kind === "localmodel" }];
    });
    return Promise.all(
        endpoints.map(async ({ id, config, installed }) => ({
            provider: endpointProvider(id),
            ready: true,
            installed,
            ...(await services.endpointModels
                .models(id, config)
                .then((catalog: EndpointModels) => offeredBy(catalog))
                .catch(() => NO_CATALOG)),
        })),
    );
};

// Every native provider plus every configured endpoint, whether each can run, and what it publishes; catalogs load
// concurrently since they are independent cached reads.
const modelSources = async (services: Services, wanted: Wanted = () => true): Promise<ModelSource[]> => {
    const ready = await services.providerReadiness();
    const [native, endpoints] = await Promise.all([
        Promise.all(
            NATIVE_PROVIDERS.filter(wanted).map(async (provider) => ({
                provider,
                ready: ready[provider],
                // Skip the catalog read for a provider that cannot run; it will never be picked anyway.
                ...(ready[provider] ? await catalogOf(services, provider) : NO_CATALOG),
            })),
        ),
        endpointSources(services, wanted),
    ]);
    return [...native, ...endpoints];
};

/**
 * A written list as it runs now, each entry on the latest of its line resolved to the newest its provider lists. Only
 * those entries' catalogs are read, so a list of exact models costs nothing.
 */
export const pinsNow = async (services: Services, pins: readonly ModelPin[]): Promise<readonly ModelPin[]> => {
    if (!followsLatest(pins)) {
        return pins;
    }
    return followLatest(pins, await modelSources(services, (provider) => pins.some((pin) => pin.latest === true && pin.provider === provider)));
};

// What a setup runs on right now: a written list, or a preset worked out from what is connected.
export const ladderPinsNow = async (services: Services, ladder: SetupLadder): Promise<readonly ModelPin[]> =>
    ladder.kind === "pins" ? pinsNow(services, ladder.pins) : ladderPins(ladder, await modelSources(services));

/** What this sandbox's Low, Medium and High lists hold right now, read together. */
export const presetListsNow = async (services: Services): Promise<Readonly<Record<PresetSetup, readonly ModelPin[]>>> => {
    const [settings, sources] = await Promise.all([services.sandboxSettings.get(), modelSources(services)]);
    const listed = (preset: PresetSetup): readonly ModelPin[] => ladderPins(setupLadder(settings, preset), sources);
    return { low: listed("low"), medium: listed("medium"), high: listed("high") };
};

/** The entries of a list that can run a turn (contract turnPins), read off the servers it names and no others. */
export const textPins = async (services: Services, pins: readonly ModelPin[]): Promise<readonly ModelPin[]> => {
    const served = pins.filter((pin) => isEndpointProvider(pin.provider));
    if (served.length === 0) {
        return pins;
    }
    return turnPins(pins, await endpointSources(services, (provider) => served.some((pin) => pin.provider === provider)));
};

/** The entries of a list on a connection's model that a picture can be drawn on (contract pinDraws), read off the servers it names and no others. */
export const connectedDrawing = async (services: Pick<Services, "capabilities" | "endpointModels">, pins: readonly ModelPin[]): Promise<readonly ModelPin[]> => {
    const served = pins.filter((pin) => isEndpointProvider(pin.provider));
    if (served.length === 0) {
        return [];
    }
    const sources = await endpointSources(services, (provider) => served.some((pin) => pin.provider === provider));
    return served.filter((pin) => sources.some((source) => source.provider === pin.provider) && pinDraws(sources, pin));
};

// Whether this role has any models to run on, read off its setup rather than the resolved chain, for a caller that must
// never start the walk at all.
export const roleModelIsSet = async (services: Services, role: ModelRole): Promise<boolean> => {
    const ladder = roleLadder(await services.sandboxSettings.get(), role);
    if (ladder.kind === "pins") {
        return ladder.pins.length > 0;
    }
    const sources = await modelSources(services);
    return jobPins(role, ladderPins(ladder, sources), sources).length > 0;
};

/** The models a job on this ladder would be put to, in order, on accounts that are here; empty where there are none. */
export const roleModels = async (services: Services, role: ModelRole, ladder: SetupLadder): Promise<readonly ModelPin[]> => {
    if (ladderIsEmpty(ladder)) {
        return [];
    }
    const sources = await modelSources(services);
    const pinned = jobPins(role, ladderPins(ladder, sources), sources);
    return readyChain(await withNamedAccounts(services, sources, pinned), pinned);
};

// A model that was asked and refused, with the reason it gave; carried up because a fully spent chain is a message only
// this walk can report.
export interface RoleModelRefusal {
    readonly choice: ModelChoice;
    readonly reason: string;
}

export interface RoleModelAnswer<T> {
    // Already unwrapped and judged usable by the ask's own contract; nothing left here for the caller to check.
    readonly value: T;
    readonly choice: ModelChoice;
    // Every rung ahead of `choice` that refused, in the order it was tried; empty on the ordinary path.
    readonly skipped: readonly RoleModelRefusal[];
}

// One rung's live state, for a caller that wants to show the walk in progress; `asking` is in flight, the rest are
// settled with their cost and, for a refusal, its reason.
export interface RoleModelAttempt {
    readonly choice: ModelChoice;
    readonly status: "asking" | "answered" | "refused" | "skipped";
    // When this rung started, the base a ticking duration is measured from; absent for `skipped`.
    readonly at?: number;
    readonly ms?: number;
    readonly reason?: string;
}

// Called with the whole attempt list after each transition, so a consumer holds a snapshot rather than replaying
// events. A listener's throw must not kill the walk it only watches.
export type RoleModelProgress = (attempts: readonly RoleModelAttempt[]) => void;

/* A SHORT MEMO OF A RUNG'S LAST REFUSAL, FOR ITS HEALTH, NEVER ITS ALLOWANCE. In memory: a refusal lasts
   OTHER_REFUSED_FOR_MS, so a rung that just failed (a throttle, an outage, a refused sign-in, a model off the plan) is
   stepped over for the next asks rather than asked into the same wall each time; an answer clears it, and so does the
   clock, since none of those announces its end. A bad sample earns none (BAD_SAMPLES, below).
   Nor does a spent allowance. The sealed request filed it on the refusal ledger before it threw (sealed-request.ts
   SpentAllowanceError), and the next walk reads the rung spent off the ledger and the fleet's capacity
   (role-model-quota.ts spentRung), the record the spawn gate, the picker and placement read too, which stands until the
   provider's reset, a reading with room or an answer. (2026-11-19) The memo used to hold a rung two hours for any
   refusal whose words said "usage limit", beside the ledger: a second copy with a horizon of its own, which kept a rung
   off the ladder after its allowance had reopened. Keeping that half and timing it off the ledger instead was rejected:
   the ledger already is the timing. */
export const OTHER_REFUSED_FOR_MS = 10 * 60 * 1000;

// An unusable reply or a missed deadline: one bad sample, not a lasting condition, so the next ask asks the rung again.
// So is a decision model that had been put to sleep, which the ask it missed has started again.
// A deadline memo held Devin, whose answers run 3–20s against the 20s deadline, off every helper job for ten minutes
// after one slow commit subject, with its accounts free (2026-11-06).
const BAD_SAMPLES = [UnusableAnswerError, SealedDeadlineError, DecisionServerAsleepError] as const;

// What earns no memo: a bad sample, and a spent allowance, which the ledger holds (above).
const UNMEMOED = [...BAD_SAMPLES, SpentAllowanceError] as const;

const refusals = new Map<string, { readonly until: number; readonly reason: string }>();

// What this rung last refused with, while the memo still stands; undefined means ask it (expired, or never refused). Kept
// per rung (rungKey), so one named account's refusal holds back neither another account's entry for the same model nor
// the entry that leaves the account to the sandbox.
const cooling = (choice: ModelChoice, now: number): string | undefined => {
    const held = refusals.get(rungKey(choice));
    return held !== undefined && held.until > now ? held.reason : undefined;
};

// A role whose whole chain failed (a commit subject, a title, a judge's verdict) handed the error to whoever asked and
// logged nothing, so a commit box that kept failing on Composer had no line to explain it. The walk's outcome is logged
// here, for every role at once: a warn when nothing answered, with each rung's refusal; an info when an answer came only
// after rungs refused. Gated per role, so a job retried every minute on a dead chain writes one line an hour plus a count.
const roleOutcomes = createRepeatGate();

// One rung as the outcome line names it; a reason is the provider's sentence, clipped so a pasted body cannot flood it.
const REASON_CHARS = 300;
const stepOf = (attempt: RoleModelAttempt): Record<string, unknown> => ({
    provider: attempt.choice.provider,
    model: attempt.choice.model,
    ...opt("account", pinnedAccount(attempt.choice)),
    status: attempt.status,
    ...(attempt.reason === undefined ? {} : { reason: attempt.reason.slice(0, REASON_CHARS) }),
});

// What each rung of the chain will accept, resolved once before the walk rather than per ask: the walk runs twice when
// a memo skipped everything, and two reads could disagree across a catalog refresh between them. A native provider
// publishes no window and resolves to undefined, which reads as unmeasured everywhere below.
const chainWindows = async (services: Services, chain: readonly ModelChoice[]): Promise<Map<string, DeclaredWindow | undefined>> =>
    new Map(
        await Promise.all(
            chain.map(async (choice): Promise<[string, DeclaredWindow | undefined]> => [
                modelPinKey(choice),
                // Unknown rather than fatal: a catalog that cannot be read must not stop the job. Logged rather than
                // silent, because "unknown window" is also what a BUG here looks like, and a quiet one reads as a
                // helper that simply never checks.
                await declaredWindow(services, choice.provider, choice.model).catch((error: unknown) => {
                    services.logger.debug({ err: error, model: choice.model }, "role model: could not read this rung's window, treating it as unknown");
                    return undefined;
                }),
            ]),
        ),
    );

// The prompt as this rung would receive it: built to its room when the ask can size itself, taken whole when it cannot.
const promptFor = <T>(ask: RoleAsk<T>, room: number): string => (typeof ask.prompt === `function` ? ask.prompt(room) : ask.prompt);

// One rung asked as a sealed request (agent/run/sealed/sealed-request.ts), on the same arm, loop, privacy shield and
// failure records a turn on that model would meet. Runtime is decided by the adapter table/capabilitiesOf, never here,
// so a provider that refuses a harness always lands on its own regardless of the pin. The account it names, effort,
// thinking and fast ride along unchanged. The issued execution context rides with it: the request runs in that admitted view or refuses.
const askRung = (
    services: Services,
    execution: AgentExecutionContext,
    pin: ModelPin,
    prompt: string,
    signal: AbortSignal,
    options: { readonly conversationId: string | undefined; readonly budgetMs: number | undefined },
): Promise<string> => {
    assertAgentExecutionContext(execution);
    return runSealedRequest(services, {
        execution,
        provider: pin.provider,
        harness: pin.harness ?? `claude-code`,
        prompt,
        model: pin.model,
        ...opt("account", pinnedAccount(pin)),
        ...opt("effort", pin.effort),
        ...opt("thinking", pin.thinking),
        ...opt("fast", pin.fast),
        ...opt("conversationId", options.conversationId),
        ...opt("budgetMs", options.budgetMs),
        signal,
    });
};

// The same rung put the ask's typed questions, where it is a decision model or a text model that is one too. `last` is
// the only one waited for past the ask's patience, and past its own load unless the ask waits for that.
const decideOnRung = async <T>(
    services: Services,
    execution: AgentExecutionContext,
    pin: ModelPin,
    decision: RoleDecision<T>,
    signal: AbortSignal,
    options: { readonly conversationId: string | undefined; readonly last: boolean },
): Promise<T> => {
    const clock = new AbortController();
    const patienceMs = options.last ? undefined : decision.patienceMs;
    const patience = patienceMs === undefined ? undefined : sealedDeadline(signal, patienceMs, () => clock.abort());
    try {
        const answers = await runSealedDecision(services, {
            execution,
            provider: pin.provider,
            model: pin.model,
            decision: decision.request,
            waitForLoad: options.last || decision.waitsForLoad === true,
            ...opt("conversationId", options.conversationId),
            signal: patience === undefined ? signal : clock.signal,
        });
        return decision.read(answers);
    } catch (error) {
        throw patience === undefined ? error : patience.claim(error);
    } finally {
        patience?.release();
    }
};

// What one rung is put to: the ask's typed questions where it is a decision model, else the prompt built for THIS rung's
// window, since the next one down the chain may have a different one. `overflow` is why it is not sent at all, where the
// rung cannot hold it.
interface RungForm<T> {
    readonly prompt: string;
    readonly decision: RoleDecision<T> | undefined;
    readonly overflow: string | undefined;
}
const formFor = <T>(ask: RoleAsk<T>, decides: boolean, declared: DeclaredWindow | undefined): RungForm<T> => {
    const decision = decides ? ask.decision : undefined;
    if (decision !== undefined) {
        const prompt = JSON.stringify(decision.request);
        return { prompt, decision, overflow: decisionOverflow(prompt, declared) };
    }
    const room = helperPromptRoom(declared);
    const prompt = promptFor(ask, room);
    return { prompt, decision, overflow: helperOverflow(prompt, room, declared) };
};

// Every refusal (allowance, credential, outage, or a wrong-shaped reply) is stepped over the same way, asking the next
// rung; a user cancel stops the walk outright.
export interface RoleModelOptions {
    // Caller-supplied snapshot of this role's setup instead of a fresh read; absent means read settings now.
    readonly ladder?: SetupLadder | undefined;
    // A hand-off cannot ask the provider whose allowance just ended the turn, even on the retry pass.
    readonly excludeProviders?: readonly AgentProvider[];
    readonly onProgress?: RoleModelProgress | undefined;
    // The conversation the job is for, where it has one (a land's commit subject, a chat's title): a provider the owner
    // let read that conversation reads this job about it too.
    readonly conversationId?: string | undefined;
}

const eligiblePins = (resolved: readonly ModelPin[], role: ModelRole, excluded: readonly AgentProvider[] | undefined): readonly ModelPin[] => {
    if (resolved.length === 0) {
        throw new RoleModelUnsetError(role);
    }
    const pinned = resolved.filter((pin) => !excluded?.includes(pin.provider));
    if (pinned.length === 0) {
        throw new Error(`Every configured model for this job uses an excluded provider: ${excluded?.join(", ")}.`);
    }
    return pinned;
};

interface AskableChain {
    readonly chain: readonly ModelPin[];
    /** Whether a rung is put the ask's typed questions, for one that has them. */
    readonly decides: (pin: ModelPin) => boolean;
}
// The rungs this ask can be put to: the job's own models of its setup, less a decision model where it has no typed form,
// on accounts that are still here. A throw says why there are none.
const askableChain = async <T>(services: Services, role: ModelRole, ladder: SetupLadder, ask: RoleAsk<T>, excluded: readonly AgentProvider[] | undefined): Promise<AskableChain> => {
    const sources = await modelSources(services);
    const makesKind = (pin: ModelPin, kind: "text" | "decisions"): boolean => makes({ produces: pinKinds(sources, pin) }, kind);
    const setup = ladderPins(ladder, sources);
    const askable = jobPins(role, setup, sources).filter((pin) => ask.decision !== undefined || makesKind(pin, "text"));
    if (askable.length === 0 && setup.length > 0) {
        throw new Error(`No model on this job's setup can do it: ${setup.map((pin) => pin.model).join(", ")} ${setup.length === 1 ? "writes" : "write"} no text.`);
    }
    const pinned = eligiblePins(askable, role, excluded);
    const chain = readyChain(await withNamedAccounts(services, sources, pinned), pinned);
    if (chain.length === 0) {
        throw new Error(`Every model set for this job names an account this sandbox no longer has: set one in Sandbox ▸ Agent ▸ Jobs.`);
    }
    return { chain, decides: (pin) => makesKind(pin, "decisions") };
};

export const askRoleModel = async <T>(
    services: Services,
    execution: AgentExecutionContext,
    role: ModelRole,
    ask: RoleAsk<T>,
    signal: AbortSignal,
    options: RoleModelOptions = {},
): Promise<RoleModelAnswer<T>> => {
    assertAgentExecutionContext(execution);
    const onProgress = options.onProgress;
    // An emptied setup means the job is off; refuse before touching a catalog, unlike accounts that are simply gone. A
    // preset that nothing connected offers a model for is off the same way.
    const ladder = options.ladder ?? roleLadder(await services.sandboxSettings.get(), role);
    if (ladderIsEmpty(ladder)) {
        throw new RoleModelUnsetError(role);
    }
    const { chain, decides } = await askableChain(services, role, ladder, ask, options.excludeProviders);
    // What each rung will accept, read once for both passes of the walk below.
    const windows = await chainWindows(services, chain);
    // Resent after every beat; wrapped so a throwing listener can't break the walk it is only watching.
    const attempts: RoleModelAttempt[] = [];
    const tell = (): void => {
        try {
            onProgress?.([...attempts]);
        } catch {
            // A broken listener forfeits its updates, nothing else.
        }
    };
    const now = Date.now();
    const skipped: RoleModelRefusal[] = [];
    // Reason not to ask this rung: the memo from its last refusal, else its allowance as the ledger and the readings
    // judge it (spentRung).
    const stepOverReason = async (choice: ModelChoice): Promise<string | undefined> =>
        cooling(choice, now) ?? (await spentRung(services, choice, now))?.reason;
    // Its questions as they stand where the rung decides, the prompt otherwise.
    const putTo = async (choice: ModelPin, { prompt, decision }: RungForm<T>): Promise<T> =>
        decision === undefined
            ? readRoleAnswer(ask.answer, await askRung(services, execution, choice, prompt, signal, { conversationId: options.conversationId, budgetMs: ask.budgetMs }))
            : decideOnRung(services, execution, choice, decision, signal, { conversationId: options.conversationId, last: choice === chain.at(-1) });
    // Stepped over without asking, reported with the reason that stood in the way.
    const skip = (choice: ModelPin, reason: string): void => {
        skipped.push({ choice, reason });
        attempts.push({ choice, status: `skipped`, reason });
        tell();
    };
    // One pass over the chain; `honourSkips` picks between the two calls below. `asked` tells the caller whether
    // anything was attempted, since a chain skipped entirely and one refused entirely both end with no answer.
    const walk = async (honourSkips: boolean): Promise<{ answer?: RoleModelAnswer<T>; asked: boolean }> => {
        // Rebuilt, not appended: a second pass retracts the first's skips rather than reporting each rung twice.
        attempts.length = 0;
        skipped.length = 0;
        let asked = false;
        for (const choice of chain) {
            const stepOver = honourSkips ? await stepOverReason(choice) : undefined;
            if (stepOver !== undefined) {
                skip(choice, stepOver);
                continue;
            }
            const form = formFor(ask, decides(choice), windows.get(modelPinKey(choice)));
            // A prompt the rung cannot hold is stepped over here rather than sent and refused. Sending it costs a
            // provider round trip, earns a ten-minute memo (`refusals`), and comes back as the server's own 400
            // instead of the two numbers and the two switches that change the answer — so the same job reads as
            // intermittent rather than as mis-sized. Never honourSkips-gated: this one is a fact about the request,
            // not a memo that can go stale.
            if (form.overflow !== undefined) {
                skip(choice, form.overflow);
                continue;
            }
            asked = true;
            // Every rung is timed and named as it is spent, the only way to see which model made a call slow.
            const from = Date.now();
            const spent = (): number => Date.now() - from;
            const key = rungKey(choice);
            // Reported before the wait, not after, so a listener can show which model is currently taking the time.
            attempts.push({ choice, status: `asking`, at: from });
            tell();
            // Replaces the in-flight entry in place; one rung is one entry in the timeline.
            const settle = (attempt: RoleModelAttempt): void => {
                attempts[attempts.length - 1] = attempt;
                tell();
            };
            try {
                // A credential failing at resolution is the same dead end as one failing outright. The reply is validated
                // here, not by the caller, so a bad-shaped answer is stepped over like a refusal.
                const value = await putTo(choice, form);
                // Clears any memo: an answer proves whatever this rung refused for before is over.
                refusals.delete(key);
                services.perf.record("role.model", spent(), { role, provider: choice.provider, model: choice.model });
                settle({ choice, status: `answered`, at: from, ms: spent() });
                return { answer: { value, choice, skipped }, asked };
            } catch (error) {
                if (signal.aborted || error instanceof AgentDomainRefusedError) {
                    // Cancellation or execution refusal is not a provider's failure: no memo, retry or next rung.
                    throw error;
                }
                const reason = errorMessage(error);
                services.perf.record("role.model", spent(), { role, provider: choice.provider, model: choice.model }, true);
                if (!UNMEMOED.some((kind) => error instanceof kind)) {
                    refusals.set(key, { until: Date.now() + OTHER_REFUSED_FOR_MS, reason });
                }
                services.logger.debug({ err: error, role, model: choice.model }, "role model: refused, trying the next in the chain");
                skipped.push({ choice, reason });
                settle({ choice, status: `refused`, at: from, ms: spent(), reason });
            }
        }
        return { asked };
    };

    const context = options.conversationId === undefined ? {} : { conversationId: options.conversationId };
    const answered = (answer: RoleModelAnswer<T>): RoleModelAnswer<T> => {
        const outage = roleOutcomes.clear(`${role}:failed`);
        const refused = attempts.filter((attempt) => attempt.status === `refused`);
        if (outage !== undefined) {
            services.logger.info(
                { role, ...context, provider: answer.choice.provider, model: answer.choice.model, repeated: outage.repeated },
                `role model: ${role} answered again, on ${answer.choice.model}`,
            );
        } else if (refused.length > 0) {
            const verdict = roleOutcomes.check(`${role}:fallback`, attempts.map((attempt) => `${modelPinKey(attempt.choice)}=${attempt.status}`).join(` `));
            if (verdict.log) {
                services.logger.info(
                    { role, ...context, provider: answer.choice.provider, model: answer.choice.model, steps: attempts.map(stepOf), repeated: verdict.repeated },
                    `role model: ${role} answered on ${answer.choice.model} after ${refused.length} ${refused.length === 1 ? `model` : `models`} refused`,
                );
            }
        }
        return answer;
    };

    const walked = await walk(true);
    if (walked.answer !== undefined) {
        return answered(walked.answer);
    }
    // Memo or quota may skip a rung, never be why nothing is asked at all: a stale one retries the whole chain.
    if (!walked.asked) {
        const everything = await walk(false);
        if (everything.answer !== undefined) {
            return answered(everything.answer);
        }
    }
    const verdict = roleOutcomes.check(`${role}:failed`, attempts.map((attempt) => `${modelPinKey(attempt.choice)}: ${attempt.reason ?? attempt.status}`).join(`; `));
    if (verdict.log) {
        services.logger.warn(
            { role, ...context, steps: attempts.map(stepOf), repeated: verdict.repeated },
            `role model: ${role} failed on every model in its chain`,
        );
    }
    throw new Error(skipped.map((refusal) => `${refusal.choice.model}: ${refusal.reason}`).join(`; `));
};
