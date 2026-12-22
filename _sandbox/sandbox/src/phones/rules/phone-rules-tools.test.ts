import type { NeedAsk } from "@intentic/sandbox-contract/schemas/needs";
import { type PhoneRule, PhoneRuleSchema, PhoneRulesConfigSchema, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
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
        phoneRules: {
            list: async (reader) => PHONES.filter((state) => reads(state, reader)),
            get: async (id, reader) => {
                const state = PHONES.find((one) => one.phone === id && reads(one, reader));
                if (state === undefined) {
                    throw new PhoneRulesRefused("missing", `No phone here is called "${id}".`);
                }
                return state;
            },
            signalsOf: async () => ({
                signals: [{ seq: 1, at: Date.UTC(2026, 11, 22), key: "e:1", kind: "notice_matched", label: "Chat", phrase: "secret", title: "Unknown", text: "keep this secret" }],
                next: 5,
            }),
            time: async (id, ask, by) => {
                given.push({ id, ask, by });
                return ask.minutes > 20 ? { outcome: "asked" } : { outcome: "given", until: Date.UTC(2026, 11, 22, 12) };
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
        },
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
    expect((await both.call("list")).text.split("\n").map((line) => line.split(":")[0])).toEqual(["sams", "lees"]);
    const shared = await connected([SAM, PAT]);
    expect((await shared.call("list")).text).toMatch(/^sams: sam@example\.com's phone, managed/);
    expect((await shared.call("list")).text).not.toContain("lees");
    const apart = await connected([SAM, LEE]);
    expect((await apart.call("list")).text).toBe("No phone's rules are this conversation's to see.");
    expect(await apart.call("rules", { phone: "lees" })).toEqual({ text: 'No phone here is called "lees".', failed: true });
    expect((await apart.call("give_time", { phone: "lees", rule: "feed", minutes: 5 })).failed).toBe(true);
    expect((await apart.call("set_rules", { phone: "lees", rules: [], why: "No rules" })).failed).toBe(true);
    expect(apart.asked).toEqual([]);
    expect(apart.given).toEqual([]);
});

test("reads a phone's rules in words, and as the change it would be given back", async () => {
    const { text } = await (await connected([SAM])).call("rules", { phone: "sams" });
    expect(text).toContain("feed: musically: 20 min of unbroken scrolling, then 15 min closed [stop]");
    expect(JSON.parse(text.slice(text.indexOf("[{")))).toEqual([FEED]);
});

test("reads what the phone reported, a notification's words apart from what is said about it", async () => {
    const { text } = await (await connected([SAM])).call("signals", { phone: "sams" });
    expect(text).toBe('[2026-12-22T00:00:00.000Z] notice_matched: A notification from Chat holds "secret"\n  it said: Unknown: keep this secret\nOlder ones: signals with before: 5');
});

test("gives time as an agent whoever it works for, and says when it was not its to give", async () => {
    const { call, given } = await connected([PAT]);
    expect((await call("give_time", { phone: "sams", rule: "feed", minutes: 10 })).text).toBe("Given: feed is lifted until 2026-12-22T12:00:00.000Z.");
    expect((await call("give_time", { phone: "sams", rule: "feed", minutes: 60, why: "Homework" })).text).toContain("was asked");
    expect(given).toMatchObject([{ by: { manages: false, who: "agent" } }, { by: { manages: false, who: "agent" }, ask: { why: "Homework" } }]);
});

test("asks for a change to the rules with why, for whoever manages the phone", async () => {
    const { call, asked } = await connected([SAM]);
    expect((await call("set_rules", { phone: "sams", rules: [{ ...FEED, minutes: 40 }], why: "Longer on weekends" })).text).toBe("Asked: whoever manages the phone answers.");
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
    expect((await sams.call("close_apps", CLOSE)).text).toBe(
        "Closed: closed-1: whatsapp: closed for a while, 2026-12-22T12:05:00.000Z until 2026-12-22T12:35:00.000Z, by an agent (Homework first; instead: Read a chapter). The phone has not connected yet, so nothing is closed until it does.",
    );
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
