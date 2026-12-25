import type { NeedAsk } from "@intentic/sandbox-contract/schemas/needs";
import { type PhoneRule, PhoneRuleSchema, PhoneRulesConfigSchema, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { sdkServerDoor } from "../../runtimes/daemon-tools/sdk-door.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneReader } from "./phone-rules.js";
import { createPhonesServer, type PhoneToolDeps } from "./phone-rules-tools.js";

// The `phones` tools: an agent sees the phones everybody it works for may see, gives time only as an agent, and has any
// other change carried to whoever manages the phone.

const FEED: PhoneRule = PhoneRuleSchema.parse({ id: "feed", kind: "streak", apps: { only: ["com.zhiliaoapp.musically"] }, minutes: 20 });
const stateOf = (phone: string, user: string): PhoneRulesState => ({
    phone,
    config: PhoneRulesConfigSchema.parse({ user, managed: true, rules: [FEED], agent: { minutesPerDay: 30, tighten: false } }),
    organisation: [],
    exceptions: [],
    closures: [],
    asks: [],
    revision: 2,
    givenToday: 10,
    manages: false,
});
const PHONES = [stateOf("sams", "sam@example.com"), stateOf("lees", "lee@example.com")];
const SAM: PhoneReader = { manages: false, email: "sam@example.com" };
const LEE: PhoneReader = { manages: false, email: "lee@example.com" };
const PAT: PhoneReader = { manages: true, email: "pat@example.com" };

const reads = (state: PhoneRulesState, reader: PhoneReader): boolean => reader.manages || state.config.user === reader.email;

const connected = async (readers: readonly PhoneReader[]) => {
    const asked: { readonly ask: NeedAsk; readonly why: string }[] = [];
    const given: unknown[] = [];
    const closed: unknown[] = [];
    const deps: PhoneToolDeps = {
        phoneRules: unstubbed<PhoneToolDeps["phoneRules"]>("phoneRules", {
            list: async (reader) => PHONES.filter((state) => reads(state, reader)),
            get: async (id, reader) => {
                const state = PHONES.find((one) => one.phone === id && reads(one, reader));
                if (state === undefined) {
                    throw new PhoneRulesRefused("missing", `No phone here is called "${id}".`);
                }
                return state;
            },
            time: async (id, ask, by) => {
                given.push({ id, ask, by });
                return { outcome: "asked" };
            },
            close: async (id, { after, minutes, ...ask }, by) => {
                closed.push({ id, by });
                const from = Date.UTC(2026, 11, 22, 12, after);
                return {
                    state: stateOf(id, "sam@example.com"),
                    closure: { ...ask, id: "closed-1", from, until: from + minutes * 60_000, by: by.manages ? "manager" : "agent" },
                };
            },
            open: async (id, closure, by) => {
                closed.push({ id, closure, by });
                return stateOf(id, "sam@example.com");
            },
        }),
        readers: async () => readers,
        raise: async (ask, why) => {
            asked.push({ ask, why });
            return { state: "open", message: "Asked: whoever manages the phone answers." };
        },
    };
    const door = sdkServerDoor(createPhonesServer(deps));
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ readonly text: string; readonly failed: boolean }> => {
        const answer = (await door.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, undefined)) as {
            readonly result: { readonly content: readonly { readonly text: string }[]; readonly isError?: boolean };
        };
        return { text: answer.result.content[0]?.text ?? "", failed: answer.result.isError === true };
    };
    return { call, asked, given, closed };
};

test("lists the phones every person here may see, and no other is a phone at all", async () => {
    const both = await connected([PAT]);
    expect((await both.call("list")).text).toMatch(/^sams: .*\nlees: /u);
    const shared = await connected([SAM, PAT]);
    expect((await shared.call("list")).text).toMatch(/^sams: [^\n]*$/u);
    const apart = await connected([SAM, LEE]);
    expect((await apart.call("list")).text).not.toMatch(/sams|lees/u);
    expect((await apart.call("rules", { phone: "lees" })).failed).toBe(true);
    expect((await apart.call("give_time", { phone: "lees", rule: "feed", minutes: 5 })).failed).toBe(true);
    expect((await apart.call("set_rules", { phone: "lees", rules: [], why: "No rules" })).failed).toBe(true);
    expect(apart.asked).toEqual([]);
    expect(apart.given).toEqual([]);
});

test("gives a phone's rules as the change it would be given back", async () => {
    const { text } = await (await connected([SAM])).call("rules", { phone: "sams" });
    expect(JSON.parse(text.slice(text.indexOf("[{")))).toEqual([FEED]);
});

test("gives time as an agent, whoever it works for", async () => {
    const { call, given } = await connected([PAT]);
    await call("give_time", { phone: "sams", rule: "feed", minutes: 60, why: "Homework" });
    expect(given).toMatchObject([{ by: { manages: false, who: "agent" }, ask: { why: "Homework" } }]);
});

test("asks for a change to the rules with why, for whoever manages the phone", async () => {
    const { call, asked } = await connected([SAM]);
    await call("set_rules", { phone: "sams", rules: [{ ...FEED, minutes: 40 }], why: "Longer on weekends" });
    expect(asked).toEqual([{ ask: { kind: "phone-rules", phone: "sams", rules: [{ ...FEED, minutes: 40 } as PhoneRule] }, why: "Longer on weekends" }]);
});

const CLOSE = {
    phone: "sams",
    apps: { only: ["com.whatsapp"] },
    after: 5,
    minutes: 30,
    why: "Homework first",
    instead: { label: "Read a chapter", url: "https://example.com/book" },
};

test("closes apps for a while, as the manager's only in a conversation that works for nobody else", async () => {
    const sams = await connected([SAM, PAT]);
    await sams.call("close_apps", CLOSE);
    const pats = await connected([PAT]);
    await pats.call("close_apps", CLOSE);
    const automation = await connected([{ manages: true }]);
    await automation.call("close_apps", CLOSE);
    expect([...sams.closed, ...pats.closed, ...automation.closed]).toEqual([
        { id: "sams", by: { manages: false } },
        { id: "sams", by: { manages: true } },
        { id: "sams", by: { manages: true } },
    ]);
    expect((await (await connected([LEE])).call("close_apps", CLOSE)).failed).toBe(true);
});

test("opens them early as a manager only where one is in the conversation, not in work of theirs that reads what the phone was sent", async () => {
    const pats = await connected([PAT]);
    await pats.call("open_apps", { phone: "sams", closure: "closed-1" });
    const automation = await connected([{ manages: true }]);
    await automation.call("open_apps", { phone: "sams", closure: "closed-1" });
    expect([...pats.closed, ...automation.closed]).toMatchObject([{ by: { manages: true } }, { by: { manages: false } }]);
});

test("what to do instead is a web address or an app, never another scheme", async () => {
    const { call, closed } = await connected([PAT]);
    await call("close_apps", { ...CLOSE, instead: { label: "Go", url: "intent://evil" } }).catch(() => undefined);
    expect(closed).toEqual([]);
});
