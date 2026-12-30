import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { withReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { opt } from "../../../opt.js";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { privacySliceFake } from "../../../privacy/privacy-slice.testing.js";
import { tokenOf } from "../../../privacy/tokens.js";
import type { IsolationPlan, TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import { armPlan, type TurnContext } from "../../providers/adapter.js";
import { AgentDomainRefusedError, type AgentExecutionLease } from "../../../workload/agent-execution.js";
import { rootExecution, rootExecutionService } from "../../../workload/agent-execution.testing.js";
import { forgetNamespaceEntry, registerMountEntry } from "../../../workload/namespace-entry.js";
import type { RefusalReport } from "../../../usage/refusal-ends.js";
import { runSealedRequest, runSealedPicture, type SealedPictureAsk } from "./sealed-request.js";

// A helper's request on the turn's own seam: planned by the runtime's arm, run by its loop, read whole by the privacy
// shield, its failures filed by the turn's classifier. The arm and loop are faked here, since each runtime's own suite
// pins how it honours `policy.sealed`; what is under test is the request the runner hands them and how it reads back.

// The national id the shield's own suite masks (privacy-shield.test.ts), written in a diff a helper is asked to describe.
const PESEL = "44051401458";

type Adapter = ReturnType<Services["adapters"]["for"]>;

const adapterOf = (preflight: Adapter["preflight"]): Adapter => unstubbed<Adapter>("adapter", { runtime: "cursor", sealed: true, preflight });

interface Planned {
    readonly input: RoutedAgentTurn;
    readonly context: TurnContext;
}

const KEY = { kind: "cursor-key", apiKey: "key" } as const;

// One arm: records what it was asked to plan, and answers with the frames its loop would send.
const arm = (frames: (planned: Planned) => AsyncGenerator<AgentEvent>, refusal?: string) => {
    const planned: Planned[] = [];
    const adapter = adapterOf(async (_deps, input, context) => {
            planned.push({ input, context });
            if (refusal !== undefined) {
                return { ok: false, message: refusal };
            }
            return { ok: true, request: { ...context.base, credential: KEY }, account: "cursor-one", run: () => frames({ input, context }) };
        });
    return { adapter, planned };
};

const services = (adapter: Adapter, policy: Parameters<typeof privacySliceFake>[0] = {}) => {
    const privacy = privacySliceFake(policy);
    // `onFile` answers when a refusal naming no instant reopens (limit-reset.ts standingReopensAt): nothing stands here.
    const refusals = {
        record: jest.fn(async (_provider: string, _refusal: RefusalReport) => {}),
        settle: jest.fn(async () => {}),
        onFile: async () => ({}),
    };
    const fake = unstubbed<Services>("services", {
        privacyShield: privacy.privacyShield,
        adapters: { for: () => adapter, all: [adapter] },
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        cards: unstubbed<Services["cards"]>("cards", {}),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", refusals),
        headroom: unstubbed<Services["headroom"]>("headroom", { refresh: async () => undefined, read: async () => ({}) }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { clear: async () => {} }),
        // What a spent allowance naming no instant is timed by (limit-reset.ts): no reading is on file here.
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
    });
    return { fake, refusals, ledger: privacy.privacyLedger };
};

// Every request runs under an issued execution context (workload/agent-execution.ts), here the workspace's own view.
let lease: AgentExecutionLease;
beforeEach(() => {
    lease = rootExecution({ localCwd: WORKSPACE_ROOT });
});
afterEach(() => {
    lease.release();
});

const ask = (fields: Partial<SealedPictureAsk> = {}): SealedPictureAsk => ({
    execution: lease.context,
    provider: "cursor",
    harness: "claude-code",
    model: "composer-2.5",
    prompt: "Write a commit subject for this diff.",
    signal: new AbortController().signal,
    ...fields,
});

async function* saying(...texts: string[]): AsyncGenerator<AgentEvent> {
    yield { kind: "session", sessionId: "s-1" };
    for (const text of texts) {
        yield { kind: "delta", text };
    }
    yield { kind: "done" };
}

test("answers past a warning its loop went on from, and files no refusal for it", async () => {
    const { adapter } = arm(async function* () {
        yield { kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." };
        yield* saying("fix: tighten the tree truncation");
    });
    const { fake, refusals } = services(adapter);
    await expect(runSealedRequest(fake, ask())).resolves.toBe("fix: tighten the tree truncation");
    expect(refusals.record).not.toHaveBeenCalled();
});

test("plans a sealed request on the runtime's own arm and answers with what its loop said", async () => {
    const { adapter, planned } = arm(async function* () {
        yield* saying("fix: tighten ", "the tree truncation\n");
    });
    const { fake, refusals } = services(adapter);

    await expect(runSealedRequest(fake, ask({ conversationId: "vivid-rowan-moks", effort: "low" }))).resolves.toBe("fix: tighten the tree truncation");

    const [first] = planned;
    if (first === undefined) {
        throw new Error("nothing was planned");
    }
    const { input, context } = first;
    expect(input).toEqual({
        prompt: "Write a commit subject for this diff.",
        agent: "cursor",
        harness: "claude-code",
        model: "composer-2.5",
        effort: "low",
        conversationId: "vivid-rowan-moks",
    });
    expect(context.base.execution).toBe(lease.context);
    expect(context.base.policy).toEqual({ sealed: true });
    expect(context.base.tools).toEqual({});
    expect(context.base.spec).toEqual({
        prompt: "Write a commit subject for this diff.",
        cwd: WORKSPACE_ROOT,
        model: "composer-2.5",
        effort: "low",
        systemPromptMode: "custom",
        systemPrompt: expect.any(String),
        // The runtime's own cap, a backstop just past the 20s deadline rather than its 30-minute turn default.
        turnCapMs: 22_000,
    });
    expect(context.attachmentPaths).toEqual([]);
    // Its words on the wire settle what Cursor last refused on that account for the model it ran on, as a turn's do, and
    // only what was filed before the request went out.
    await waitFor(
        () => expect(refusals.settle).toHaveBeenCalledWith("cursor", expect.objectContaining({ account: "cursor-one", model: "composer-2.5", askedAt: expect.any(Number) })),
        SETTLES,
    );
});

// A helper job pinned to an endpoint model is held to what the endpoint's Reasoning field declares for it, the way a
// turn is, but leaves out an effort the model would not take rather than failing over it.
test.each([
    ["an effort off the model's declared list is left out", `{"allowedEfforts": ["low"]}`, "max", undefined],
    ["omit sends no effort", `{"mode": "omit"}`, "low", undefined],
    ["none pinned sends the profile's default", `{"allowedEfforts": ["low", "high"], "defaultEffort": "high"}`, undefined, "high"],
    ["an unprofiled endpoint drops a value no loop says", undefined, "27b", undefined],
])("a helper on an endpoint: %s", async (_case, reasoning, effort, sent) => {
    const { adapter, planned } = arm(async function* () {
        yield* saying("fix: tidy");
    });
    const config = { baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai" as const, ...opt("reasoning", reasoning) };
    const fake: Services = {
        ...services(adapter).fake,
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { get: async () => ({ id: "lab", kind: "endpoint", config }) }),
        endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", {
            models: async (_id, served) => ({ models: withReasoning([{ id: "gpt-oss:20b", label: "gpt-oss 20B" }], served.reasoning), default: "gpt-oss:20b" }),
        }),
    };
    await runSealedRequest(fake, ask({ provider: "endpoint/lab", model: "gpt-oss:20b", ...opt("effort", effort) }));
    expect(planned[0]?.input.effort).toBe(sent);
    expect(planned[0]?.context.base.spec.effort).toBe(sent);
});

test.each(["released", "forged"] as const)("a %s execution context is refused before the shield reads it or any arm plans it", async (kind) => {
    const execution = kind === "forged" ? { mode: "root" as const, cwd: WORKSPACE_ROOT } : lease.context;
    if (kind === "released") {
        lease.release();
    }
    const pending = runSealedRequest(unstubbed<Services>("nothing may be touched", {}), ask({ execution }));
    await expect(pending).rejects.toBeInstanceOf(AgentDomainRefusedError);
    await expect(pending).rejects.toMatchObject({ code: "agent-domain-refused", message: "Agent execution context is not registered or has been released." });
});

// The authority withdrawn, or the caller gone, while the shield is still reading the prompt.
test.each([
    ["its context is released", () => lease.release(), { code: "agent-domain-refused" }],
    ["its caller cancels", (caller: AbortController) => caller.abort(), { name: "AbortError" }],
] as const)("nothing is planned when %s during the shield's read", async (_case, meanwhile, refusal) => {
    const caller = new AbortController();
    const { adapter, planned } = arm(async function* () {
        yield* saying("never asked");
    });
    const { fake } = services(adapter);
    const guarded = unstubbed<Services>("services", {
        ...fake,
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", {
            seal: async (request) => {
                meanwhile(caller);
                return { prompt: request.prompt, restore: (text: string) => text };
            },
        }),
    });
    await expect(runSealedRequest(guarded, ask({ signal: caller.signal }))).rejects.toMatchObject(refusal);
    expect(planned).toEqual([]);
});

test("a subagent's words are not the answer", async () => {
    const { adapter } = arm(async function* () {
        yield { kind: "delta", text: "reading the diff", parentToolUseId: "task-1" };
        yield* saying("docs: name the shield's sealed path");
    });
    await expect(runSealedRequest(services(adapter).fake, ask())).resolves.toBe("docs: name the shield's sealed path");
});

// The bug this runner exists to fix: Composer refused for its runtime while nothing in the diff was personal.
test("on a runtime the gateway can't cover, the shield masks what the prompt holds and the answer reads back", async () => {
    const { adapter, planned } = arm(async function* ({ input }) {
        yield* saying(input.prompt.includes(tokenOf("NATIONAL_ID", 1)) ? `test: fixture for ${tokenOf("NATIONAL_ID", 1)}` : "unmasked");
    });
    const { fake, ledger } = services(adapter, { policy: { mode: "on" } });

    await expect(runSealedRequest(fake, ask({ prompt: `diff: add PESEL ${PESEL}` }))).resolves.toBe(`test: fixture for ${PESEL}`);
    expect(planned[0]?.input.prompt).toBe(`diff: add PESEL ${tokenOf("NATIONAL_ID", 1)}`);
    expect(planned[0]?.context.base.spec.prompt).toBe(`diff: add PESEL ${tokenOf("NATIONAL_ID", 1)}`);
    expect(ledger.entries).toEqual([expect.objectContaining({ provider: "cursor", action: "masked", protocol: "sealed", counts: { "national-id": 1 } })]);
});

test("a runtime that does not declare the sealed profile is never handed one", async () => {
    const { adapter, planned } = arm(async function* () {
        yield* saying("never");
    });
    const { sealed: _undeclared, ...unsealed } = adapter;
    await expect(runSealedRequest(services(unsealed).fake, ask())).rejects.toThrow("cursor runs no helper, so there is nothing to ask it one line with.");
    expect(planned).toEqual([]);
});

test("an arm's refusal is the failure, in its own words", async () => {
    const { adapter } = arm(async function* () {
        yield* saying("never");
    }, "Connect your Cursor subscription in Sandbox ▸ Agent to run Cursor.");
    await expect(runSealedRequest(services(adapter).fake, ask())).rejects.toThrow("Connect your Cursor subscription in Sandbox ▸ Agent to run Cursor.");
});

// Filed the way a turn's spent allowance is, so the next request's account choice reads this one out of Composer.
test("a spent allowance is filed by the turn's classifier against its account and model, then thrown as the provider said it", async () => {
    const { adapter } = arm(async function* () {
        yield { kind: "error", code: "rate_limit", message: "You've hit your usage limit for Composer.", resetsAt: 1_900_000_000 };
        yield { kind: "done" };
    });
    const { fake, refusals } = services(adapter);

    await expect(runSealedRequest(fake, ask())).rejects.toThrow("You've hit your usage limit for Composer.");
    // One record, against the account and model, in the provider's own words: what every surface reads.
    expect(refusals.record).toHaveBeenCalledTimes(1);
    expect(refusals.record).toHaveBeenCalledWith(
        "cursor",
        expect.objectContaining({ kind: "limit", account: "cursor-one", model: "composer-2.5", message: "You've hit your usage limit for Composer." }),
    );
    // Nothing was said, so nothing was settled.
    expect(refusals.settle).not.toHaveBeenCalled();
});

test("a retry deferred past a helper's patience ends it; a brief one is waited out", async () => {
    const deferred = arm(async function* () {
        yield { kind: "provider_retry", attempt: 1, maxAttempts: 10, nextAttemptAt: Date.now() + 60_000 };
        yield* saying("too late");
    });
    await expect(runSealedRequest(services(deferred.adapter).fake, ask())).rejects.toThrow(/retry deferred 60s/);

    const brief = arm(async function* () {
        yield { kind: "provider_retry", attempt: 1, maxAttempts: 10, nextAttemptAt: Date.now() + 500 };
        yield* saying("Sandbox freezes · fix");
    });
    await expect(runSealedRequest(services(brief.adapter).fake, ask())).resolves.toBe("Sandbox freezes · fix");
});

test("a loop that ends without a word fails rather than answering empty", async () => {
    const { adapter } = arm(async function* () {
        yield* saying("   ");
    });
    await expect(runSealedRequest(services(adapter).fake, ask())).rejects.toThrow("the model did not answer");
});

test("the caller's cancel stops the loop, and what it threw is not dressed as the deadline", async () => {
    const caller = new AbortController();
    const { adapter } = arm(async function* ({ context }) {
        yield { kind: "session", sessionId: "s-1" };
        caller.abort();
        // The loop runs under the runner's own signal, which the caller's cancel ends.
        expect(context.base.signal.aborted).toBe(true);
        throw new Error("aborted");
    });
    await expect(runSealedRequest(services(adapter).fake, ask({ signal: caller.signal }))).rejects.toThrow(/^aborted$/);
});

// 2026-11-17, the shinobi-society audit: a Devin helper's loop heard its stop and kept waiting on a prompt that never
// settled, so a 20s request ran to the runtime's 30-minute turn cap.
test("a loop that ignores its stop is walked away from shortly after the deadline, which is what is said", async () => {
    const { adapter } = arm(async function* () {
        yield { kind: "session", sessionId: "s-1" };
        await new Promise<never>(() => {});
    });
    jest.useFakeTimers();
    try {
        let outcome: string | undefined;
        void runSealedRequest(services(adapter).fake, ask()).then(
            () => {
                outcome = "resolved";
            },
            (error: unknown) => {
                outcome = error instanceof Error ? error.message : String(error);
            },
        );
        await advanceTimersByTimeAsync(20_000);
        expect(outcome).toBeUndefined();
        await advanceTimersByTimeAsync(2_000);
        expect(outcome).toBe("the model did not answer within 20s");
    } finally {
        jest.useRealTimers();
    }
});

// What a request came to by `ms`: its answer, why it failed, or undefined while it still runs.
const settledBy = async (request: () => Promise<string>, ...ms: readonly number[]): Promise<(string | undefined)[]> => {
    jest.useFakeTimers();
    try {
        let outcome: string | undefined;
        void request().then(
            (answer) => {
                outcome = `answered: ${answer}`;
            },
            (error: unknown) => {
                outcome = error instanceof Error ? error.message : String(error);
            },
        );
        const seen: (string | undefined)[] = [];
        let now = 0;
        for (const at of ms) {
            await advanceTimersByTimeAsync(at - now);
            now = at;
            seen.push(outcome);
        }
        return seen;
    } finally {
        jest.useRealTimers();
    }
};

const writing = (text: string): AgentEvent => ({ kind: "delta", text });

const until = (signal: AbortSignal): Promise<void> => new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

// 2026-12-30: hand-off summaries ended mid-sentence at the deadline and opened the next session as if they were whole.
test("prose the deadline cut off is the deadline's failure, though the runtime closed it on being stopped", async () => {
    for (const closing of [[], [{ kind: "text_end" }]] satisfies AgentEvent[][]) {
        const { adapter } = arm(async function* ({ context }) {
            yield writing("The user asked for a rebuild. Still open: the");
            await until(context.base.signal);
            yield* closing;
        });
        expect(await settledBy(() => runSealedRequest(services(adapter).fake, ask()), 19_900, 22_000)).toEqual([undefined, "the model did not answer within 20s"]);
    }
});

test("prose the runtime had closed is the answer, though its loop never wound down", async () => {
    const { adapter } = arm(async function* () {
        yield writing("fix: tree truncation");
        yield { kind: "text_end" };
        await new Promise<never>(() => {});
    });
    expect(await settledBy(() => runSealedRequest(services(adapter).fake, ask()), 22_000)).toEqual(["answered: fix: tree truncation"]);
});

test("prose begun again after a closed line is cut off like any other", async () => {
    const { adapter } = arm(async function* ({ context }) {
        yield writing("Reading the transcript.");
        yield { kind: "text_end" };
        yield writing(" The user asked for");
        await until(context.base.signal);
    });
    expect(await settledBy(() => runSealedRequest(services(adapter).fake, ask()), 22_000)).toEqual(["the model did not answer within 20s"]);
});

test("a job that names its own budget is given it, and refused by that figure", async () => {
    const taking = (ms: number) =>
        arm(async function* ({ context }) {
            yield writing("The user asked for a rebuild.");
            await Promise.race([until(context.base.signal), new Promise((resolve) => setTimeout(resolve, ms))]);
            yield writing(" It is done.");
        }).adapter;
    const long = ask({ budgetMs: 60_000 });
    expect(await settledBy(() => runSealedRequest(services(taking(45_000)).fake, long), 30_000, 45_000)).toEqual([
        undefined,
        "answered: The user asked for a rebuild. It is done.",
    ]);
    expect(await settledBy(() => runSealedRequest(services(taking(90_000)).fake, long), 59_900, 62_000)).toEqual([undefined, "the model did not answer within 60s"]);
});

// Two Cursor accounts behind one arm that picks the first one the filed limits leave room on, as cursorAccountForTurn
// does; the frames say whether that account still has Composer.
// `said` is the refusal as the account's loop words it: coded by the runtime, or only in the provider's words, as an ACP
// agent's (Devin's) arrives.
const fleet = (spentOn: readonly string[], said: AgentEvent = { kind: "error", code: "rate_limit", message: "429 usage limit reached", resetsAt: 1_900_000_000 }) => {
    const asked: string[] = [];
    const filed = new Set<string>();
    const adapter = adapterOf(async (_deps, _input, context) => {
        const account = ["one", "two"].find((candidate) => !filed.has(candidate)) ?? "one";
        return {
            ok: true,
            request: { ...context.base, credential: KEY },
            account,
            async *run () {
                asked.push(account);
                if (spentOn.includes(account)) {
                    yield said;
                } else {
                    yield* saying("fix: tree truncation");
                }
            },
        };
    });
    const built = services(adapter);
    built.refusals.record.mockImplementation(async (_provider, refusal) => {
        if (refusal.account !== undefined) {
            filed.add(refusal.account);
        }
    });
    return { ...built, asked };
};

// The commit-message bug: the first account is out of Composer, and the allowance on the other went unused.
test("a spent allowance on one account is filed before the arm plans again, and the sibling answers", async () => {
    const { fake, asked } = fleet(["one"]);
    await expect(runSealedRequest(fake, ask())).resolves.toBe("fix: tree truncation");
    expect(asked).toEqual(["one", "two"]);
});

// The 2026-10-29 Devin commit subject: refused for a weekly quota in words alone, never filed, never tried on a sibling.
test("a spent allowance said only in the provider's words is filed and moved off the same way", async () => {
    const { fake, asked, refusals } = fleet(["one"], { kind: "error", message: "Your weekly usage quota has been exhausted. Visit https://app.devin.ai/settings/usage" });
    await expect(runSealedRequest(fake, ask())).resolves.toBe("fix: tree truncation");
    expect(asked).toEqual(["one", "two"]);
    expect(refusals.record).toHaveBeenCalledWith("cursor", expect.objectContaining({ kind: "limit", account: "one" }));
});

test("a fleet entirely out of the model refuses in the vendor's own words, having asked each account once", async () => {
    const { fake, asked } = fleet(["one", "two"]);
    await expect(runSealedRequest(fake, ask())).rejects.toThrow("429 usage limit reached");
    expect(asked).toEqual(["one", "two"]);
});

test("any other refusal is not a reason to plan again", async () => {
    const { adapter, planned } = arm(async function* () {
        yield { kind: "error", message: "Connect your Cursor account again in Sandbox ▸ Agent." };
    });
    await expect(runSealedRequest(services(adapter).fake, ask())).rejects.toThrow("Connect your Cursor account again in Sandbox ▸ Agent.");
    expect(planned).toHaveLength(1);
});

// The arm a real runtime builds: its loop bound through armPlan, so the request it runs is held to the issued context
// (assertAgentExecution) exactly as in production. What the loop was handed is kept for the assertions.
const armed = () => {
    const ran: TurnContext["base"]["spec"][] = [];
    const adapter = adapterOf(async (_deps, _input, context) =>
        armPlan(
            async function* (request) {
                ran.push(request.spec);
                yield* saying("a summary");
            },
            { ...context.base, credential: KEY },
            "cursor-one",
        ),
    );
    return { adapter, ran };
};

const PLAN: IsolationPlan = {
    root: WORKSPACE_ROOT, worktree: `${HISTORY_ROOT}/worktrees/sealed`, mirrors: [], overlays: `${HISTORY_ROOT}/overlays/sealed`, fence: undefined,
};

// Regression (deft-vale-wxkr, 2026-10-16T00:54:51Z, "hand-off: no summary was written"): a hand-off summary or a command
// verdict borrows the execution of a worktree or anchored turn, and its sealed spec carried no isolation, so armPlan
// refused it on the plan identity. It now carries the admitted isolation, which is also what launches its runtime inside
// the turn's namespace (agent.ts runtimeSpawn) rather than beside it.
test.each(["a worktree", "an anchored"] as const)("a sealed request borrowing %s turn's execution runs with that turn's isolation", async (kind) => {
    const service = rootExecutionService();
    const admission = await service.admit();
    const namespace = kind === "an anchored" ? registerMountEntry(62250) : undefined;
    const anchor = namespace === undefined ? undefined : { pid: namespace.pid, cwd: WORKSPACE_ROOT, plan: PLAN, namespace, dispose: () => {} };
    const isolation: TurnPlacement = anchor === undefined ? { plan: PLAN } : { plan: PLAN, anchor };
    const turn = service.acquire(admission, { localCwd: PLAN.worktree, isolation });
    // The hand-off borrows the turn's context (limit-handoff.ts summaryNote); the judge uses the turn's own.
    const borrowed = service.borrow(turn.context);
    try {
        const { adapter, ran } = armed();
        await expect(runSealedRequest(services(adapter).fake, ask({ execution: borrowed.context }))).resolves.toBe("a summary");
        const [spec] = ran;
        expect(spec?.cwd).toBe(turn.context.cwd);
        expect(spec?.isolation?.plan).toBe(PLAN);
        expect(spec?.isolation?.anchor).toBe(anchor);
    } finally {
        borrowed.release();
        turn.release();
        service.close(admission);
        if (namespace !== undefined) { forgetNamespaceEntry(namespace); }
    }
});

// A picture (the `images` tool's) on the same seam: the loop's picture tool on, its references handed over as the turn's
// attachments are, and the answer read off the pictures its loop filed rather than off its prose.
const picture: AgentEvent = { kind: "tool_call_update", id: "ig-1", status: "completed", content: [{ type: "image", path: "imagegen/ig_1.png" }] };

test("a picture answers with what its loop filed, under a deadline long enough for one", async () => {
    const { adapter, planned } = arm(async function* () {
        yield picture;
        yield { kind: "done" };
    });
    const { fake, refusals } = services(adapter);
    const references = [`${WORKSPACE_ROOT}/art/fox-sketch.png`];
    await expect(runSealedPicture(fake, ask({ references }))).resolves.toEqual({ text: "", pictures: ["imagegen/ig_1.png"] });
    const context = planned[0]?.context;
    expect(context?.base.policy).toEqual({ sealed: true, drawing: true });
    expect(context?.attachmentPaths).toEqual(references);
    expect(context?.base.spec.turnCapMs).toBe(5 * 60_000 + 2_000);
    // A picture with no words at all still settles what the account last refused, as an answer does.
    await waitFor(() => expect(refusals.settle).toHaveBeenCalledWith("cursor", expect.objectContaining({ account: "cursor-one" })), SETTLES);
});

test.each<[string, AgentEvent]>([
    ["the model's own words", { kind: "delta", text: "I can't create images of real people." }],
    ["the tool's", { kind: "tool_call_update", id: "ig-1", status: "failed", content: [{ type: "text", text: "I can't create images of real people." }] }],
])("a run that made no picture is refused in %s", async (_whose, said) => {
    const { adapter } = arm(async function* () {
        yield said;
        yield { kind: "done" };
    });
    await expect(runSealedPicture(services(adapter).fake, ask())).rejects.toThrow("no picture was made: I can't create images of real people.");
});
