import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    PLAN_GROUP,
    type ServiceFacts,
    serviceStates,
} from "@intentic/sandbox-contract/models/plan-pools";
import { opt } from "../../../opt.js";
import type { RunOut, RunOuts } from "../../../usage/run-outs.js";
import { beginPulse, endPulse, resetTurnPulses } from "../turn/turn-pulse.js";
import { budgetHeldWords, budgetPlacedWords, budgetWait, forecastWords } from "./budget-words.js";
import { claimBudget, dropClaim, forecastBudget, pickAccount, type PlanAccount, type PlannerDeps, PROBE_PATIENCE_MS, resetBudgetPlanner } from "./budget-planner.js";
import { POOL_ACCOUNT } from "./burn-rates.js";

/* 2026-10-20, 15:45: ten Opus children spawned in four minutes onto two Claude accounts that both read five-hour 84%
   left. Two agents ran on radarsu, the parent on artur. With what the sandbox had learned of a point's cost, the plan
   is to spread them, and to hold what the two cannot give a good start. */

const NOW = Date.parse("2026-10-20T15:45:00Z");
const S = Math.floor(NOW / 1000);
const M = 1_000_000;

const PLAN = { id: PLAN_GROUP, gates: "all" } as const;

const claude = (account: string, fiveHourUsed: number, fiveHourResetH: number, weeklyUsed: number): ServiceFacts => ({
    account,
    label: `${account}@example.com`,
    usage: {
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: 18_000, utilization: fiveHourUsed, resetsAt: S + fiveHourResetH * 3_600, rounded: true },
            { group: PLAN, periodSeconds: 604_800, utilization: weeklyUsed, resetsAt: S + 72 * 3_600, rounded: true },
        ]),
        measuredAt: NOW,
    },
});

const READINGS = [claude("radarsu", 16, 2.7, 55), claude("artur", 16, 3.3, 71)];
const OPUS = "claude-opus-5-5";

// The accounts as the serviceability rule judges them for the plan's model, every one together and with nothing on file
// against them: what serviceability.ts judgedAccounts hands the planner, from facts the test states.
const judged = (readings: readonly ServiceFacts[], model: string = OPUS, at: number = NOW, flapping: readonly string[] = []): PlanAccount[] => {
    const states = serviceStates(readings, [], { id: model }, at);
    return readings.map((facts) => ({
        id: facts.account,
        state: states.get(facts.account) ?? { kind: "unknown" },
        facts,
        ...opt("flapping", flapping.includes(facts.account) ? (true as const) : undefined),
    }));
};

const deps = (): PlannerDeps => ({
    burnRates: {
        ready: async () => {},
        tokensPerPoint: (_provider, _account, id) => (id === "plan:5h" ? 1.1 * M : 9.3 * M),
        modelPace: () => ({ tokensPerHour: 9 * M, childHours: 1.5 }),
        reading: async () => {},
        turnEnded: async () => {},
    },
    runOuts: { read: async () => ({}), record: async () => {} },
});

const running = (conversationId: string, account: string): void =>
    beginPulse({ conversationId, turnId: `t-${conversationId}`, provider: "claude", harness: "native", model: "claude-opus-5-5", account, startedAt: NOW - 5 * 60_000 });

// The plan counts every turn running on the provider, so it starts from the three running here and none another suite
// left behind in this process's pulse registry.
beforeEach(() => {
    resetBudgetPlanner();
    resetTurnPulses();
    running("ci-fix", "radarsu");
    running("noble-sable", "radarsu");
    running("brave-vale", "artur");
});

afterEach(() => {
    for (const id of ["ci-fix", "noble-sable", "brave-vale"]) {
        endPulse(id, `t-${id}`);
    }
});

describe("the fan-out planner", () => {
    it("spreads children claimed at once across both accounts and holds the ones they cannot give a good start", async () => {
        const claims = await Promise.all(
            Array.from({ length: 22 }, (_, index) =>
                claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(READINGS), childId: `sub-${index}`, childrenRunning: index }, () => NOW),
            ),
        );
        const placed = claims.flatMap((claim) => (claim.go ? [claim.account] : []));
        expect(placed).toHaveLength(21);
        expect(placed.filter((account) => account === "radarsu")).toHaveLength(10);
        expect(placed.filter((account) => account === "artur")).toHaveLength(11);
        // The first ten, what was asked for that day, went on both rather than all on one.
        expect(new Set(placed.slice(0, 10)).size).toBe(2);
        const held = claims.find((claim) => !claim.go);
        // Asked again once radarsu's five-hour window reopens, a minute past it.
        expect(held?.go === false ? held.retryAt : undefined).toBe(NOW + 2.7 * 3_600_000 + 60_000);
    });

    it("frees a claim's place when its start fails", async () => {
        for (let index = 0; index < 21; index += 1) {
            await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(READINGS), childId: `sub-${index}`, childrenRunning: index }, () => NOW);
        }
        dropClaim("sub-0");
        expect((await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(READINGS), childId: "sub-21", childrenRunning: 20 }, () => NOW)).go).toBe(true);
    });

    it("counts a turn past its estimate as having half of it to go, not as much as a new child", async () => {
        // Weekly alone binds, 3 usable points: an Opus turn's hour and a half costs 1.45 of them.
        const target = { provider: "claude", model: OPUS, accounts: judged([claude("late", 10, 4, 87)]) } as const;
        beginPulse({ conversationId: "overdue", turnId: "t-overdue", provider: "claude", harness: "native", model: OPUS, account: "late", startedAt: NOW - 4 * 3_600_000 });
        expect((await forecastBudget(deps(), target, NOW))?.projections[0]?.binding?.need).toBeCloseTo((9 * 1.5 + 9 * 0.75) / 9.3, 3);
        endPulse("overdue", "t-overdue");
    });

    it("lets the first child go even where no account carries it, on the one that holds out longest", async () => {
        const full = [claude("radarsu", 90, 4, 55), claude("artur", 80, 4, 71)];
        expect(await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(full), childId: "sub-a", childrenRunning: 0 }, () => NOW)).toMatchObject({ go: true, account: "artur", short: true });
        expect((await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(full), childId: "sub-b", childrenRunning: 1 }, () => NOW)).go).toBe(false);
    });

    it("keeps even a lone child back for a near reset that a measured allowance cannot reach", async () => {
        const input = { provider: "claude", model: OPUS, accounts: judged([claude("solo", 84, 34 / 60, 10)]), childId: "solo", childrenRunning: 0 } as const;
        const planner = deps();
        const burnRates = { ...planner.burnRates, tokensPerPoint: () => 161_810, modelPace: () => ({ tokensPerHour: 5.4 * M, childHours: 1 }) };
        expect(await claimBudget({ ...planner, burnRates }, input, () => NOW)).toMatchObject({ go: false, retryAt: NOW + 35 * 60_000 });
    });

    it("keeps the cost of a long Opus assignment when estimating a short Sonnet assignment", async () => {
        const planner = deps();
        const burnRates = { ...planner.burnRates, modelPace: (_: string, model: string) => ({ tokensPerHour: 9 * M, childHours: model === OPUS ? 1.5 : 0.25 }) };
        // After the owner reserve, 1.5 weekly points fit the Opus turn by itself or several Sonnet turns on their own.
        const target = { provider: "claude", accounts: judged([claude("mix", 10, 4, 88.5)]) } as const;
        const plan = { ...planner, burnRates };
        expect((await claimBudget(plan, { ...target, model: OPUS, childId: "long", childrenRunning: 0 }, () => NOW)).go).toBe(true);
        const short = { ...target, model: "sonnet" };
        expect((await forecastBudget(plan, short, NOW))?.more).toBe(0);
        running("long", "mix");
        expect((await forecastBudget(plan, short, NOW))?.more).toBe(0);
        endPulse("long", "t-long");
        dropClaim("long");
        expect((await forecastBudget(plan, short, NOW))?.more).toBeGreaterThan(1);
    });

    it("limits the recovering account across models for one period after a shared five-hour exhaustion", async () => {
        const planner = deps();
        const last = { at: NOW - 4 * 3_600_000, account: "hit", reopensAt: S - 240, kind: "plan:5h", models: { opus: 2, sonnet: 1 } };
        const plan = {
            ...planner,
            burnRates: { ...planner.burnRates, modelPace: () => ({ tokensPerHour: 5.4 * M, childHours: 0.25 }) },
            runOuts: { ...planner.runOuts, read: async () => ({ "claude:plan:5h": last }) },
        };
        const target = { provider: "claude", accounts: judged([claude("hit", 5, 5, 10)]), model: "sonnet" } as const;
        const forecast = await forecastBudget(plan, target, NOW);
        expect(forecast?.more).toBe(2);
        expect(forecastWords(forecast!, "sonnet")).toContain("up to 2 agents");
        const claims = await Promise.all([OPUS, "sonnet", OPUS].map((model, index) =>
            claimBudget(plan, { ...target, model, childId: `resume-${index}`, childrenRunning: 0 }, () => NOW)));
        expect(claims.map((claim) => claim.go)).toEqual([true, true, false]);
        expect((await forecastBudget(plan, target, NOW))?.more).toBe(0);
        dropClaim("resume-0");
        expect((await forecastBudget(plan, target, NOW))?.more).toBe(1);
        expect((await forecastBudget(plan, { ...target, accounts: judged([claude("other", 5, 5, 10)]) }, NOW))?.more).toBeGreaterThan(2);
        expect((await forecastBudget(plan, target, NOW + 5 * 3_600_000))?.more).toBeGreaterThan(2);
        // A window that lasted most of its five hours was used, not overrun.
        const used = { ...plan, runOuts: { ...plan.runOuts, read: async () => ({ "claude:plan:5h": { ...last, at: (last.reopensAt - 1_800) * 1000, openedAt: (last.reopensAt - 18_000) * 1000 } }) } };
        expect((await forecastBudget(used, target, NOW))?.more).toBeGreaterThan(2);
    });

    it("judges a routed provider's ready accounts as one pool, placing nothing", async () => {
        const codex = [claude("codex-a.json", 50, 2, 10), claude("codex-b.json", 100, 2, 10)];
        const claim = await claimBudget(deps(), { provider: "codex", model: "gpt-6.1-sol", accounts: judged(codex, "gpt-6.1-sol"), childId: "sub-c", childrenRunning: 0 }, () => NOW);
        expect(claim).toMatchObject({ go: true });
        expect(claim.go ? claim.account : "held").toBeUndefined();
    });

    it("forecasts how many more children fit and picks where a moved turn lands", async () => {
        const forecast = await forecastBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(READINGS) }, NOW);
        expect(forecast?.more).toBe(21);
        // A moved turn is asked among the accounts it may land on: the one it leaves is not among them.
        expect(await pickAccount(deps(), { provider: "claude", model: OPUS, accounts: judged(READINGS).filter((account) => account.id !== "artur") })).toBe("radarsu");
    });

    // 2026-11-17: Claude's Ultra plan meters only weekly windows. One account had 70 points left renewing in six days,
    // the other 40 renewing in ten hours; the most-room pick spent the first and let the second's reset unspent.
    it("places a child and a turn naming no account on the allowance that renews first, steady accounts before flapping ones", async () => {
        const weekly = (account: string, used: number, resetH: number, at: number): ServiceFacts => ({
            account,
            usage: {
                groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: used, resetsAt: Math.floor(at / 1000) + resetH * 3_600, rounded: true }]),
                measuredAt: at,
            },
        });
        const ultra = (at: number) => [weekly("later", 30, 144, at), weekly("sooner", 60, 10, at)];
        const claim = await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged(ultra(NOW)), childId: "sub-u", childrenRunning: 0 }, () => NOW);
        expect(claim).toMatchObject({ go: true, account: "sooner" });
        // pickAccount reads the clock itself.
        const at = Date.now();
        expect(await pickAccount(deps(), { provider: "claude", model: OPUS, accounts: judged(ultra(at), OPUS, at) })).toBe("sooner");
        expect(await pickAccount(deps(), { provider: "claude", model: OPUS, accounts: judged(ultra(at), OPUS, at, ["sooner"]) })).toBe("later");
    });

    // 2026-11-08: Google meters Claude and GPT apart from Gemini, and each pool ran out under its own load. A Gemini child
    // is priced by the Gemini pool's run-out, never by how fast the Claude pool went.
    it("prices a window by its own pool's last run-out, never another pool's of the same provider", async () => {
        const pools = (account: string): ServiceFacts => ({
            account,
            usage: {
                groups: allowanceGroups([
                    { group: { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } }, label: "Claude and GPT models", utilization: 20 },
                    { group: { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } }, label: "Gemini models", utilization: 20 },
                ]),
                measuredAt: NOW,
            },
        });
        // The Claude pool went in an hour under ten agents; the Gemini pool lasted a hundred hours under two.
        const claudePool: RunOut = { at: NOW - 3_600_000, openedAt: NOW - 2 * 3_600_000, pool: "Claude and GPT models", kind: GOOGLE_THIRD_PARTY_GROUP, models: { "claude-opus-5-5": 10 } };
        const geminiPool: RunOut = { at: NOW - 60_000, openedAt: NOW - 60_000 - 100 * 3_600_000, pool: "Gemini models", kind: GOOGLE_GEMINI_GROUP, models: { "gemini-3-flash": 2 } };
        const priced = async (runOuts: RunOuts) => {
            // Nothing learned of the pool, so the run-out is what prices it.
            const unlearned = { ...deps().burnRates, tokensPerPoint: () => undefined };
            const forecast = await forecastBudget(
                { ...deps(), burnRates: unlearned, runOuts: { read: async () => runOuts, record: async () => {} } },
                { provider: "gemini", model: "gemini-3-flash", accounts: judged([pools("g1.json")], "gemini-3-flash") },
                NOW,
            );
            return forecast?.plan.accounts[0]?.windows.map((window) => [window.id, window.tokensPerPoint]);
        };
        // A window with no length named prices a point at one per agent hour; the Gemini pool's run-out says half that.
        expect(await priced({ "gemini:3p": claudePool, "gemini:gemini": geminiPool })).toEqual([["gemini", 18 * M]]);
        // Pre-group keys stored before allowance groups still resolve by their mapped group id.
        expect(await priced({ "gemini:google:models:gemini": { ...geminiPool, kind: "google:models:gemini" } })).toEqual([["gemini", 18 * M]]);
        // A file written before 2026-11-08 keeps one record per provider, matched by the pool's name.
        const { kind: _kind, ...unkeyed } = geminiPool;
        expect(await priced({ gemini: unkeyed })).toEqual([["gemini", 18 * M]]);
        expect(await priced({ gemini: claudePool })).toEqual([["gemini", 9 * M]]);
    });
});

/* 2026-12-14, 00:25: four Kimi K3 children went at once onto a five-hour window nothing had measured. Kimi's pool had
   learned no cost per point, so each child was priced by the Claude-calibrated prior, and the four emptied the window in
   ten minutes, every one cut off mid-task. The rule is the one a person keeps: run one, see what share it took, then
   start as many more as that leaves room for. */
describe("measured before multiplied", () => {
    const K3 = "kimi-k3";
    const KIMI_MIN = 60_000;
    const kimi = (fiveHourUsed: number, weeklyUsed: number, at: number = NOW): ServiceFacts => ({
        account: "kimi-a.json",
        usage: {
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 18_000, utilization: fiveHourUsed, resetsAt: S + 4 * 3_600 },
                { group: PLAN, periodSeconds: 604_800, utilization: weeklyUsed, resetsAt: S + 100 * 3_600 },
            ]),
            measuredAt: at,
        },
    });
    // What a K3 child spends (2026-12-14's measured pace), and what the pool's points cost once a reading taught them: one
    // child's half hour is 20 five-hour points.
    const kimiDeps = (learned: boolean): PlannerDeps => ({
        ...deps(),
        burnRates: {
            ...deps().burnRates,
            tokensPerPoint: (provider, account, id) =>
                learned && provider === "kimi" && account === POOL_ACCOUNT ? (id === "plan:5h" ? 470_000 : 1_200_000) : undefined,
            modelPace: () => ({ tokensPerHour: 18.8 * M, childHours: 0.5 }),
        },
    });
    const claimKimi = (dependencies: PlannerDeps, facts: ServiceFacts, childId: string, childrenRunning: number, at: number = NOW) =>
        claimBudget(dependencies, { provider: "kimi", model: K3, accounts: judged([facts], K3, at), childId, childrenRunning }, () => at);
    const probeRunning = (childId: string): void =>
        beginPulse({ conversationId: childId, turnId: `t-${childId}`, provider: "kimi", harness: "native", model: K3, startedAt: NOW });

    afterEach(() => {
        for (const id of ["sub-0", "sub-1"]) {
            endPulse(id, `t-${id}`);
        }
    });

    it("lets one child go to measure a pool nothing has measured, and holds its siblings until a reading teaches the figure", async () => {
        const fresh = kimi(0, 40);
        const claims = [];
        for (let index = 0; index < 4; index += 1) {
            claims.push(await claimKimi(kimiDeps(false), fresh, `sub-${String(index)}`, index));
        }
        expect(claims[0]).toMatchObject({ go: true, probe: true });
        expect(claims.slice(1).map((claim) => claim.go)).toEqual([false, false, false]);
        const held = claims[1];
        if (held === undefined || held.go) {
            throw new Error("the second child should wait");
        }
        // Asked again within a few minutes, by when a reading may have taught the figure.
        expect(held.retryAt).toBe(NOW + 5 * KIMI_MIN);
        expect(budgetHeldWords(held, { provider: "kimi", model: K3 })).toContain("it waits for `sub-0`, the first kimi-k3 child on kimi, to show what one costs of the allowance");
        expect(budgetWait(held)).toEqual({ on: "siblings", ids: ["sub-0"] });
        // A child moved onto it instead is refused, with what to wait for before moving it again.
        expect(budgetHeldWords(held, { provider: "kimi", model: K3 }, true)).toContain("`sub-0`, the first kimi-k3 child on kimi, has not yet shown what one costs of the allowance");
        const first = claims[0];
        expect(first?.go === true ? budgetPlacedWords(first) : undefined).toContain("It goes first: nothing here has measured what a child costs of kimi's allowance yet");

        // The probe ran and the next reading taught the pool's cost: 20 of its points went under it. Two more fit beside it
        // in what is left past the reserve, and the fourth waits for room.
        probeRunning("sub-0");
        const measured = kimi(20, 44, NOW + 10 * KIMI_MIN);
        const after = [];
        for (let index = 1; index < 4; index += 1) {
            after.push(await claimKimi(kimiDeps(true), measured, `sub-${String(index)}`, index, NOW + 10 * KIMI_MIN));
        }
        expect(after.map((claim) => claim.go)).toEqual([true, true, false]);
        expect(after[0]).not.toHaveProperty("probe");
    });

    it("lets the next child measure once the probe ends, or once it ran past its patience with nothing learned", async () => {
        const fresh = kimi(0, 40);
        expect(await claimKimi(kimiDeps(false), fresh, "sub-0", 0)).toMatchObject({ go: true, probe: true });
        expect((await claimKimi(kimiDeps(false), fresh, "sub-1", 1)).go).toBe(false);
        dropClaim("sub-0");
        expect(await claimKimi(kimiDeps(false), fresh, "sub-1", 0)).toMatchObject({ go: true, probe: true });

        // sub-1 runs on, and its window moved too little to read: past the patience a second child goes to measure.
        probeRunning("sub-1");
        expect((await claimKimi(kimiDeps(false), fresh, "sub-2", 1, NOW + PROBE_PATIENCE_MS - KIMI_MIN)).go).toBe(false);
        expect(await claimKimi(kimiDeps(false), fresh, "sub-2", 1, NOW + PROBE_PATIENCE_MS + KIMI_MIN)).toMatchObject({ go: true, probe: true });
    });

    it("says in the listing that the first child goes alone, and then who is measuring", async () => {
        const fresh = kimi(0, 40);
        const before = await forecastBudget(kimiDeps(false), { provider: "kimi", model: K3, accounts: judged([fresh], K3) }, NOW);
        expect(before?.more).toBe(1);
        expect(before === undefined ? `` : forecastWords(before, K3)).toContain("nothing here has measured what a kimi-k3 child costs of this allowance: the first you start goes alone");
        await claimKimi(kimiDeps(false), fresh, "sub-0", 0);
        const during = await forecastBudget(kimiDeps(false), { provider: "kimi", model: K3, accounts: judged([fresh], K3) }, NOW);
        expect(during?.more).toBe(0);
        expect(during === undefined ? `` : forecastWords(during, K3)).toContain("`sub-0` is measuring what a kimi-k3 child costs of it");
    });

    // Kimi's last reading on file was four days old, its only window (the weekly one) past its reset: judged unknown, it
    // read "not metered", and nothing held the fan-out back.
    it("judges a provider whose last reading has closed as one unread pool, measured by one child before the rest", async () => {
        const fourDaysAgo = NOW - 4 * 24 * 3_600_000;
        const lapsed: ServiceFacts = {
            account: "kimi-a.json",
            usage: { groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: 100, resetsAt: S - 3_600 }]), measuredAt: fourDaysAgo },
        };
        const first = await claimKimi(kimiDeps(false), lapsed, "sub-0", 0);
        expect(first).toMatchObject({ go: true, probe: true });
        expect(first.go ? first.account : "held").toBeUndefined();
        expect(first.go ? budgetPlacedWords(first) : undefined).toContain("It goes first: kimi's allowance has no current reading");
        const second = await claimKimi(kimiDeps(false), lapsed, "sub-1", 1);
        expect(second.go).toBe(false);
        const forecast = await forecastBudget(kimiDeps(false), { provider: "kimi", model: K3, accounts: judged([lapsed], K3) }, NOW);
        expect(forecast === undefined ? `` : forecastWords(forecast, K3, NOW)).toContain("kimi has no current reading of its allowance, the last taken about 4 days ago");

        // Claude's accounts are placed one by one, but a pool with no reading stands in for them and places on none.
        const claudeLapsed: ServiceFacts = { ...lapsed, account: "radarsu" };
        const claim = await claimBudget(deps(), { provider: "claude", model: OPUS, accounts: judged([claudeLapsed]), childId: "sub-c", childrenRunning: 0 }, () => NOW);
        expect(claim).toMatchObject({ go: true, probe: true });
        expect(claim.go ? claim.account : "held").toBeUndefined();
    });
});
