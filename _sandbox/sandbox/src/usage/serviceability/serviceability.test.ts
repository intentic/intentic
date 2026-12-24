import type { AccountUsage, ProviderRefusal, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { allowanceGroups, type MeterSpec, preferredAccount } from "@intentic/sandbox-contract/models/plan-pools";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import type { SeatRefusal } from "../../agent/providers/claude/claude-seats.js";
import type { PlanRefusal } from "../refusal-ends.js";
import { allowanceWall, fleetCapacityOf, serviceabilities, serviceability, type ServiceabilityDeps } from "./serviceability.js";

// The one "can this account serve a turn?" answer, fed from every store that holds a fact about it. The ranking cases
// were accountWithHeadroom's, the unnamed pick this replaced; they hold for the rule every picker now shares.

// The suite's clock: a minute before the real one the verdicts are judged at (Date.now()), so a reading taken at T + n is
// still current and a refusal filed at T + n is still on file.
const T = Date.now() - 60_000;
const FIVE_HOURS = 5 * 3_600;
const WEEK = 7 * 86_400;
const MONTH = 30 * 86_400;
// The plan's five-hour window, unless a test says otherwise.
const window = (over: Partial<MeterSpec> = {}): MeterSpec => ({ group: { id: "plan", gates: "all" }, utilization: 42, periodSeconds: FIVE_HOURS, ...over });
const reading = (...meters: MeterSpec[]): AccountUsage => ({ groups: allowanceGroups(meters), measuredAt: T + 2_000 });
const account = (id: string, extra: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: id, connectedAt: 0, ...extra });

const deps = (params: {
    readonly accounts?: readonly OauthAccount[];
    readonly usage?: Record<string, AccountUsage>;
    readonly seats?: Record<string, SeatRefusal>;
    // Every refusal on file, by provider.
    readonly refusals?: Record<string, readonly ProviderRefusal[]>;
    readonly routed?: Partial<TranslatorAccounts>;
    // The accounts a provider's own door lists (Cursor, Devin, the minted providers).
    readonly doors?: Record<string, readonly OauthAccount[]>;
    // The models each provider's plans were refused, by provider.
    readonly offPlan?: Record<string, readonly PlanRefusal[]>;
    // The accounts the ledger's history calls flapping (entitlement-history.ts).
    readonly flapping?: readonly string[];
}): ServiceabilityDeps => ({
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...(params.accounts ?? [])] }),
    claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => params.seats ?? {} }),
    accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => params.usage ?? {} }),
    providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
        onFile: async () => params.refusals ?? {},
        offPlan: async (provider) => params.offPlan?.[provider] ?? [],
        flapping: async () => new Set(params.flapping),
    }),
    providerAccounts: async (provider) => [...(params.doors?.[provider] ?? [])],
    cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
        accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [], ...params.routed }),
    }),
});

const pick = async (services: ServiceabilityDeps, model?: string): Promise<string | undefined> =>
    preferredAccount(await serviceabilities(services, "claude", model === undefined ? undefined : { id: model }))?.id;

test("ranks accounts on the pools the turn's model spends: a spent Opus slice does not bench an account for Haiku", async () => {
    const services = deps({
        accounts: [account("steady"), account("opus-spent")],
        usage: {
            "opus-spent": reading(window({ periodSeconds: WEEK, utilization: 10 }), window({ periodSeconds: WEEK, utilization: 100, gates: { models: ["Opus"] } })),
            steady: reading(window({ periodSeconds: WEEK, utilization: 60 })),
        },
    });
    expect(await pick(services, "claude-haiku-4-5")).toBe("opus-spent");
    expect(await pick(services, "claude-opus-4-6")).toBe("steady");
    // With no model named the question is whether SOME turn can run: the full Opus slice leaves the others its room.
    expect(await pick(services)).toBe("opus-spent");
});

test("prefers the most room, read at an account's WORST pool, not its kindest", async () => {
    const services = deps({
        accounts: [account("busy"), account("free"), account("weekly-spent")],
        usage: { busy: reading(window({ utilization: 92 })), free: reading(window({ utilization: 18 })), "weekly-spent": reading(window({ utilization: 4 }), window({ periodSeconds: WEEK, utilization: 100 })) },
    });
    expect(await pick(services)).toBe("free");
});

test("ranks a never-measured account below a proven one, and a spent one below that, keeping the caller's order between equals", async () => {
    const usage = { proven: reading(window({ utilization: 70 })), capped: reading(window({ utilization: 100 })), twin: reading(window({ utilization: 70 })) };
    expect(await pick(deps({ accounts: [account("unmeasured"), account("proven"), account("capped")], usage }))).toBe("proven");
    expect(await pick(deps({ accounts: [account("capped"), account("unmeasured")], usage }))).toBe("unmeasured");
    expect(await pick(deps({ accounts: [account("proven"), account("twin")], usage }))).toBe("proven");
    expect(await pick(deps({ accounts: [account("twin"), account("proven")], usage }))).toBe("twin");
});

test("a revoked sign-in, a lost seat and a standing entitlement refusal each take an account out of the pick, however idle its meter", async () => {
    const usage = { revoked: reading(window({ utilization: 0 })), seatless: reading(window({ utilization: 1 })), refused: reading(window({ utilization: 2 })), working: reading(window({ utilization: 88 })) };
    const services = deps({
        accounts: [account("revoked", { needsReauth: true }), account("seatless"), account("refused"), account("working")],
        usage,
        seats: { seatless: { at: 1, reason: "Your organization has disabled Claude Code." } },
        refusals: { claude: [{ at: 1, kind: "entitlement", message: "Not entitled.", account: "refused" }] },
    });
    expect(await pick(services)).toBe("working");
    expect(await serviceability(services, "claude", "revoked")).toEqual({ kind: "blocked", fix: "reconnect", reason: "sign-in expired" });
    expect(await serviceability(services, "claude", "seatless")).toEqual({ kind: "blocked", fix: "admin", reason: "Your organization has disabled Claude Code." });
    expect(await serviceability(services, "claude", "refused")).toEqual({ kind: "blocked", fix: "admin", reason: "Not entitled." });
    expect(await serviceability(services, "claude", "missing")).toEqual({ kind: "unknown" });
});

// 2026-10-27/28: an account its organisation switched off, on again for an evening, and off again, read the most room
// each time it served, and took the next turns until it was refused again.
test("an account its organisation keeps switching off is marked on its row, and picked only after its steady equals", async () => {
    const usage = { flapping: reading(window({ utilization: 5 })), steady: reading(window({ utilization: 80 })) };
    const services = deps({ accounts: [account("flapping"), account("steady")], usage, flapping: ["flapping"] });
    expect(await serviceabilities(services, "claude")).toEqual([
        { id: "flapping", state: { kind: "ready", room: 95 }, flapping: true },
        { id: "steady", state: { kind: "ready", room: 20 } },
    ]);
    expect(await pick(services)).toBe("steady");
    // Still ahead of an account nothing has measured, and still the pick where it is the only one with room.
    expect(await pick(deps({ accounts: [account("unmeasured"), account("flapping")], usage, flapping: ["flapping"] }))).toBe("flapping");
    // A history that cannot be read costs the ranking, never the pick.
    const unreadable = { ...services, providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }) };
    expect(await pick(unreadable)).toBe("flapping");
});

// 2026-12-23: filed naming its account, such a refusal no longer hides the model from the others, so the account refused is
// passed over for that model, however much room it has, and is as ready as before for every other one.
test("a model an account's plan was refused takes that account out of the pick for that model alone", async () => {
    const lacks = (of?: string): PlanRefusal => ({ at: T, kind: "plan", message: "not on your plan", model: "claude-opus-5-5", ...(of === undefined ? {} : { account: of }) });
    const usage = { small: reading(window({ utilization: 5 })), full: reading(window({ utilization: 80 })) };
    const accounts = [account("small"), account("full")];
    const services = deps({ accounts, usage, offPlan: { claude: [lacks("small")] } });
    expect(await pick(services, "claude-opus-5-5")).toBe("full");
    expect(await serviceability(services, "claude", "small", { id: "claude-opus-5-5" })).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(await pick(services, "claude-haiku-4-5")).toBe("small");
    expect(await pick(services)).toBe("small");
    expect(await serviceability(services, "claude", "small")).toEqual({ kind: "ready", room: 95 });
    // Naming no account, nothing says whose plan it was: the catalog hides the model (provider-registry.ts), and no account
    // is judged by it.
    expect(await pick(deps({ accounts, usage, offPlan: { claude: [lacks()] } }), "claude-opus-5-5")).toBe("small");
});

test("a ledger whose off-plan refusals cannot be read costs the verdict only those, and says so", async () => {
    const { lines, logger } = recordingLogger();
    const read = deps({ accounts: [account("a")], usage: { a: reading(window({ utilization: 5 })) } });
    const services: ServiceabilityDeps = {
        ...read,
        logger,
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
            onFile: async () => ({}),
            offPlan: async () => {
                throw new Error("unreadable");
            },
            flapping: async () => new Set(),
        }),
    };
    expect(await pick(services, "claude-opus-5-5")).toBe("a");
    expect(lines.map((line) => line["message"])).toContain("serviceability: the models each plan was refused could not be read, judging without them");
});

test("a standing limit refusal reads its account as spent, until a reading with room lands after it", async () => {
    const accounts = [account("refused"), account("other")];
    const refusals = { claude: [{ at: T + 1_000, kind: "limit" as const, message: "Limit reached.", account: "refused" }] };
    const stale = { refused: { ...reading(window({ utilization: 10 })), measuredAt: T + 500 }, other: reading(window({ utilization: 90 })) };
    expect(await pick(deps({ accounts, usage: stale, refusals }))).toBe("other");
    const since = { ...stale, refused: reading(window({ utilization: 10 })) };
    expect(await pick(deps({ accounts, usage: since, refusals }))).toBe("refused");
});

// 2026-10-11 (mellow-gale): the provider's last refusal moved on to whichever account said no next, and an account read at
// 100 by a provider that rounds, only proven spent by its own refusal, read as ready again. Every refusal is on file.
test("an account's own limit refusal holds it spent after another account is refused", async () => {
    const reopensAt = Math.floor(Date.now() / 1000) + 86_400;
    const atTheLine = { ...reading(window({ periodSeconds: WEEK, utilization: 100, rounded: true, resetsAt: reopensAt })), measuredAt: Date.now() };
    const accounts = [account("spent", { usage: atTheLine }), account("roomy", { usage: reading(window({ utilization: 30 })) })];
    const own = { at: Date.now() - 60_000, kind: "limit" as const, message: "Claude usage limit reached.", account: "spent", model: "claude-opus-5-5", resetsAt: reopensAt };
    const services = deps({
        accounts,
        usage: { spent: atTheLine, roomy: reading(window({ utilization: 30 })) },
        // The provider's newest refusal names another account: a revoked token, which says nothing about this pool.
        refusals: { claude: [{ at: Date.now(), kind: "auth", message: "OAuth token revoked.", account: "elsewhere" }, own] },
    });

    expect(await serviceability(services, "claude", "spent")).toEqual({ kind: "spent", reopensAt });
    // The wall a held turn is booked against is that very verdict (2026-10-19, fleet-quill: a pick between two spent
    // accounts re-booked a held turn for "now", reading the polled reading alone).
    expect(await allowanceWall(services, "claude", "spent")).toEqual({ reopensAt });
    expect(await allowanceWall(services, "claude", "roomy")).toBeUndefined();
    expect(await pick(services)).toBe("roomy");
    // Without its own refusal on file, the same reading is at the line: no room, but not proven spent.
    expect(await serviceability(deps({ accounts, usage: { spent: atTheLine } }), "claude", "spent")).toEqual({ kind: "ready", room: 0, renewsAt: reopensAt });
});

test("a routed provider is judged from the translator's credentials, its bench included", async () => {
    const services = deps({
        routed: {
            gemini: [
                { name: "benched", label: "b", cooling: { until: Math.floor(Date.now() / 1000) + 600, reason: "quota" } },
                { name: "projectless", label: "p", cooling: { reason: "no Antigravity project" } },
                { name: "fine", label: "f", usage: reading(window({ utilization: 30 })) },
            ],
        },
    });
    expect((await serviceabilities(services, "gemini")).map((entry) => [entry.id, entry.state.kind])).toEqual([
        ["benched", "blocked"],
        ["projectless", "blocked"],
        ["fine", "ready"],
    ]);
    expect(await serviceability(services, "gemini", "projectless")).toEqual({ kind: "blocked", fix: "reconnect", reason: "no Antigravity project" });
});

// 2026-10-13 (solid-meadow, sunny-fern): the spawn listing read Claude's store and the translator only, so a Cursor or
// Devin model every account had refused stayed "not metered", and Sol children went onto a Codex the picker greyed.
// Every provider's accounts reach the one rule the same way, refusals on file included.
test("a provider that publishes no reading is judged from its door's accounts and the refusals on file", async () => {
    const refused = (id: string) => ({ at: Date.now() - 60_000, kind: "limit" as const, message: "You're out of usage.", account: id, model: "composer-2.5" });
    const services = deps({ doors: { cursor: [account("x"), account("y")] }, refusals: { cursor: [refused("x"), refused("y")] } });
    expect((await fleetCapacityOf(services, "cursor", { id: "composer-2.5" })).kind).toBe("spent");
    expect((await fleetCapacityOf(services, "cursor", { id: "gpt-6" })).kind).toBe("serving");
    // One account still clear of it keeps the model servable, and the placement goes there.
    const one = deps({ doors: { cursor: [account("x"), account("y")] }, refusals: { cursor: [refused("x")] } });
    expect(await fleetCapacityOf(one, "cursor", { id: "composer-2.5" })).toEqual({ kind: "serving", serving: 1, accounts: 2, roomMeasuredAt: undefined });
    expect(preferredAccount(await serviceabilities(one, "cursor", { id: "composer-2.5" }))?.id).toBe("y");
});

// 2026-11-19 (rice-t7kz, hippo-5w4q): two ChatGPT Free sign-ins back from their monthly reset read ready for Sol, which
// only the spent Team one runs, and a held Sol turn was re-timed to now every two minutes.
test("a routed credential whose plan does not include the model is outside that model's fleet", async () => {
    const free = ["gpt-6-luna", "gpt-6.1-terra"];
    const services = deps({
        routed: {
            codex: [
                { name: "free", label: "f", usage: reading(window({ periodSeconds: MONTH, utilization: 0 })), models: free },
                { name: "team", label: "t", usage: reading(window({ utilization: 100, resetsAt: 9_000_000_000 })), models: ["gpt-6.2-sol", ...free] },
            ],
        },
    });
    expect(await serviceability(services, "codex", "free", { id: "gpt-6.2-sol" })).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(await fleetCapacityOf(services, "codex", { id: "gpt-6.2-sol" })).toEqual({ kind: "spent", accounts: 1, reopensAt: 9_000_000_000, pool: undefined });
    expect(await fleetCapacityOf(services, "codex", { id: "gpt-6-luna" })).toMatchObject({ kind: "serving", serving: 1 });
});

test("a routed refusal naming no credential covers them all until one reads with room after it", async () => {
    const services = deps({
        refusals: { codex: [{ at: T + 1_000, kind: "limit", message: "Limit reached.", model: "gpt-6.1-sol" }] },
        routed: { codex: [{ name: "a", label: "a", usage: { ...reading(window({ utilization: 20 })), measuredAt: T + 500 } }] },
    });
    expect(await fleetCapacityOf(services, "codex", { id: "gpt-6.1-sol" })).toMatchObject({ kind: "spent", accounts: 1 });
    const since = deps({
        refusals: { codex: [{ at: T + 1_000, kind: "limit", message: "Limit reached.", model: "gpt-6.1-sol" }] },
        routed: { codex: [{ name: "a", label: "a", usage: reading(window({ utilization: 20 })) }] },
    });
    expect((await fleetCapacityOf(since, "codex", { id: "gpt-6.1-sol" })).kind).toBe("serving");
});

test("a caller that passes the logger gets a line when an account's verdict changes", async () => {
    const { lines, logger } = recordingLogger();
    const accounts = [account("weekly", { label: "rkrohmorath" })];
    await serviceabilities({ ...deps({ accounts, usage: { weekly: reading(window({ periodSeconds: WEEK, utilization: 100 })) } }), logger }, "claude");
    expect(lines).toMatchObject([{ message: "accounts: claude account rkrohmorath unseen → spent", account: "weekly", window: "plan:7d", utilization: 100 }]);
});
