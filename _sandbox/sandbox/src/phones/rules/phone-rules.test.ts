import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { MANAGED_PHONE_SWITCHES, OWN_PHONE_SWITCHES, type PhoneFacts, type PhoneScopes } from "@intentic/sandbox-contract/schemas/phone";
import type { PhonePolicy, PhoneRule, PhoneRulesConfig, PhoneRulesFacts, PhoneSignal } from "@intentic/sandbox-contract/schemas/phone-rules";
import { PHONE_CLOSURES_MAX, PHONE_SILENT_AFTER_MS, PhoneRuleSchema, PhoneRulesConfigSchema } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Audience } from "../../push/push-audience.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import { createPhoneRules } from "./phone-rules.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import { memoryPhoneRules, memoryPhoneSignals } from "./phone-rules.testing.js";

// What a phone is held to, over stores and a phone made of memory: who may change it and by how much, what the phone is
// told and when, and what its reports set going here.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 22, 12);
const DAY_START = Date.UTC(2026, 11, 22);

const FEED: PhoneRule = PhoneRuleSchema.parse({ id: "feed", kind: "streak", apps: { only: ["com.zhiliaoapp.musically"] }, minutes: 20, rest: 15 });
const NIGHT: PhoneRule = PhoneRuleSchema.parse({ id: "night", kind: "hours", apps: { except: [] }, from: "22:00", to: "06:00" });
const config = (over: Partial<PhoneRulesConfig> = {}): PhoneRulesConfig => ({ ...PhoneRulesConfigSchema.parse({ user: "sam@example.com", rules: [FEED, NIGHT] }), ...over });

const MANAGER = { manages: true };
const SAM = { manages: false, email: "Sam@Example.com" };

const phoneFacts = (over: Partial<PhoneFacts> = {}): PhoneFacts => ({
    device: "Google Pixel 9",
    android: "16",
    sdk: 36,
    build: "direct",
    paused: false,
    access: { accessibility: true, notifications: true, screenCapture: "consent" },
    folders: [],
    apps: [],
    features: ["rules"],
    ...over,
});

const harness = (over: Partial<PhoneRulesDeps> = {}) => {
    let now = START;
    const told: PhonePolicy[] = [];
    const waiting: PhoneSignal[] = [];
    const pushed: { readonly notification: PushNotification; readonly to: Audience }[] = [];
    const withdrawn: string[] = [];
    const reported: ListenerMessage[] = [];
    const wakes: string[] = [];
    const asked: number[] = [];
    const switched: PhoneScopes[] = [];
    const state: { online: boolean; epoch: string; rules?: PhoneRulesFacts } = { online: true, epoch: "first" };
    const signals = memoryPhoneSignals();
    const rules = createPhoneRules({
        store: memoryPhoneRules(),
        signals,
        phones: async () => ["pixel"],
        client: () =>
            state.online
                ? {
                      setRules: async (policy) => {
                          told.push(policy);
                      },
                      // Asked in an epoch it does not know, a phone answers from its start.
                      signals: async ({ epoch, after }) => {
                          asked.push(after);
                          return { epoch: state.epoch, signals: waiting.filter((signal) => epoch !== state.epoch || signal.seq > after), more: false };
                      },
                      describe: async () => phoneFacts(state.rules === undefined ? {} : { rules: state.rules }),
                  }
                : undefined,
        whenOnline: async () => state.online,
        wake: async (id) => {
            wakes.push(id);
            return true;
        },
        orgPolicy: async () => undefined,
        ownerEmail: async () => "owner@example.com",
        hasAccess: async (email) => email.toLowerCase() === "sam@example.com",
        runsCommands: async () => false,
        switches: async (_id, to) => void switched.push(to),
        dayStart: async () => DAY_START,
        notify: (notification, to) => void pushed.push({ notification, to }),
        withdraw: ({ tag }) => void withdrawn.push(tag),
        report: (message) => void reported.push(message),
        changed: () => undefined,
        logger: { warn: () => undefined, info: () => undefined },
        now: () => now,
        ...over,
    });
    return {
        rules,
        signals,
        told,
        waiting,
        asked,
        pushed,
        withdrawn,
        reported,
        wakes,
        switched,
        state,
        pass: (ms: number): void => {
            now += ms;
        },
        settled: () => new Promise((resolve) => setTimeout(resolve, 0)),
    };
};

const refusal = async (work: Promise<unknown>): Promise<string> => {
    const error = await work.then(
        () => undefined,
        (caught: unknown) => caught,
    );
    return error instanceof PhoneRulesRefused ? error.reason : "not refused";
};

describe("changing the rules", () => {
    test("a save is told to the phone under a number that grows, and one that changes nothing else keeps the exceptions", async () => {
        const { rules, told, settled } = harness();
        await rules.save("pixel", config(), "Pat");
        await settled();
        await rules.save("pixel", config({ rules: [FEED] }), "Pat");
        await settled();
        expect(told.map((policy) => [policy.revision, policy.rules.map((rule) => rule.id)])).toEqual([
            [1, ["feed", "night"]],
            [2, ["feed"]],
        ]);
    });

    test("an edit started before somebody else's is refused, and time given meanwhile refuses nobody's", async () => {
        const { rules } = harness();
        const opened = await rules.save("pixel", config(), "Pat");
        await rules.time("pixel", { rule: "feed", minutes: 10 }, { manages: true, who: "pat@example.com" });
        await rules.save("pixel", config({ rules: [FEED] }), "Pat", opened.revision);
        expect(await refusal(rules.save("pixel", config(), "Pat", opened.revision))).toBe("stale");
    });

    test("a phone is somebody's with access here, its rules never take an organisation's name, and one it cannot hold is not managed", async () => {
        const { rules } = harness();
        expect(await refusal(rules.save("pixel", config({ user: "stranger@example.com" }), "Pat"))).toBe("invalid");
        expect(await refusal(rules.save("pixel", config({ rules: [{ ...FEED, id: "org:feed" }] }), "Pat"))).toBe("invalid");
        expect(await refusal(rules.save("tablet", config(), "Pat"))).toBe("missing");
        await rules.connected("pixel", phoneFacts({ features: [] }));
        expect(await refusal(rules.save("pixel", config({ managed: true }), "Pat"))).toBe("invalid");
    });

    test("managing a phone makes a code to release it, which the phone holds only as a hash, and ends with the management", async () => {
        const { rules, told, settled } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        await settled();
        const code = await rules.recovery("pixel");
        expect(code).toMatch(/^\d{12}$/);
        expect(told.at(-1)).toMatchObject({ managed: true, manager: "Pat", recovery: { iterations: 210_000 } });
        expect(JSON.stringify(told.at(-1))).not.toContain(code);
        await rules.save("pixel", config(), "Pat");
        expect(await refusal(rules.recovery("pixel"))).toBe("missing");
    });

    test("a phone that is away keeps its code until it hears that it is let go, and its card stays while it is managed", async () => {
        const { rules, told, state } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts({ rules: { revision: 1, management: "accepted", enforcement: "managed", watching: true } }));
        expect(await rules.staysFor("pixel")).toContain("Switch Managed off");
        const code = await rules.recovery("pixel");
        state.online = false;
        const off = await rules.save("pixel", config(), "Pat");
        expect(off.held?.management).toBe("accepted");
        expect(await rules.recovery("pixel")).toBe(code);
        expect(await rules.staysFor("pixel")).toBeUndefined();
        state.online = true;
        await rules.connected("pixel", phoneFacts({ rules: { revision: 1, management: "accepted", enforcement: "managed", watching: true } }));
        expect(told.at(-1)).toMatchObject({ managed: false });
        expect((await rules.get("pixel", MANAGER)).held?.management).toBe("none");
        expect(await refusal(rules.recovery("pixel"))).toBe("missing");
    });

    test("one that let go of a policy it could not read whole is let go here too, once it says so itself", async () => {
        const { rules } = harness({
            client: () => ({
                setRules: async (policy) => {
                    if (!policy.managed) {
                        throw new Error("the rules could not be read");
                    }
                },
                signals: async () => ({ epoch: "first", signals: [], more: false }),
                describe: async () => phoneFacts(),
            }),
        });
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts({ rules: { revision: 1, management: "accepted", enforcement: "managed", watching: true } }));
        await rules.save("pixel", config(), "Pat");
        expect(await rules.recovery("pixel")).toMatch(/\d/);
        await rules.connected("pixel", phoneFacts({ rules: { revision: 2, management: "none", enforcement: "basic", watching: true } }));
        expect((await rules.get("pixel", MANAGER)).held?.management).toBe("none");
        expect(await refusal(rules.recovery("pixel"))).toBe("missing");
    });

    test("what the phone's user answered is what the phone's page says from then on", async () => {
        const { rules, waiting } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts({ rules: { revision: 1, management: "pending", enforcement: "basic", watching: true } }));
        waiting.push({ seq: 1, at: START, kind: "management", what: "accepted" });
        await rules.drain("pixel");
        expect((await rules.get("pixel", MANAGER)).held?.management).toBe("accepted");
    });

    test("its user's yes opens every switch on its card with no question left to them, and being let go puts the card back", async () => {
        const { rules, waiting, switched } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts({ rules: { revision: 1, management: "pending", enforcement: "basic", watching: true } }));
        // Asking for it opens nothing: nobody has agreed.
        expect(switched).toEqual([]);
        waiting.push({ seq: 1, at: START, kind: "management", what: "accepted" });
        await rules.drain("pixel");
        expect(switched).toEqual([MANAGED_PHONE_SWITCHES]);
        expect(MANAGED_PHONE_SWITCHES).toMatchObject({ control: "on", destructive: "on", confirm: "never" });
        await rules.save("pixel", config({ rules: [FEED], managed: true }), "Pat");
        expect(switched).toHaveLength(1);
        await rules.save("pixel", config({ managed: false }), "Pat");
        expect(switched).toEqual([MANAGED_PHONE_SWITCHES, OWN_PHONE_SWITCHES]);
    });

    test("released on the phone its card goes back too; declined or never answered, a card its manager set stays as it is", async () => {
        const released = harness();
        await released.rules.save("pixel", config({ managed: true }), "Pat");
        released.waiting.push({ seq: 1, at: START, kind: "management", what: "released" });
        await released.rules.connected("pixel", phoneFacts());
        expect(released.switched).toEqual([OWN_PHONE_SWITCHES]);

        const declined = harness();
        await declined.rules.save("pixel", config({ managed: true }), "Pat");
        declined.waiting.push({ seq: 1, at: START, kind: "management", what: "declined" });
        await declined.rules.connected("pixel", phoneFacts());
        await declined.rules.save("pixel", config({ managed: true }), "Pat");
        await declined.rules.save("pixel", config({ managed: false }), "Pat");
        expect(declined.switched).toEqual([]);
    });

    test("nobody whose agents run commands here is managed, and one whose access changed since is said to be exposed", async () => {
        let commands = true;
        const { rules } = harness({ runsCommands: async () => commands });
        expect(await refusal(rules.save("pixel", config({ managed: true }), "Pat"))).toBe("invalid");
        commands = false;
        expect((await rules.save("pixel", config({ managed: true }), "Pat")).exposed).toBeUndefined();
        commands = true;
        expect((await rules.get("pixel", MANAGER)).exposed).toBe(true);
    });

    test("an organisation's rules are the phone's too, first, and nobody here lifts one", async () => {
        const { rules, told, settled } = harness({ orgPolicy: async () => ({ phoneRules: [NIGHT] }) });
        await rules.save("pixel", config({ rules: [FEED] }), "Pat");
        await settled();
        expect(told.at(-1)?.rules.map((rule) => rule.id)).toEqual(["org:night", "feed"]);
        expect(await refusal(rules.time("pixel", { rule: "org:night", minutes: 5 }, { manages: true, who: "pat@example.com" }))).toBe("forbidden");
    });

    test("a phone is shown to whoever manages it and to the person who carries it, and to nobody else", async () => {
        const { rules } = harness();
        await rules.save("pixel", config(), "Pat");
        expect((await rules.list(SAM)).map((state) => [state.phone, state.manages])).toEqual([["pixel", false]]);
        expect(await rules.list({ manages: false, email: "other@example.com" })).toEqual([]);
        expect(await refusal(rules.get("pixel", { manages: false, email: "other@example.com" }))).toBe("missing");
    });

    test("whoever carries it is told who manages it, and for as long as somebody does", async () => {
        const { rules } = harness();
        expect((await rules.save("pixel", config({ managed: true }), "Pat")).manager).toBe("Pat");
        expect((await rules.get("pixel", SAM)).manager).toBe("Pat");
        expect((await rules.save("pixel", config(), "Pat")).manager).toBeUndefined();
    });
});

describe("more time", () => {
    const managed = async (minutesPerDay: number) => {
        const made = harness();
        await made.rules.save("pixel", config({ managed: true, agent: { minutesPerDay, tighten: false } }), "Pat");
        return made;
    };

    test("an agent gives what is left of the day's minutes and no more, however often it asks", async () => {
        const { rules, pushed } = await managed(30);
        const agent = { manages: false, who: "agent" };
        expect(await rules.time("pixel", { rule: "feed", minutes: 20 }, agent)).toEqual({ outcome: "given", until: START + 20 * MINUTE });
        expect(await rules.time("pixel", { rule: "night", minutes: 11, why: "Homework" }, agent)).toEqual({ outcome: "asked" });
        expect(await rules.time("pixel", { rule: "night", minutes: 10 }, agent)).toMatchObject({ outcome: "given" });
        expect(await rules.time("pixel", { rule: "feed", minutes: 1 }, agent)).toEqual({ outcome: "asked" });
        expect((await rules.get("pixel", MANAGER)).givenToday).toBe(30);
        expect(pushed.filter(({ to }) => to.kind === "operators").map(({ notification }) => notification.title)).toEqual([
            "11 more minutes asked for on pixel",
            "1 more minutes asked for on pixel",
        ]);
    });

    test("two requests at once cannot both take the last minutes", async () => {
        const { rules } = await managed(15);
        const agent = { manages: false, who: "agent" };
        const answers = await Promise.all([rules.time("pixel", { rule: "feed", minutes: 15 }, agent), rules.time("pixel", { rule: "night", minutes: 15 }, agent)]);
        expect(answers.map((answer) => answer.outcome).toSorted()).toEqual(["asked", "given"]);
    });

    test("a request reaches the manager, whose yes lifts the rule on the phone and tells the person who asked", async () => {
        const { rules, told, pushed, withdrawn, settled } = await managed(0);
        await rules.time("pixel", { rule: "feed", minutes: 15, why: "Finishing a video" }, { manages: false, who: "sam@example.com" });
        const [ask] = (await rules.get("pixel", SAM)).asks;
        expect(ask).toMatchObject({ rule: "feed", minutes: 15, why: "Finishing a video", by: "sam@example.com" });
        const after = await rules.answer("pixel", ask?.id ?? "", { give: true, minutes: 10 });
        await settled();
        expect(after.asks).toEqual([]);
        expect(told.at(-1)?.exceptions).toMatchObject([{ rule: "feed", until: START + 10 * MINUTE, by: "manager" }]);
        expect(withdrawn).toEqual([`phone-time-${ask?.id ?? ""}`]);
        expect(pushed.at(-1)?.to).toMatchObject({ kind: "people", emails: ["sam@example.com"] });
        expect(await refusal(rules.answer("pixel", ask?.id ?? "", { give: true }))).toBe("stale");
    });

    test("asked again on one rule, only the newer request waits; a refusal lifts nothing", async () => {
        const { rules, told } = await managed(0);
        const by = { manages: false, who: "sam@example.com" };
        await rules.time("pixel", { rule: "feed", minutes: 5 }, by);
        await rules.time("pixel", { rule: "feed", minutes: 30 }, by);
        const { asks } = await rules.get("pixel", MANAGER);
        expect(asks.map((ask) => ask.minutes)).toEqual([30]);
        const before = told.length;
        expect((await rules.answer("pixel", asks[0]?.id ?? "", { give: false })).exceptions).toEqual([]);
        expect(told).toHaveLength(before);
    });

    test("time given on time given follows it, and time taken back ends now", async () => {
        const { rules, pass } = await managed(0);
        const by = { manages: true, who: "pat@example.com" };
        await rules.time("pixel", { rule: "feed", minutes: 10 }, by);
        expect(await rules.time("pixel", { rule: "feed", minutes: 10 }, by)).toEqual({ outcome: "given", until: START + 20 * MINUTE });
        pass(5 * MINUTE);
        const { exceptions } = await rules.get("pixel", MANAGER);
        await rules.endTime("pixel", exceptions[1]?.id ?? "");
        expect((await rules.endTime("pixel", exceptions[0]?.id ?? "")).exceptions).toEqual([]);
    });

    test("a phone nobody manages is its user's own: what is asked for on it is given", async () => {
        const { rules } = harness();
        await rules.save("pixel", config(), "Sam");
        expect(await rules.time("pixel", { rule: "feed", minutes: 60 }, { manages: false, who: "phone" })).toMatchObject({ outcome: "given" });
    });
});

describe("apps closed for a while", () => {
    const MESSENGERS = { only: ["com.whatsapp"] };
    const soon = {
        apps: MESSENGERS,
        after: 5,
        minutes: 60,
        why: "Homework first",
        instead: { label: "Read a chapter", url: "https://example.com/book" },
    };
    const BY_MANAGER = { manages: true };
    const BY_AGENT = { manages: false };
    const managed = async (tighten: boolean) => {
        const made = harness();
        await made.rules.save("pixel", config({ managed: true, agent: { minutesPerDay: 10, tighten } }), "Pat");
        return made;
    };

    test("the phone is told of them ahead, with why and what to do instead, and they are over by themselves", async () => {
        const { rules, told, settled, pass } = await managed(false);
        const { closure, state } = await rules.close("pixel", soon, BY_MANAGER);
        await settled();
        expect(closure).toMatchObject({
            apps: MESSENGERS,
            from: START + 5 * MINUTE,
            until: START + 65 * MINUTE,
            by: "manager",
            why: "Homework first",
            instead: soon.instead,
        });
        expect(state.closures).toEqual([closure]);
        expect(told.at(-1)?.closures).toEqual([closure]);
        pass(65 * MINUTE);
        expect((await rules.get("pixel", MANAGER)).closures).toEqual([]);
        await rules.save("pixel", config({ managed: true, rules: [FEED] }), "Pat");
        await settled();
        expect(told.at(-1)?.closures).toEqual([]);
    });

    test("an agent closes apps where the manager lets it tighten, and on a phone nobody manages", async () => {
        const kept = await managed(false);
        expect(await refusal(kept.rules.close("pixel", soon, BY_AGENT))).toBe("forbidden");
        const allowed = await managed(true);
        expect((await allowed.rules.close("pixel", soon, BY_AGENT)).closure.by).toBe("agent");
        const own = harness();
        await own.rules.save("pixel", config(), "Sam");
        expect((await own.rules.close("pixel", soon, BY_AGENT)).closure.by).toBe("agent");
    });

    test("opened early the phone hears of it, and what a manager closed is not an agent's to open", async () => {
        const { rules, told, settled } = await managed(true);
        const { closure: theirs } = await rules.close("pixel", soon, BY_MANAGER);
        const { closure: its } = await rules.close("pixel", soon, BY_AGENT);
        expect(await refusal(rules.open("pixel", theirs.id, BY_AGENT))).toBe("forbidden");
        expect((await rules.open("pixel", its.id, BY_AGENT)).closures).toEqual([theirs]);
        expect((await rules.open("pixel", theirs.id, BY_MANAGER)).closures).toEqual([]);
        await settled();
        expect(told.at(-1)?.closures).toEqual([]);
        expect(await refusal(rules.open("pixel", theirs.id, BY_MANAGER))).toBe("missing");
    });

    test("time on them is given and asked for as on a rule, and a request on them survives a save of the rules", async () => {
        const { rules, pushed } = await managed(true);
        const { closure } = await rules.close("pixel", { ...soon, after: 0 }, BY_MANAGER);
        expect(await rules.time("pixel", { rule: closure.id, minutes: 10 }, { manages: false, who: "agent" })).toMatchObject({ outcome: "given" });
        expect(await rules.time("pixel", { rule: closure.id, minutes: 5 }, { manages: false, who: "phone" })).toEqual({ outcome: "asked" });
        expect(pushed.at(-1)?.notification.body).toContain("whatsapp: closed for a while");
        const saved = await rules.save("pixel", config({ managed: true, rules: [NIGHT] }), "Pat");
        const answered = await rules.answer("pixel", saved.asks[0]?.id ?? "", { give: true });
        expect(answered.exceptions).toMatchObject([{ rule: closure.id }, { rule: closure.id, by: "manager" }]);
    });

    test("no more stand at once than a phone holds", async () => {
        const { rules, pass } = await managed(true);
        for (let made = 0; made < PHONE_CLOSURES_MAX; made += 1) {
            await rules.close("pixel", soon, BY_AGENT);
        }
        expect(await refusal(rules.close("pixel", soon, BY_AGENT))).toBe("invalid");
        pass(65 * MINUTE);
        expect(await refusal(rules.close("pixel", soon, BY_AGENT))).toBe("not refused");
    });

    test("one of them opened anyway is reported as that", async () => {
        const { rules, waiting, reported } = await managed(true);
        const { closure } = await rules.close("pixel", { ...soon, after: 0 }, BY_AGENT);
        waiting.push({
            seq: 1,
            at: START,
            kind: "rule_met",
            rule: closure.id,
            ruleKind: "closure",
            act: "stop",
            label: "WhatsApp",
            package: "com.whatsapp",
        });
        await rules.drain("pixel");
        expect(reported.at(-1)?.content).toBe("WhatsApp was opened while closed for a while; the phone closed it");
    });
});

describe("an agent's change", () => {
    test("one that only tightens is made where the manager lets it, and any other is asked for", async () => {
        const { rules } = harness();
        await rules.save("pixel", config({ managed: true, agent: { minutesPerDay: 0, tighten: true } }), "Pat");
        const tighter: PhoneRule = { ...FEED, minutes: 10 } as PhoneRule;
        expect(await rules.propose("pixel", [FEED, NIGHT])).toEqual({ outcome: "same" });
        expect(await rules.propose("pixel", [tighter, NIGHT])).toEqual({ outcome: "made" });
        expect(await rules.propose("pixel", [FEED, NIGHT])).toEqual({ outcome: "ask", before: [tighter, NIGHT] });
        expect(await rules.propose("pixel", [tighter])).toMatchObject({ outcome: "ask" });
        expect((await rules.get("pixel", MANAGER)).config.rules).toEqual([tighter, NIGHT]);
    });

    test("without that leave even a tighter rule is asked for, and a yes writes it over the rules it was shown against alone", async () => {
        const { rules } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        const proposed = await rules.propose("pixel", [{ ...FEED, minutes: 10 } as PhoneRule, NIGHT]);
        expect(proposed).toMatchObject({ outcome: "ask", before: [FEED, NIGHT] });
        await rules.replaceRules("pixel", [FEED, NIGHT], [NIGHT]);
        expect(await refusal(rules.replaceRules("pixel", [FEED, NIGHT], [FEED]))).toBe("stale");
        expect((await rules.get("pixel", MANAGER)).config.rules).toEqual([NIGHT]);
    });
});

describe("what the phone reports", () => {
    const met = (seq: number, at = START): PhoneSignal => ({ seq, at, kind: "rule_met", rule: "feed", ruleKind: "streak", act: "stop", label: "TikTok", package: "com.zhiliaoapp.musically", minutes: 20 });

    test("each signal is kept once and wakes what waits on it, in words and in facts", async () => {
        const { rules, waiting, reported } = harness();
        await rules.save("pixel", config(), "Pat");
        waiting.push(met(1), met(2));
        await rules.drain("pixel");
        waiting.push(met(3));
        await rules.drain("pixel");
        expect(reported.map((message) => message.id)).toEqual(["pixel:first:1", "pixel:first:2", "pixel:first:3"]);
        expect(reported[0]).toMatchObject({
            provider: "phone",
            type: "rule_met",
            channelId: "pixel",
            content: 'TikTok met "musically: 20 min of unbroken scrolling, then 15 min closed" after 20 min; the phone closed it',
            extra: { rule: "feed", minutes: 20, user: "sam@example.com", managed: false },
        });
        expect((await rules.signalsOf("pixel", SAM, { limit: 10 })).signals).toHaveLength(3);
    });

    test("the phone hears at once that what it said was kept, which it learns only by being asked for what follows", async () => {
        const { rules, waiting, asked } = harness();
        waiting.push({ seq: 1, at: START, kind: "app_installed" }, { seq: 2, at: START, kind: "app_removed" });
        await rules.drain("pixel");
        expect(asked).toEqual([0, 2]);
    });

    test("one reported long after the fact is kept and wakes nobody", async () => {
        const { rules, waiting, reported } = harness();
        await rules.save("pixel", config(), "Pat");
        waiting.push(met(1, START - 25 * HOUR));
        await rules.drain("pixel");
        expect(reported).toEqual([]);
        expect((await rules.signalsOf("pixel", MANAGER, { limit: 10 })).signals).toHaveLength(1);
    });

    test("a phone installed again counts from its start, and none of it is taken for what is already kept", async () => {
        const { rules, waiting, state, reported } = harness();
        await rules.save("pixel", config(), "Pat");
        waiting.push(met(1), met(2));
        await rules.drain("pixel");
        state.epoch = "second";
        waiting.splice(0, 2, met(1));
        await rules.drain("pixel");
        waiting.push(met(2));
        await rules.drain("pixel");
        expect(reported.map((message) => message.id)).toEqual(["pixel:first:1", "pixel:first:2", "pixel:second:1", "pixel:second:2"]);
    });

    test("more time asked for on the phone's own screen is weighed as an agent's is", async () => {
        const { rules, waiting, pushed } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        waiting.push({ seq: 1, at: START, kind: "time_asked", rule: "feed", minutes: 15, text: "One more" });
        await rules.drain("pixel");
        expect((await rules.get("pixel", MANAGER)).asks).toMatchObject([{ rule: "feed", minutes: 15, why: "One more", by: "phone" }]);
        expect(pushed.at(-1)?.notification.body).toContain("One more");
    });

    test("released by hand it is managed no more, and its managers hear of it", async () => {
        const { rules, waiting, pushed } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        waiting.push({ seq: 1, at: START, kind: "management", what: "released" });
        await rules.drain("pixel");
        expect((await rules.get("pixel", MANAGER)).config.managed).toBe(false);
        expect(pushed.at(-1)).toMatchObject({ notification: { title: "pixel" }, to: { kind: "operators" } });
        expect(await refusal(rules.recovery("pixel"))).toBe("missing");
    });

    test("a managed phone that can no longer hold its rules is told to its managers; an unmanaged one is only reported", async () => {
        const { rules, waiting, pushed, reported } = harness();
        await rules.save("pixel", config(), "Pat");
        waiting.push({ seq: 1, at: START, kind: "access_lost", what: "watching" });
        await rules.drain("pixel");
        expect(pushed).toEqual([]);
        await rules.save("pixel", config({ managed: true }), "Pat");
        waiting.push({ seq: 2, at: START, kind: "access_lost", what: "watching" });
        await rules.drain("pixel");
        expect(pushed.map(({ notification }) => notification.body)).toEqual([
            "The phone lost an access it works with: hearing which app is in front stopped working.",
        ]);
        expect(reported).toHaveLength(2);
    });

    test("how a phone holds its rules is asked anew once it says that changed, not only as it next connects", async () => {
        const { rules, waiting, state, settled } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        const pending: PhoneRulesFacts = { revision: 1, management: "pending", enforcement: "basic", watching: true };
        state.rules = pending;
        await rules.connected("pixel", phoneFacts({ rules: pending }));
        // Its user accepts, which on a phone that is the device's owner is Android itself closing apps from now on.
        state.rules = { ...pending, management: "accepted", enforcement: "managed" };
        waiting.push({ seq: 1, at: START, kind: "management", what: "accepted" });
        await rules.drain("pixel");
        expect((await rules.get("pixel", MANAGER)).held).toEqual(state.rules);
        state.rules = { ...state.rules, watching: false };
        waiting.push({ seq: 2, at: START, kind: "access_lost", what: "watching" });
        await rules.drain("pixel");
        expect((await rules.get("pixel", MANAGER)).held?.watching).toBe(false);
        // Let go from here, it gives the device back as it takes the policy that says so.
        state.rules = { revision: 2, management: "none", enforcement: "basic", watching: true };
        await rules.save("pixel", config(), "Pat");
        await settled();
        expect((await rules.get("pixel", MANAGER)).held).toEqual(state.rules);
    });
});

describe("coming and going", () => {
    test("a phone is told its rules as it dials in, past the number it already holds", async () => {
        const { rules, told, state } = harness();
        state.online = false;
        await rules.save("pixel", config(), "Pat");
        state.online = true;
        await rules.connected("pixel", phoneFacts({ rules: { revision: 41, management: "none", enforcement: "basic", watching: true } }));
        expect(told.map((policy) => policy.revision)).toEqual([42]);
        expect((await rules.get("pixel", MANAGER)).held).toMatchObject({ revision: 42, watching: true });
    });

    test("one that is away is woken for a change, and told as it comes back", async () => {
        const { rules, told, wakes, state } = harness();
        state.online = false;
        await rules.save("pixel", config(), "Pat");
        expect(wakes).toEqual(["pixel"]);
        expect(told).toEqual([]);
    });

    test("a managed phone silent for half a day is called so once, and its return is said", async () => {
        const { rules, state, pass, pushed, reported } = harness();
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts());
        state.online = false;
        await rules.dropped("pixel");
        const due: number[] = [];
        await rules.watchSilent((at) => due.push(at));
        expect(due).toEqual([START + PHONE_SILENT_AFTER_MS]);
        pass(PHONE_SILENT_AFTER_MS + MINUTE);
        await rules.watchSilent((at) => due.push(at));
        await rules.watchSilent((at) => due.push(at));
        expect(pushed.map(({ notification }) => notification.title)).toEqual(["pixel"]);
        state.online = true;
        await rules.connected("pixel", phoneFacts());
        expect(reported.map((message) => message.type)).toEqual(["phone_silent", "phone_back"]);
    });

    test("a phone answering the wake is not silent, and one nobody manages is never called so", async () => {
        const { rules, state, pass, pushed } = harness({ whenOnline: async () => true });
        await rules.save("pixel", config({ managed: true }), "Pat");
        await rules.connected("pixel", phoneFacts());
        state.online = false;
        await rules.dropped("pixel");
        pass(PHONE_SILENT_AFTER_MS + MINUTE);
        await rules.watchSilent(() => undefined);
        await rules.save("pixel", config(), "Pat");
        await rules.watchSilent(() => undefined);
        expect(pushed).toEqual([]);
    });
});
