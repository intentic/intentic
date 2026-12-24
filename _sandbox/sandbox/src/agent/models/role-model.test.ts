import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentHarness, AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { type SetupLadder, setupsFromRoleLists } from "@intentic/sandbox-contract/models/model-setups";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import type { Services } from "../../composition.js";
import { askRoleModel, OTHER_REFUSED_FOR_MS, type RoleModelOptions } from "./role-model.js";
import { SPENT_WORDS, THROTTLE_WORDS } from "../run/frames/limits/limit-cause.testing.js";
import { RoleModelUnsetError } from "../../seams/role-model-unset.js";
import { sentenceAnswer } from "../../engines/role-answer.js";
import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import { AgentDomainRefusedError, agentInvocation, type AgentExecutionContext, type AgentExecutionLease } from "../../workload/agent-execution.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";

// Only the readiness sweep is faked; a provider it leaves unnamed is one that cannot run.
const ready = jest.fn<() => Promise<Partial<Record<NativeProvider, boolean>>>>();
const readiness = async (): Promise<Record<NativeProvider, boolean>> => {
    const named = await ready();
    return Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, named[provider] === true])) as Record<NativeProvider, boolean>;
};

// Faked at the adapter seam, keyed by runtime, so a test can tell which loop a rung took. Each stands for the model's
// answer to one sealed request: its words, or the failure its loop reports as an error frame. It is handed what the
// request carried: the model, and the issued execution context and the directory it runs in, and the signal that stops
// it (its deadline, a cancel).
interface SealedRun {
    readonly model: string;
    // The account the request named, where its rung named one.
    readonly account?: string | undefined;
    readonly execution: AgentExecutionContext;
    readonly cwd: string;
    readonly stop: AbortSignal;
}
const oneShot = jest.fn<(ask: SealedRun) => Promise<string>>();
const geminiOneShot = jest.fn<(ask: SealedRun) => Promise<string>>();
const cursorOneShot = jest.fn<(ask: SealedRun) => Promise<string>>();
const runners: Record<string, (ask: SealedRun) => Promise<string>> = {
    "claude-code": (ask) => oneShot(ask),
    "opencode-gemini": (ask) => geminiOneShot(ask),
    cursor: (ask) => cursorOneShot(ask),
};
type Adapter = ReturnType<Services[`adapters`][`for`]>;
// The frames a loop would send for one answer: the words as a delta, or the failure as its error frame. An execution
// refusal is thrown out of the loop instead, as a runtime's launch refuses: it is no provider's failure.
async function* framesOf(run: (ask: SealedRun) => Promise<string>, ask: SealedRun): AsyncGenerator<AgentEvent> {
    const said = await run(ask).then(
        (text) => ({ text }),
        (error: unknown) => {
            if (error instanceof AgentDomainRefusedError) {
                throw error;
            }
            return { error: error instanceof Error ? error.message : String(error) };
        },
    );
    yield "text" in said ? { kind: `delta`, text: said.text } : { kind: `error`, message: said.error };
    yield { kind: `done` };
}
// A runtime with no runner here is one that runs no helper, so its adapter does not declare `sealed` at all.
const adapterFor = (provider: AgentProvider, harness: AgentHarness): Adapter => {
    const runtime = capabilitiesOf(provider, harness).runtime;
    const run = runners[runtime];
    const unasked = unstubbed<Adapter>(`adapters.${runtime}`, {});
    if (run === undefined) {
        return { runtime, preflight: unasked.preflight, health: unasked.health, holdsSession: unasked.holdsSession };
    }
    return {
        runtime,
        sealed: true,
        // The arm's plan for the sealed request it was handed: the loop bound to the model the request names.
        preflight: async (_deps, input, context) => {
            const request = { ...context.base, credential: { kind: `container` as const } };
            return {
                ok: true,
                request,
                run: (spec) =>
                    framesOf(run, { model: input.model ?? ``, account: input.account, execution: request.execution, cwd: spec.cwd, stop: context.base.signal }),
            };
        },
        health: unasked.health,
        holdsSession: unasked.holdsSession,
    };
};

// Thinnest answer contract (accepts any ordinary commit subject), so these tests exercise the walk, not the reply
// shape.
const DRAFT = { prompt: `draft`, answer: sentenceAnswer(`a commit subject`, (reply: string) => reply.trim(), 20) };

// The contract decides order (its own suite pins that); these tests cover only what the daemon does: step past a
// refusal and ask the next rung automatically.

// Two providers connected: enough for a pin to name a chain and for Auto to have a second rung.
const CATALOGS: Record<string, readonly string[]> = {
    claude: [`claude-opus-5`, `claude-haiku-4-5`],
    gemini: [`gemini-3-flash-lite`],
    codex: [`gpt-5.6`],
    cursor: [`composer-2.5`],
};

// Default: nothing spent. ROLE is `commit-message` throughout since the walk is the same for any role.
const ROLE = `commit-message` as const;

const asPins = (keys: readonly string[]): ModelPin[] =>
    keys.map((key) => ({ provider: key.slice(0, key.indexOf(`:`)), model: key.slice(key.indexOf(`:`) + 1) }));

// A setup written out in full, as a snapshot a caller hands the walk.
const written = (keys: readonly string[]): SetupLadder => ({ kind: `pins`, pins: asPins(keys) });

const PLAN = { id: PLAN_GROUP, gates: `all` } as const;

// A routed provider's one account, its allowance read full when the case spends that provider.
const routedAccount = (provider: string, spent: readonly string[]) => ({
    name: `${provider}-one.json`,
    label: `${provider}-one`,
    usage: { groups: allowanceGroups([{ group: PLAN, periodSeconds: 18_000, utilization: spent.includes(provider) ? 100 : 4 }]), measuredAt: Date.now() },
});

const fakeServices = (pinned: readonly string[], spent: readonly string[] = []): Services =>
    unstubbed<Services>(`services`, {
        privacyShield: privacySliceFake().privacyShield,
        providerReadiness: readiness,
        adapters: { for: adapterFor, all: [] },
        sandboxSettings: unstubbed<Services[`sandboxSettings`]>(`sandboxSettings`, {
            get: async () => setupsFromRoleLists({ [ROLE]: asPins(pinned) }) as Awaited<ReturnType<Services[`sandboxSettings`][`get`]>>,
        }),
        capabilities: unstubbed<Services[`capabilities`]>(`capabilities`, { list: async () => [] }),
        // One translator account per routed provider, read full where the case spends that provider.
        cliProxy: unstubbed<Services[`cliProxy`]>(`cliProxy`, {
            accounts: async () => ({
                codex: [routedAccount(`codex`, spent)],
                grok: [routedAccount(`grok`, spent)],
                kimi: [routedAccount(`kimi`, spent)],
                gemini: [routedAccount(`gemini`, spent)],
            }),
        }),
        claudeStore: unstubbed<Services[`claudeStore`]>(`claudeStore`, {
            list: async () => [{ id: `claude-one` }] as Awaited<ReturnType<Services[`claudeStore`][`list`]>>,
        }),
        claudeSeats: unstubbed<Services[`claudeSeats`]>(`claudeSeats`, { read: async () => ({}) }),
        // Read at the test's own clock (jest.setSystemTime), as the routed accounts are, so the reading is current.
        accountUsage: unstubbed<Services[`accountUsage`]>(`accountUsage`, {
            read: async () => ({
                "claude-one": { groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: spent.includes(`claude`) ? 100 : 4 }]), measuredAt: Date.now() },
            }),
        }),
        providerCatalogs: Object.fromEntries(
            Object.entries(CATALOGS).map(([provider, models]) => [provider, { models: async () => ({ models: models.map((id) => ({ id })) }) }]),
        ) as Services[`providerCatalogs`],
        workspace: unstubbed<Services[`workspace`]>(`workspace`, { root: `/work` }),
        // The seam a sealed request's hooks carry; nothing is ever parked on it.
        cards: unstubbed<Services[`cards`]>(`cards`, {}),
        // An answer settles what its provider was refused before it, as a turn's first words do.
        providerRefusals: unstubbed<Services[`providerRefusals`]>(`providerRefusals`, { settle: async () => {}, onFile: async () => ({}) }),
        // No provider here lists accounts through a door of its own.
        providerAccounts: async () => [],
        logger: pino({ level: `silent` }),
        perf: unstubbed<Services[`perf`]>(`perf`, { record: () => {} }),
    });

const signal = (): AbortSignal => new AbortController().signal;

// The walk most cases take: two rungs, both on the Claude Code loop.
const CHAIN = [`codex:gpt-5.6`, `claude:claude-haiku-4-5`];
const CODEX = { provider: `codex`, model: `gpt-5.6` };
const CLAUDE = { provider: `claude`, model: `claude-haiku-4-5` };
const asking = (services: Services, options?: RoleModelOptions) => askRoleModel(services, execution, ROLE, DRAFT, signal(), options);

// Refusal memo persists as module state; each test starts a memo-length past the last, so nothing bleeds over.
const BETWEEN_TESTS_MS = OTHER_REFUSED_FOR_MS + 60 * 60 * 1000;
// Just past the memo window, for tests that check it expiring.
const PAST_THE_MEMO_MS = OTHER_REFUSED_FOR_MS + 60 * 1000;
// What the memo is for: a rung that just failed for something no record holds. A provider throttling it, in Codex's
// own words for a 429 (limit-cause.testing.ts), is the commonest; a spent allowance earns none (below).
const THROTTLED = THROTTLE_WORDS.codex;
let clock = 1_700_000_000_000;
let lease: AgentExecutionLease;
let execution: AgentExecutionContext;

beforeEach(() => {
    clock += BETWEEN_TESTS_MS;
    jest.setSystemTime(new Date(clock));
    // Reset all mocks so queued one-shot failures cannot leak between tests.
    jest.resetAllMocks();
    lease = rootExecution({ localCwd: "/admitted-helper-view" });
    execution = lease.context;
    ready.mockResolvedValue({ claude: true, gemini: true, codex: true, cursor: true });
    oneShot.mockResolvedValue(`fix: tree truncation`);
    geminiOneShot.mockResolvedValue(`fix: tree truncation`);
    cursorOneShot.mockResolvedValue(`fix: tree truncation`);
});

afterEach(() => {
    lease.release();
    jest.useRealTimers();
});

test("spends the first model in the order and reports nothing skipped", async () => {
    const answer = await asking(fakeServices(CHAIN));

    expect(answer.choice).toEqual(CODEX);
    expect(answer.skipped).toEqual([]);
    expect(oneShot).toHaveBeenCalledTimes(1);
    const ask = oneShot.mock.calls[0]![0];
    expect(ask.execution).toBe(execution);
    expect(ask.cwd).toBe("/admitted-helper-view");
    expect(agentInvocation(ask.execution, "helper", [])).toEqual({ command: "helper", args: [], cwd: "/admitted-helper-view" });
});

test.each(["forged", "released"] as const)("refuses %s helper authority before settings or provider work", async (kind) => {
    const context = kind === "forged" ? { mode: "root" as const, cwd: execution.cwd } : execution;
    if (kind === "released") { lease.release(); }
    const services = unstubbed<Services>("no-helper-access", {});
    const pending = askRoleModel(services, context, ROLE, DRAFT, signal());
    await expect(pending).rejects.toBeInstanceOf(AgentDomainRefusedError);
    await expect(pending).rejects.toMatchObject({ code: "agent-domain-refused", message: "Agent execution context is not registered or has been released." });
    expect(ready).not.toHaveBeenCalled();
    expect(oneShot).not.toHaveBeenCalled();
});

test("a coded execution refusal is neither cooled nor stepped over to another provider", async () => {
    const refusal = new AgentDomainRefusedError("synthetic helper entry refused");
    oneShot.mockRejectedValueOnce(refusal);
    const services = fakeServices([`codex:gpt-5.6`, `gemini:gemini-3-flash-lite`]);
    await expect(asking(services)).rejects.toBe(refusal);
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(geminiOneShot).not.toHaveBeenCalled();
    oneShot.mockClear();
    const answer = await asking(services);
    expect(answer.choice).toEqual(CODEX);
    expect(answer.skipped).toEqual([]);
    expect(oneShot).toHaveBeenCalledTimes(1);
});

test("a context released while the privacy shield reads the request refuses before helper dispatch", async () => {
    const services = fakeServices([`claude:claude-opus-5`]);
    const guarded = unstubbed<Services>("services", {
        ...services,
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", {
            seal: async (request) => {
                lease.release();
                return { prompt: request.prompt, restore: (text: string) => text };
            },
        }),
    });
    await expect(asking(guarded)).rejects.toMatchObject({
        code: "agent-domain-refused", message: "Agent execution context is not registered or has been released.",
    });
    expect(oneShot).not.toHaveBeenCalled();
});

test("steps over a spent allowance and answers on the next model down", async () => {
    oneShot.mockRejectedValueOnce(new Error(`ChatGPT usage limit reached: the allowance is exhausted.`));

    const answer = await asking(fakeServices(CHAIN));

    expect(answer.value).toBe(`fix: tree truncation`);
    expect(answer.choice).toEqual(CLAUDE);
    expect(answer.skipped).toEqual([{ choice: CODEX, reason: expect.stringContaining(`usage limit`) }]);
});

test("names every model it asked when the whole chain is spent", async () => {
    oneShot.mockRejectedValue(new Error(`usage limit reached`));

    await expect(asking(fakeServices(CHAIN))).rejects.toThrow(
        /gpt-5\.6.*claude-haiku-4-5/,
    );
});

test("stops the moment the user cancels rather than spending the rest of the chain", async () => {
    const controller = new AbortController();
    oneShot.mockImplementationOnce(async () => {
        controller.abort();
        throw new Error(`aborted`);
    });

    await expect(askRoleModel(fakeServices(CHAIN), execution, ROLE, DRAFT, controller.signal)).rejects.toThrow(`aborted`);
    expect(oneShot).toHaveBeenCalledTimes(1);
    // And a cancel leaves no memo behind.
    expect((await asking(fakeServices(CHAIN))).choice).toEqual(CODEX);
});

test("asks nothing at all when no model is set for the job", async () => {
    const thrown = await asking(fakeServices([])).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(RoleModelUnsetError);
    expect((thrown as Error).message).toBe(`No model is set for this job, so it does not run. Set one in Sandbox ▸ Agent ▸ Jobs.`);
    expect((thrown as InstanceType<typeof RoleModelUnsetError>).role).toBe(ROLE);
    expect(oneShot).not.toHaveBeenCalled();
    expect(geminiOneShot).not.toHaveBeenCalled();
    expect(cursorOneShot).not.toHaveBeenCalled();
});

test("spends the list belonging to the role that asked, not another role's", async () => {
    const services = unstubbed<Services>(`services`, {
        ...fakeServices([`gemini:gemini-3-flash-lite`]),
        sandboxSettings: unstubbed<Services[`sandboxSettings`]>(`sandboxSettings`, {
            get: async () =>
                setupsFromRoleLists({ [ROLE]: asPins([`gemini:gemini-3-flash-lite`]), "safety-judge": asPins([`claude:claude-opus-5`]) }) as Awaited<
                    ReturnType<Services[`sandboxSettings`][`get`]>
                >,
        }),
    });

    expect((await askRoleModel(services, execution, `safety-judge`, DRAFT, signal())).choice).toEqual({ provider: `claude`, model: `claude-opus-5` });
    expect(geminiOneShot).not.toHaveBeenCalled();
});

// Settings still has `codex:gpt-5.6` for this role, but an emptied snapshot refuses rather than falling back to it.
test("refuses on the snapshot it was handed rather than re-reading the role's setup", async () => {
    const thrown = await asking(fakeServices([`codex:gpt-5.6`]), { ladder: written([]) }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(RoleModelUnsetError);
    expect((thrown as Error).message).toBe(`No model is set for this job, so it does not run. Set one in Sandbox ▸ Agent ▸ Jobs.`);
    expect(oneShot).not.toHaveBeenCalled();
});

// A setup entry may name the account that pays (ModelPinSchema `account`): asked on that account while it is connected,
// stepped over to the next entry once it is gone.
test("asks a rung naming its account on that account, and steps over one whose account is gone", async () => {
    const ladder: SetupLadder = {
        kind: `pins`,
        pins: [
            { provider: `claude`, model: `claude-opus-5`, account: `claude-gone` },
            { provider: `claude`, model: `claude-haiku-4-5`, account: `claude-one` },
        ],
    };

    const answer = await asking(fakeServices([]), { ladder });

    expect(answer.choice).toEqual({ provider: `claude`, model: `claude-haiku-4-5`, account: `claude-one` });
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(oneShot.mock.calls[0]![0]).toMatchObject({ model: `claude-haiku-4-5`, account: `claude-one` });
});

test("says the job's accounts have gone rather than failing on a model call", async () => {
    ready.mockResolvedValue({ claude: false, gemini: false, codex: false });

    const thrown = await asking(fakeServices([`claude:claude-haiku-4-5`])).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(RoleModelUnsetError);
    expect((thrown as Error).message).toBe(
        `Every model set for this job names an account this sandbox no longer has: set one in Sandbox ▸ Agent ▸ Jobs.`,
    );
    expect(oneShot).not.toHaveBeenCalled();
});

test("a model that just refused is stepped over without being asked again", async () => {
    oneShot.mockRejectedValueOnce(new Error(THROTTLED));
    await asking(fakeServices(CHAIN));
    expect(oneShot).toHaveBeenCalledTimes(2);

    oneShot.mockClear();
    const answer = await asking(fakeServices(CHAIN));

    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(oneShot).toHaveBeenCalledWith(expect.objectContaining({ model: `claude-haiku-4-5` }));
    expect(answer.skipped).toEqual([{ choice: CODEX, reason: expect.stringContaining(THROTTLED) }]);
});

/* 2026-11-19: a spent allowance held its rung two hours in a memo of the ladder's own, beside the refusal ledger the
   sealed request had filed it on. The ledger and the readings are the record now (role-model-quota.ts spentRung): a rung
   whose records show room is asked at once, and one whose records read it spent is stepped over in their words. */
test("a spent allowance leaves no memo: the next ask reads the rung's records instead", async () => {
    oneShot.mockRejectedValueOnce(new Error(SPENT_WORDS.codex));
    const refused = await asking(fakeServices(CHAIN));
    expect(refused.skipped).toEqual([{ choice: CODEX, reason: expect.stringContaining(`hit your usage limit`) }]);

    // Records with room: asked again at once, with no bench of the ladder's own in the way.
    oneShot.mockClear();
    const again = await asking(fakeServices(CHAIN));
    expect(again.choice).toEqual(CODEX);
    expect(again.skipped).toEqual([]);

    // Records reading it spent: stepped over in the records' words, not the refusal's.
    oneShot.mockRejectedValueOnce(new Error(SPENT_WORDS.codex));
    await asking(fakeServices(CHAIN));
    oneShot.mockClear();
    const held = await asking(fakeServices(CHAIN, [`codex`]));
    expect(held.choice).toEqual(CLAUDE);
    expect(held.skipped).toEqual([{ choice: CODEX, reason: expect.stringContaining(`out of allowance`) }]);
});

test("asks it again once the memo has run out: a throttle lifts and nothing announces it", async () => {
    oneShot.mockRejectedValueOnce(new Error(THROTTLED));
    await asking(fakeServices(CHAIN));

    jest.setSystemTime(new Date(clock + PAST_THE_MEMO_MS));
    oneShot.mockClear();
    const answer = await asking(fakeServices(CHAIN));

    expect(answer.choice).toEqual(CODEX);
    expect(answer.skipped).toEqual([]);
});

test("tries the whole chain anyway when every rung is cooling down", async () => {
    oneShot.mockRejectedValue(new Error(THROTTLED));
    await expect(asking(fakeServices(CHAIN))).rejects.toThrow();

    oneShot.mockClear();
    oneShot.mockResolvedValue(`fix: tree truncation`);
    const answer = await asking(fakeServices(CHAIN));

    expect(answer.choice).toEqual(CODEX);
    expect(oneShot).toHaveBeenCalledTimes(1);
});

test("an unusable reply is stepped over and leaves no memo: the same rung is asked again on the next call", async () => {
    oneShot.mockResolvedValueOnce(`[tool_call: glob for pattern '**']`);
    const fellBack = await asking(fakeServices(CHAIN));
    expect(fellBack.choice).toEqual(CLAUDE);
    expect(fellBack.skipped).toEqual([{ choice: CODEX, reason: expect.stringContaining(`tool call`) }]);

    oneShot.mockClear();
    const answer = await asking(fakeServices(CHAIN));

    expect(answer.choice).toEqual(CODEX);
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(answer.skipped).toEqual([]);
});

test("a rung that misses the deadline leaves no memo: the same rung is asked again on the next call", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(clock));
    // The first rung never answers: only the sealed request's own deadline stops it, and its loop then gives up.
    oneShot.mockImplementationOnce(
        (ask) => new Promise<string>((_answer, fail) => ask.stop.addEventListener(`abort`, () => fail(new Error(`stopped`)), { once: true })),
    );
    const first = asking(fakeServices(CHAIN));
    await waitFor(() => expect(oneShot).toHaveBeenCalledTimes(1), SETTLES);
    await advanceTimersByTimeAsync(20_000);
    const fellBack = await first;
    expect(fellBack.choice).toEqual(CLAUDE);
    expect(fellBack.skipped).toEqual([{ choice: CODEX, reason: `the model did not answer within 20s` }]);

    oneShot.mockClear();
    const answer = await asking(fakeServices(CHAIN));

    expect(answer.choice).toEqual(CODEX);
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(answer.skipped).toEqual([]);
});

// Google's Antigravity channel refuses the Claude Code harness's Anthropic identity line and reports it as a spent
// quota, so a Gemini rung must never run that loop.
test.each([
    ["cursor", "composer-2.5", cursorOneShot],
    ["gemini", "gemini-3-flash-lite", geminiOneShot],
    ["codex", "gpt-5.6", oneShot],
])("runs a %s rung on its own runtime alone", async (provider, model, own) => {
    const answer = await asking(fakeServices([`${provider}:${model}`]));

    expect(answer.choice).toEqual({ provider, model });
    expect([oneShot, geminiOneShot, cursorOneShot].filter((loop) => loop.mock.calls.length > 0)).toEqual([own]);
});

test("asks every rung anyway when the quota says the whole chain is spent", async () => {
    const answer = await asking(fakeServices(CHAIN, [`codex`, `claude`]));

    expect(answer.choice).toEqual(CODEX);
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(answer.skipped).toEqual([]);
});

test("tells a listener every beat: asking, the refusal in its own words, and the answer", async () => {
    const beats: string[] = [];
    oneShot.mockRejectedValueOnce(new Error(`usage limit reached`));

    await asking(fakeServices(CHAIN), {
        onProgress: (attempts) => beats.push(attempts.map((attempt) => `${attempt.choice.model}:${attempt.status}`).join(` `)),
    });

    expect(beats).toEqual([
        `gpt-5.6:asking`,
        `gpt-5.6:refused`,
        `gpt-5.6:refused claude-haiku-4-5:asking`,
        `gpt-5.6:refused claude-haiku-4-5:answered`,
    ]);
});

test("a rung skipped on its memo is a beat too, with the remembered reason, and a listener's throw costs the walk nothing", async () => {
    oneShot.mockRejectedValueOnce(new Error(THROTTLED));
    await asking(fakeServices(CHAIN));

    const beats: { model: string; status: string; reason?: string | undefined }[] = [];
    oneShot.mockClear();
    const answer = await asking(fakeServices(CHAIN), {
        onProgress: (attempts) => {
            beats.push(...attempts.slice(beats.length > 0 ? -1 : 0).map((a) => ({ model: a.choice.model, status: a.status, reason: a.reason })));
            throw new Error(`a broken listener`);
        },
    });

    expect(answer.value).toBe(`fix: tree truncation`);
    expect(beats[0]).toEqual({ model: `gpt-5.6`, status: `skipped`, reason: expect.stringContaining(THROTTLED) });
});

// A rung whose declared window cannot hold the ask. Sending it anyway costs a round trip, earns a ten-minute memo and
// comes back as the server's raw 400, so the same job reads as intermittent rather than as mis-sized.

// The fixture above has no endpoints; this adds one that publishes a window, which is the only kind of rung that can
// declare one at all (a native subscription publishes none).
const withEndpoint = (pinned: readonly string[], window: number): Services => {
    const card = { id: `tiny`, kind: `localmodel` as const, config: { model: `x/llama.gguf`, gpu: `off` as const, context: `16384` as const } };
    const base = fakeServices(pinned);
    return unstubbed<Services>(`services`, {
        ...base,
        capabilities: unstubbed<Services[`capabilities`]>(`capabilities`, { list: async () => [card], get: async () => card }),
        endpointModels: unstubbed<Services[`endpointModels`]>(`endpointModels`, {
            models: async () => ({ models: [{ id: `llama`, label: `llama`, contextWindow: window }], default: `llama` }),
        }),
    });
};

test("a rung too small for the ask is stepped over, and the next one answers", async () => {
    const services = withEndpoint([`endpoint/tiny:llama`, `claude:claude-opus-5`], 16_384);
    const big = { ...DRAFT, prompt: `x`.repeat(200_000) };

    const answer = await askRoleModel(services, execution, ROLE, big, signal());

    // The small rung was never asked: no round trip, no memo, no raw 400.
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect(answer.choice.model).toBe(`claude-opus-5`);
    const reason = answer.skipped.find((refusal) => refusal.choice.model === `llama`)?.reason;
    expect(reason).toContain(`16,384`);
    expect(reason).toContain(`Sandbox ▸ Agent ▸ Jobs`);
});

// The other half of the same mechanism: an ask that can size itself is handed the room instead of being refused.
test("an ask that sizes itself is built for the rung's own room and asked", async () => {
    const services = withEndpoint([`endpoint/tiny:llama`], 16_384);
    const rooms: number[] = [];
    const sizing = {
        ...DRAFT,
        prompt: (room: number): string => {
            rooms.push(room);
            return `x`.repeat(Math.min(room, 200_000));
        },
    };

    const answer = await askRoleModel(services, execution, ROLE, sizing, signal());

    expect(answer.choice.model).toBe(`llama`);
    // 16,384 window − 1,000 reply = 15,384 tokens × 4 chars: the whole window bar room to answer, since a one-shot
    // carries no tools.
    expect(rooms).toEqual([15_384 * 4]);
});

test("a hand-off excludes the exhausted provider even when its quota snapshot still says room", async () => {
    const answer = await asking(fakeServices(["claude:claude-haiku-4-5", "gemini:gemini-3-flash-lite"]), { excludeProviders: ["claude"] });
    expect(answer.choice.provider).toBe("gemini");
    expect(oneShot.mock.calls).toEqual([]);
    expect(geminiOneShot.mock.calls).toHaveLength(1);
});

test("the retry pass never reintroduces the provider exhausted by the parent turn", async () => {
    await expect(asking(fakeServices(["claude:claude-haiku-4-5"]), { excludeProviders: ["claude"] }))
        .rejects.toThrow("Every configured model for this job uses an excluded provider: claude.");
    expect(oneShot.mock.calls).toEqual([]);
});
