import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP, type ServiceFacts } from "@intentic/sandbox-contract/models/plan-pools";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { fileProviderRefusalStore, memoryProviderRefusalStore } from "./provider-refusals.js";
import type { AccountRefusalReport, PlanRefusalReport } from "./refusal-ends.js";
import { entitlementRefusalsDocument, fileEntitlementHistory } from "./entitlement-history.js";
import { opt } from "../opt.js";

afterEach(() => {
    jest.useRealTimers();
});

// Path's parent directory doesn't exist yet; the store must create it on write.
const tempStore = () => {
    const path = join(mkdtempSync(join(tmpdir(), "provider-refusals-")), "history", "provider-refusals.json");
    return { store: fileProviderRefusalStore(path), path };
};

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// A second in the past: a refusal stamped "now" reads as filed in the future (and is re-stamped, scoped()) when the
// runner's wall clock steps back between filing and reading, as CI's did by 90 ms (run 41428384869).
const refusal = (over: Partial<ProviderRefusal> = {}): AccountRefusalReport => ({
    at: Date.now() - 1_000,
    kind: "limit",
    message: "You've reached your usage limit for this billing cycle.",
    account: undefined,
    model: undefined,
    ...over,
});
// A reported refusal as the ledger serves it: with the end it was filed with, whatever that is.
const served = (filed: AccountRefusalReport, stamp: Partial<ProviderRefusal> = {}) => ({ ...filed, ...stamp, until: expect.any(Number) });

// 2026-10-11: the provider kept one refusal, last one wins, so another account's refusal erased the one that held a
// rounded 100 spent, and the account read as ready again. 2026-10-09: a routed model's bench was a second copy only the
// picker read. Each refusal is the latest of its kind for its own account and model, whatever is refused after it.
test("keeps every account's and every model's refusal on file, each the latest of its own scope", async () => {
    const { store, path } = tempStore();
    const spent = refusal({ at: Date.now() - 3_000, account: "claude-1", model: "claude-opus-5-5", resetsAt: 1_900_000_000 });
    const later = refusal({ at: Date.now() - 2_000, account: "claude-2" });
    const revoked = refusal({ kind: "auth", message: "OAuth token revoked", account: "claude-2" });
    const sol = refusal({ model: "gpt-6.1-sol", resetsAt: 1_900_000_000 });
    const luna = refusal({ model: "gpt-6-luna", resetsAt: 1_900_000_000 });
    for (const [provider, filed] of [["claude", spent], ["claude", later], ["claude", revoked], ["codex", sol], ["codex", luna]] as const) {
        await store.record(provider, filed);
    }
    const onFile = await fileProviderRefusalStore(path).onFile();
    expect(onFile[`claude`]).toEqual(expect.arrayContaining([spent, later, revoked].map((filed) => served(filed))));
    expect(onFile[`claude`]).toHaveLength(3);
    expect(onFile[`codex`]).toEqual(expect.arrayContaining([sol, luna].map((filed) => served(filed))));
    // The same scope refused again is the same fact restated: the newer one replaces it.
    const again = refusal({ account: "claude-1", model: "claude-opus-5-5", resetsAt: 1_900_003_600 });
    await store.record("claude", again);
    expect((await store.onFile())[`claude`]).toEqual(expect.arrayContaining([again, later, revoked].map((filed) => served(filed))));
    expect((await store.onFile())[`claude`]).toHaveLength(3);
});

// A file an older release wrote kept the provider's last refusal under `provider` and an account's copy under
// `provider:account`: the same refusal twice, read as one.
test("reads an older release's provider slot and account copy of one refusal as that one refusal", async () => {
    const { store, path } = tempStore();
    const spent = { ...refusal({ account: "claude-1", model: "claude-opus-5-5" }), until: Date.now() + DAY };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ claude: spent, "claude:claude-1": spent }));
    expect(await store.onFile()).toEqual({ claude: [spent] });
});

// Scoped to the account it names: another healthy account succeeding must not erase this one's refusal. An unattributed
// refusal (CLIProxyAPI cooling every credential) is the one any success settles.
test("leaves a refusal that names another account alone, and settles one that names nobody", async () => {
    const { store } = tempStore();
    const claude = refusal({ kind: "entitlement", message: "organization has disabled", account: "claude-1" });
    await store.record("claude", claude);
    await store.record("codex", refusal({ message: "all credentials cooling down" }));

    await store.settle("claude", { account: "claude-2", model: undefined });
    await store.settle("claude", { account: undefined, model: undefined });
    await store.settle("gemini", { account: "never-refused", model: undefined });
    await store.settle("codex", { account: "codex-file-3", model: undefined });

    expect(await store.onFile()).toEqual({ claude: [served(claude)] });
    // A turn that finally runs on the account settles it.
    await store.settle("claude", { account: "claude-1", model: "claude-haiku-4-5" });
    expect(await store.onFile()).toEqual({});
});

// 2026-10-17: a title job on Composer settled an Opus refusal two seconds after it was filed. A spent allowance is about
// the model it named; only an answer on that model, or one whose pools cover it, proves it over.
test("a spent allowance is settled by an answer on the model it named, or on one that covers it", async () => {
    const { store } = tempStore();
    await store.record("cursor", refusal({ account: "a", model: "claude-opus-5-5" }));
    await store.settle("cursor", { account: "a", model: "composer-2.5" });
    await store.settle("cursor", { account: "a", model: undefined });
    expect((await store.onFile())[`cursor`]).toHaveLength(1);
    await store.settle("cursor", { account: "a", model: "claude-opus-5-5" });
    expect(await store.onFile()).toEqual({});

    // 2026-10-20 (kind-cove): Codex meters every model from one allowance, so a Luna answer proves Sol's open too.
    await store.record("codex", refusal({ model: "gpt-6.1-sol" }));
    await store.settle("codex", { account: undefined, model: "gpt-6-luna", covers: (model) => model === "gpt-6.1-sol" });
    expect(await store.onFile()).toEqual({});
});

// A request already in flight when the refusal was filed was admitted before the pool ran dry: its answer is no proof the
// pool has room. On 2026-10-19 one sent at 11:39:09 and answered at 11:39:18 settled a "try again at 1:53 PM" filed at
// 11:39:13, and the turns refused on that account next found no instant to be booked for.
test("an answer settles only what was filed before its request went out", async () => {
    const { store } = tempStore();
    const filed = Date.now() - 5_000;
    const reopens = Math.round(Date.now() / 1000) + 7_200;
    await store.record("codex", refusal({ at: filed, model: "gpt-6.1-sol", resetsAt: reopens }));
    await store.settle("codex", { account: undefined, model: "gpt-6.1-sol", askedAt: filed - 4_000 });
    await store.settle("codex", { account: undefined, model: "gpt-6.1-sol", askedAt: filed });
    expect((await store.onFile())[`codex`]).toMatchObject([{ resetsAt: reopens }]);

    await store.settle("codex", { account: undefined, model: "gpt-6.1-sol", askedAt: filed + 1 });
    expect(await store.onFile()).toEqual({});
});

test("a refused account is settled by an answer on any model", async () => {
    const { store } = tempStore();
    await store.record("cursor", refusal({ kind: "entitlement", account: "a", model: "claude-opus-5-5" }));
    await store.settle("cursor", { account: "a", model: "composer-2.5" });
    expect(await store.onFile()).toEqual({});
});

// A disconnected account, a mark taken back by hand, a seat a probe found restored: whatever answered them.
test("drops what a caller picks of a provider's refusals, and answers whether anything was there", async () => {
    const { store } = tempStore();
    await store.record("cursor", refusal({ account: "a", model: "composer-2.5", byHand: true }));
    await store.record("cursor", refusal({ account: "b", model: "composer-2.5" }));
    expect(await store.drop("cursor", (filed) => filed.account === "a")).toBe(true);
    expect(await store.drop("cursor", (filed) => filed.account === "a")).toBe(false);
    expect((await store.onFile())[`cursor`]).toMatchObject([{ account: "b" }]);
});

// 2026-10-20: a spent allowance the provider gave no time for stood past its pool's reset until the next reading landed.
// The ledger files it with that pool's reset, read while the reading still shows the pool, so every verdict ends it there.
test("files a spent allowance that named no instant with the reset of the pool it was refused in", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "provider-refusals-")), "provider-refusals.json");
    const inAnHour = Math.floor(Date.now() / 1000) + 3_600;
    const reading: AccountUsage = {
        measuredAt: Date.now() - 60_000,
        groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 97, resetsAt: inAnHour }]),
    };
    const asked: string[] = [];
    const store = fileProviderRefusalStore(path, {
        accountsOf: async (provider) => {
            asked.push(provider);
            return [{ account: "team.json", usage: reading }];
        },
    });
    const spent = refusal({ model: "gpt-6.1-sol" });
    await store.record("codex", spent);
    expect((await fileProviderRefusalStore(path).onFile())[`codex`]).toEqual([served(spent, { poolResetsAt: inAnHour })]);
    // The provider's own instant is stamped with the pool it is the reset of instead (refusedPoolOf, next test), and a
    // refused sign-in has no pool: it never reads the accounts.
    const stated = refusal({ model: "gpt-6-luna", resetsAt: inAnHour + 60 });
    await store.record("codex", stated);
    await store.record("codex", refusal({ kind: "auth", account: "team.json" }));
    expect(asked).toEqual(["codex", "codex"]);
    expect((await store.onFile())[`codex`]).toEqual(expect.arrayContaining([served(stated, { pool: "plan:5h" })]));
});

// 2026-11-19: which pool a refusal's instant belongs to was worked out again on every judgement, from whatever reading
// each held, and a Codex refusal on one model was pinned on the weekly pool every model spends for four days
// (2026-11-14). The ledger resolves it once, from the refused account's reading as it files the refusal.
test("files a spent allowance that named its instant with the pool that instant is the reset of, or none the reading published", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "provider-refusals-")), "provider-refusals.json");
    const now = Math.floor(Date.now() / 1000);
    const reading: AccountUsage = {
        measuredAt: Date.now() - 60_000,
        groups: allowanceGroups([
            { group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 36, resetsAt: now + 3_600 },
            { group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 604_800, utilization: 30, resetsAt: now + 4 * 86_400 },
        ]),
    };
    const store = fileProviderRefusalStore(path, { accountsOf: async () => [{ account: "team.json", usage: reading }, { account: "free.json" }] });
    const weekly = refusal({ account: "team.json", model: "gpt-6.1-sol", resetsAt: now + 4 * 86_400 + 120 });
    const ownCap = refusal({ account: "team.json", model: "gpt-6.2-sol", resetsAt: now + 2 * 86_400 });
    // Naming no account over two: whose pool it was is unknown, so it is judged on each account's reading as it stands.
    const nameless = refusal({ model: "gpt-6-luna", resetsAt: now + 3_600 });
    // The account it names has no reading to say with.
    const unread = refusal({ account: "free.json", model: "gpt-6-luna", resetsAt: now + 3_600 });
    for (const filed of [weekly, ownCap, nameless, unread]) {
        await store.record("codex", filed);
    }
    expect((await fileProviderRefusalStore(path).onFile())[`codex`]).toEqual([
        served(weekly, { pool: "plan:7d" }),
        served(ownCap, { poolUnpublished: true }),
        served(nameless),
        served(unread),
    ]);
});

// 2026-12-25: Kimi's month ran out while the reading showed only its five hours, whose reset was stamped as the refusal's end.
test("files a spent allowance with the pool its words name, and never another pool's reset", async () => {
    const reading: AccountUsage = {
        measuredAt: Date.now() - 60_000,
        groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 75, resetsAt: Math.floor(Date.now() / 1000) + 3_600 }]),
    };
    const store = memoryProviderRefusalStore({}, { accountsOf: async () => [{ account: "k.json", usage: reading }] });
    const month = refusal({ account: "k.json", model: "kimi-k3.1-pro", message: "You've reached your monthly usage limit for this billing cycle." });
    await store.record("kimi", month);
    expect((await store.onFile())[`kimi`]).toEqual([served(month, { poolPeriodSeconds: 30 * 86_400 })]);
    // Nothing else ends it, so one naming a short pool is believed no longer than that pool runs.
    const short = refusal({ account: "k.json", model: "kimi-k2.6", message: "You've reached your 5-hour usage limit." });
    await store.record("kimi", short);
    expect((await store.onFile())[`kimi`]?.find((filed) => filed.model === "kimi-k2.6")?.until).toBe(short.at + 5 * HOUR);
});

test("files a refusal unstamped when the accounts cannot be read, to stand until a reading answers it", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "provider-refusals-")), "provider-refusals.json");
    const store = fileProviderRefusalStore(path, { accountsOf: async () => { throw new Error("translator down"); } });
    const spent = refusal({ model: "gpt-6.1-sol" });
    await store.record("codex", spent);
    expect((await store.onFile())[`codex`]).toEqual([served(spent)]);
});

// 2026-10-21: filing a spent allowance waits on the accounts (to stamp its pool), and the write then replaced the slot
// whatever it held. Refused twice in one scope, the later refusal (its instant stated, so filed at once then; since
// 2026-11-19 it is stamped too, and the accounts can still answer it sooner) was overwritten by the earlier one landing
// after it, and a turn answered meanwhile found nothing to settle.
test("a refusal filed late never replaces a newer one of its scope, and yields to a turn answered while it was filed", async () => {
    const reading: AccountUsage = {
        measuredAt: Date.now() - 60_000,
        groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 97, resetsAt: Math.floor(Date.now() / 1000) + 3_600 }]),
    };
    // The first read of the accounts waits to be let go, so the refusal stamped first lands last.
    const slowAccounts = () => {
        const { promise, resolve: letGo } = Promise.withResolvers<void>();
        let asked = 0;
        const accountsOf = async (): Promise<readonly ServiceFacts[]> => {
            asked += 1;
            await (asked === 1 ? promise : undefined);
            return [{ account: "a", usage: reading }];
        };
        return { accountsOf, letGo };
    };
    const slow = slowAccounts();
    const store = memoryProviderRefusalStore({}, { accountsOf: slow.accountsOf });
    const older = refusal({ at: Date.now() - 2_000, account: "a", model: "claude-opus-5-5", message: "rate limit" });
    const newer = refusal({ at: Date.now() - 1_000, account: "a", model: "claude-opus-5-5", message: "try again at 1:53 PM", resetsAt: Math.floor(Date.now() / 1000) + 7_200 });
    const late = store.record("claude", older);
    await store.record("claude", newer);
    slow.letGo();
    await late;
    // Its instant two hours out is the reset of no pool the five-hour reading publishes: a pool of its own.
    expect((await store.onFile())[`claude`]).toEqual([served(newer, { poolUnpublished: true })]);

    const stamping = slowAccounts();
    const answered = memoryProviderRefusalStore({}, { accountsOf: stamping.accountsOf });
    const spent = refusal({ at: Date.now() - 1_000, account: "a", model: "claude-opus-5-5" });
    const filing = answered.record("claude", spent);
    await answered.settle("claude", { account: "a", model: "claude-opus-5-5", askedAt: Date.now() });
    stamping.letGo();
    await filing;
    expect(await answered.onFile()).toEqual({});
});

// 2026-10-21: a refusal past its horizon is forgotten on read, and nothing said so (the sweep that announced Cursor's
// went with the ledger it swept): the capacity watch never re-judged at that instant, and every open window kept the
// list last pushed to it.
test("tells every listener each change, one that passes its horizon included, and nothing where nothing changed", async () => {
    jest.useFakeTimers();
    const store = memoryProviderRefusalStore();
    const heard: (readonly ProviderRefusal[])[] = [];
    const unhear = store.onChange((provider, refusals) => provider === "cursor" && heard.push(refusals));
    const spent = refusal({ account: "a", model: "composer-2.5", at: Date.now() - 2 * HOUR + 300 });
    await store.record("cursor", spent);
    await advanceTimersByTimeAsync(700);
    expect(await store.onFile()).toEqual({});
    expect(heard).toEqual([[served(spent)], []]);
    await store.record("cursor", spent);
    await store.settle("cursor", { account: "a", model: "composer-2.5" });
    await store.settle("cursor", { account: "a", model: "composer-2.5" });
    unhear();
    expect(heard).toHaveLength(4);
});

// 2026-10-21: the ledger's boot step filed a routed model's bench that kept no `since` as refused at its `until`, days
// ahead, and only a request sent after a refusal settles it: answered turns left the model spent until that instant.
test("reads a refusal filed in the future as filed before the ledger opened, so an answer since settles it", async () => {
    const until = Date.now() + 3 * DAY;
    const migrated: ProviderRefusal = { at: until, kind: "limit", model: "kimi-k3-256k", message: "Kimi Code usage limit reached", resetsAt: Math.ceil(until / 1000) };
    const store = memoryProviderRefusalStore({ kimi: [migrated] });
    expect((await store.onFile())[`kimi`]).toMatchObject([{ model: "kimi-k3-256k", resetsAt: migrated.resetsAt }]);
    expect((await store.onFile())[`kimi`]?.[0]?.at).toBeLessThanOrEqual(Date.now());
    await store.settle("kimi", { account: undefined, model: "kimi-k3-256k", askedAt: Date.now() });
    expect(await store.onFile()).toEqual({});
});

// 2026-10-27/28: Claude account d8561075… was switched off at 08:44, served from 21:17 (which settled the refusal), and
// was switched off again at 08:48 the next day. The ledger forgot the first the moment the account served; the history
// beside it remembers both, across a restart, and a pick ranks the account behind its steady equals for the week.
test("an account switched off twice in a week is flapping even once it serves again, and one switch-off is counted once", async () => {
    const root = mkdtempSync(join(tmpdir(), "provider-refusals-"));
    const history = join(root, entitlementRefusalsDocument.path);
    const store = fileProviderRefusalStore(join(root, "provider-refusals.json"), { history: fileEntitlementHistory(history) });
    const offAt = Date.now() - DAY / 2;
    const said = "Your organization has disabled Claude subscription access for Claude Code.";
    const off = (at: number, model?: string): AccountRefusalReport => refusal({ at, kind: "entitlement", message: said, account: "d8561075", ...opt("model", model) });

    await store.record("claude", off(offAt, "claude-opus-5-5"));
    // The next turn refused, and a probe re-testing the seat, while the first still stands: the same switch-off.
    await store.record("claude", off(offAt + 60_000, "claude-sonnet-5"));
    await store.record("claude", off(offAt + 120_000));
    // A refusal naming no account, or of another kind, switches no account off.
    await store.record("claude", refusal({ kind: "entitlement", at: offAt + 180_000 }));
    await store.record("claude", refusal({ at: offAt + 240_000, account: "other" }));
    expect(await store.flapping("claude")).toEqual(new Set());

    await store.settle("claude", { account: "d8561075", model: "claude-opus-5-5", askedAt: offAt + DAY / 4 });
    await store.record("claude", off(Date.now() - 60_000, "claude-opus-5-5"));
    await store.settle("claude", { account: "d8561075", model: "claude-opus-5-5", askedAt: Date.now() });
    expect(await store.onFile()).toEqual({ claude: [expect.objectContaining({ account: "other" })] });
    expect(await fileEntitlementHistory(history).flapping("claude")).toEqual(new Set(["d8561075"]));
    expect(await store.flapping("cursor")).toEqual(new Set());
    // A week after the first switch-off, one is left: steady again.
    expect(await fileEntitlementHistory(history).flapping("claude", offAt + 7 * DAY + 1)).toEqual(new Set());
});

// 2026-12-23: how long a refusal was believed was worked out again on every read, from its kind, its marks and even its
// words, so nothing on file said what would end it and a changed rule moved the end of what was filed before it. Written
// on it as it is filed, in the durations each kind has always had.
test("files each refusal with the instant it ends", async () => {
    const at = Date.now() - 1_000;
    const inTwentyDays = Math.ceil((at + 20 * DAY) / 1000);
    const cases: [string, Partial<ProviderRefusal>, number][] = [
        // A window a reading measures: the longest cycle one runs, or the reset the provider named further out.
        ["claude", {}, at + 7 * DAY],
        ["claude", { resetsAt: Math.ceil((at + HOUR) / 1000) }, at + 7 * DAY],
        ["claude", { resetsAt: inTwentyDays }, inTwentyDays * 1000],
        ["claude", { kind: "auth" }, at + 7 * DAY],
        // A person switches these back on, not a window.
        ["claude", { kind: "entitlement" }, at + DAY],
        ["cursor", { byHand: true }, at + DAY],
        // Nothing reads these back, unless their words say how long the pool runs.
        ["cursor", {}, at + 2 * HOUR],
        ["codex", { unmetered: true }, at + 2 * HOUR],
        ["codex", { unmetered: true, resetsAt: inTwentyDays }, inTwentyDays * 1000],
        ["devin", { message: "Your weekly usage quota has been exhausted." }, at + 7 * DAY],
        ["devin", { message: "Your daily usage quota has been exhausted." }, at + DAY],
        // Grok publishes its paid plans' usage, but not a free account's daily cap.
        ["grok", { unmetered: true, message: "You've used all the included free usage. Usage resets over a rolling 24-hour window" }, at + DAY],
    ];
    for (const [provider, over, ends] of cases) {
        const { store } = tempStore();
        await store.record(provider, refusal({ at, ...over }));
        expect((await store.onFile())[provider]?.[0]?.until, `${provider} ${JSON.stringify(over)}`).toBe(ends);
    }
});

// What is on file is what every read goes by: an end some other rule gave it stands, longer or shorter than today's.
test("believes a refusal until the end written on it, whatever today's rule would give it", async () => {
    const { store, path } = tempStore();
    const message = "You're out of usage.";
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
        path,
        JSON.stringify({
            // Today's rule gives an unread allowance two hours: filed three days ago with a week, it stands.
            "cursor:limit:long:": { at: Date.now() - 3 * DAY, kind: "limit", message, account: "long", until: Date.now() + 4 * DAY },
            // And gives an account refused outright a day: filed a minute ago with half of one, it is over.
            "cursor:entitlement:short:": { at: Date.now() - 60_000, kind: "entitlement", message, account: "short", until: Date.now() - 30_000 },
        }),
    );
    expect((await store.onFile())["cursor"]).toMatchObject([{ account: "long" }]);
    // The switch-off is judged by it too: the one on file is over, so this is a second one, not the first refused again.
    await store.record("cursor", refusal({ kind: "entitlement", account: "short" }));
    expect((await store.switchOffs("cursor"))["short"]).toHaveLength(1);
});

// The boot step (refusal-ends-step.ts) dates what older builds filed, so one still without an end came from neither it nor
// this ledger, and nothing would ever end it: over at once, at the cost of one more refused turn, never held for good.
test("forgets a refusal on file that says no end, and files the next one over it", async () => {
    const { store, path } = tempStore();
    mkdirSync(dirname(path), { recursive: true });
    const undated = { at: Date.now() - 1_000, kind: "entitlement", message: "[role_forbidden]", account: "a" };
    writeFileSync(path, JSON.stringify({ "cursor:entitlement:a:": undated, "kimi:plan::kimi-k3": { ...undated, kind: "plan", account: undefined, model: "kimi-k3" } }));
    expect(await store.onFile()).toEqual({});
    expect(await store.offPlan("kimi")).toEqual([]);
    await store.record("cursor", refusal({ kind: "entitlement", account: "a", at: Date.now() - 500 }));
    expect((await store.onFile())["cursor"]).toMatchObject([{ account: "a", until: expect.any(Number) }]);
});

/* A MODEL THE PLAN LACKS, on this ledger since 2026-12-23. Until then it was a file of its own keyed by provider and
   model (model-refusals.json), so one account's plan hid the model for every account of the provider for a day. */
const LACKED = "Your current subscription does not have access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.";
const lacks = (model: string, over: Partial<Omit<PlanRefusalReport, "kind" | "model">> = {}): PlanRefusalReport => ({
    at: Date.now() - 1_000,
    kind: "plan",
    message: LACKED,
    account: undefined,
    ...over,
    model,
});

// Persisted since one turn's evidence must hide the row for every session after it, including tomorrow's daemon.
test("a model a plan was refused is on file for its own provider and account for a day, across a fresh store", async () => {
    const { store, path } = tempStore();
    const at = Date.now() - 1_000;
    await store.record("kimi", lacks("kimi-k2.7-code-highspeed", { at, account: "a" }));
    await store.record("kimi", lacks("kimi-k2.7-code-highspeed", { at, account: "b" }));
    await store.record("kimi", lacks("kimi-k3", { at: at - DAY }));
    await store.record("codex", lacks("gpt-6.2-sol"));
    const again = fileProviderRefusalStore(path);
    expect(await again.offPlan("kimi")).toEqual(
        ["a", "b"].map((account) => ({ at, kind: "plan", message: LACKED, account, model: "kimi-k2.7-code-highspeed", until: at + DAY })),
    );
    expect((await again.offPlan("codex")).map(({ model }) => model)).toEqual(["gpt-6.2-sol"]);
    expect(await again.offPlan("claude")).toEqual([]);
});

// Every verdict on an account is judged on `onFile` and the wire carries it, and a window from before this kind judged an
// account by its newest standing refusal, whichever kind it was.
test("a model a plan lacks is never among the refusals an account is judged by, or told to a listener as one", async () => {
    const { store } = tempStore();
    const heard: (readonly ProviderRefusal[])[] = [];
    const unhear = store.onChange((provider, refusals) => provider === "claude" && heard.push(refusals));
    const revoked = refusal({ kind: "auth", account: "a" });
    await store.record("claude", revoked);
    await store.record("claude", lacks("claude-opus-5-5", { account: "a" }));
    unhear();
    expect(await store.onFile()).toEqual({ claude: [served(revoked)] });
    expect(heard).toEqual([[served(revoked)], [served(revoked)]]);
    expect(await store.switchOffs("claude")).toEqual({});
});

test("a model a plan lacks is settled by a turn that very model answered on that account, and by no other", async () => {
    const { store } = tempStore();
    await store.record("cursor", lacks("claude-opus-5-5", { account: "a" }));
    await store.settle("cursor", { account: "b", model: "claude-opus-5-5" });
    await store.settle("cursor", { account: "a", model: undefined });
    // An answer that proves every pool open says nothing of what the plan includes.
    await store.settle("cursor", { account: "a", model: "composer-2.5", covers: () => true });
    expect(await store.offPlan("cursor")).toHaveLength(1);
    await store.settle("cursor", { account: "a", model: "claude-opus-5-5" });
    expect(await store.offPlan("cursor")).toEqual([]);
    // Naming no account, any that ran it proves some plan has it.
    await store.record("cursor", lacks("claude-opus-5-5"));
    await store.settle("cursor", { account: "b", model: "claude-opus-5-5" });
    expect(await store.offPlan("cursor")).toEqual([]);
});

// 2026-12-17: an upgraded plan's model stayed off the picker for the rest of the day the refusal was filed.
test("a press lets go every model a plan was refused before it, names the ones that still stood, and touches nothing else", async () => {
    const { store } = tempStore();
    const pressed = Date.now() - 10_000;
    const spent = refusal({ account: "a", at: pressed - HOUR });
    await store.record("kimi", spent);
    await store.record("kimi", lacks("stale", { at: pressed - 25 * HOUR }));
    await store.record("kimi", lacks("kimi-k3", { at: pressed - HOUR }));
    await store.record("codex", lacks("gpt-6.2-sol", { at: pressed - HOUR, account: "free.json" }));
    // Filed after the press: the answer to a turn the press did not see, which stands.
    await store.record("kimi", lacks("after", { at: pressed + 1 }));

    expect([...(await store.forgetOffPlan(pressed))].sort()).toEqual(["codex:free.json:gpt-6.2-sol", "kimi:kimi-k3"]);
    expect((await store.offPlan("kimi")).map(({ model }) => model)).toEqual(["after"]);
    expect(await store.offPlan("codex")).toEqual([]);
    expect(await store.onFile()).toEqual({ kimi: [served(spent)] });
    expect(await store.forgetOffPlan(pressed)).toEqual([]);
});
