import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { ACCOUNTS_ALL, type AccountReach } from "../../../secrets/credential-reach.js";
import { claudeLimitRefusal, claudeReading } from "../../providers/claude/claude-usage.testing.js";
import type { SeatRefusal } from "../../providers/claude/claude-seats.js";
import { placementAsked, rememberedPlacement } from "./remembered-account.js";

// Where a turn that remembers its conversation's account would run, asked without running one: the account itself, unless
// the turn would be moved off it before it is sent.

const NOW = Date.now();
const IN_AN_HOUR = Math.floor(NOW / 1000) + 3_600;
const MODEL = "claude-opus-5-5";
const OFF = "Your organization has disabled Claude Code.";
const room = (utilization: number): AccountUsage => claudeReading({ five_hour: { utilization, resetsAt: IN_AN_HOUR } }, NOW);
const spent = (account: string): ProviderRefusal => claudeLimitRefusal({ account, resetsAt: IN_AN_HOUR, at: NOW - 60_000, model: MODEL });

interface Records {
    readonly seats?: Record<string, SeatRefusal>;
    readonly usage?: Record<string, AccountUsage>;
    readonly refusals?: readonly ProviderRefusal[];
    readonly list?: () => Promise<OauthAccount[]>;
}
// SAFETY: the rule reads only an account's id, label and marks; the rest of a stored row is the store's own business.
const THREE = [
    { id: "home", label: "home" },
    { id: "spare", label: "spare" },
    { id: "third", label: "third" },
] as OauthAccount[];

const over = ({ seats = {}, usage = {}, refusals = [], list = async () => [...THREE] }: Records) => {
    return {
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => seats }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => usage }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: refusals }) }),
        providerAccounts: async () => [],
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    };
};
const ask = (deps: ReturnType<typeof over>, reach: AccountReach = ACCOUNTS_ALL): Promise<string> => rememberedPlacement(deps, "claude", MODEL, { account: "home", reach });

const SEAT_OFF = { home: { at: 0, reason: OFF } };
const ALL_SPENT: Records = { usage: { home: room(100), spare: room(100), third: room(100) }, refusals: [spent("home"), spent("spare"), spent("third")] };

test.each<[string, Records, string]>([
    ["kept where it can serve, however much roomier another is", { usage: { home: room(80), spare: room(5) } }, "home"],
    ["kept where nothing is known of it", {}, "home"],
    ["moved off an account an organisation switched off", { seats: SEAT_OFF, usage: { spare: room(60), third: room(10) } }, "third"],
    ["moved off a spent allowance", { usage: { home: room(100), spare: room(60), third: room(10) }, refusals: [spent("home")] }, "third"],
    ["switched off, with every other account spent: itself, whose refusal says why", { ...ALL_SPENT, seats: SEAT_OFF }, "home"],
    ["spent, as every other is: itself", ALL_SPENT, "home"],
    ["unreadable accounts: itself", { list: async () => { throw new Error("unreadable"); } }, "home"],
])("%s", async (_name, records, account) => {
    expect(await ask(over(records))).toBe(account);
});

test("a question naming no account is placed afresh, and one naming it asks whether the turn stays there", async () => {
    const deps = over({ usage: { home: room(80), spare: room(5) } });
    const asked = placementAsked({ ...deps, providerCatalogs: unstubbed<Services["providerCatalogs"]>("providerCatalogs", {}) });
    expect(await asked("claude", MODEL)).toBe("spare");
    expect(await asked("claude", MODEL, { remembered: { account: "home", reach: ACCOUNTS_ALL } })).toBe("home");
});

describe("the account it would move to is one the asker may run on", () => {
    const only = (...accounts: readonly string[]): AccountReach => ({ kind: "some", lists: [new Set(accounts.map((id) => `claude:${id}`))], who: ["ada@example.com"] });
    test.each<[string, AccountReach, string]>([
        ["the roomiest is outside their reach: the roomiest inside it", only("home", "spare"), "spare"],
        ["none of the others is inside it: itself", only("nothing"), "home"],
    ])("%s", async (_name, reach, account) => {
        const deps = over({ seats: SEAT_OFF, usage: { spare: room(60), third: room(10) } });
        expect(await ask(deps, reach)).toBe(account);
    });
});
