// phone rules: what a paired phone holds its apps to by itself, what it reports back, and who may change either
// (docs/architecture/phone-rules.md)
import { z } from "zod";

// THREE LAYERS, each where it can do its job. A RULE runs on the phone: it acts in the moment, offline, with no model. A
// SIGNAL is the short fact the phone sends about it. JUDGEMENT is an agent's, in the sandbox, over the signals: it may
// change rules only as far as the phone's manager allows (`PhoneAgentBoundsSchema`), and that bound is code on the
// daemon, never the agent's instructions, since the person a rule holds is the person talking to the agent.
//
// Two people, who may be one: the phone's USER carries it, and its MANAGER (the sandbox's owner or Full access) writes its
// rules. An unmanaged phone's rules are its user's own, and they can switch them off on the phone. A managed phone's hold
// until the manager, or the recovery code, lets go.
//
// MANAGED reaches past the rules. Whoever manages a phone also decides what an agent may do on it: its card's switches
// (schemas/phone.ts) are the whole answer, and what an unmanaged phone keeps for its user (pausing the agent, picking its
// apps, answering its questions) is not offered on it. Its user sees everything the agent does and stops none of it.

const minutesOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time of day, like 21:30");
const packageName = z.string().min(1).max(255);

// The apps a rule is about: these, or everything but these. The phone never counts its dialler, the emergency screens, its
// home screen, its keyboard, its settings or Intentic's own apps among them, whatever a rule says.
export const PhoneAppsSchema = z.union([
    z.strictObject({ only: z.array(packageName).min(1).max(200).describe("Package names, like com.android.chrome.") }),
    z.strictObject({ except: z.array(packageName).max(200).describe("Every app but these. Empty is every app.") }),
]);
export type PhoneApps = z.infer<typeof PhoneAppsSchema>;

// 0 is Sunday, as JavaScript and java.util.Calendar (minus one) both count.
const days = z.array(z.number().int().min(0).max(6)).min(1).max(7).optional().describe("The days it holds, 0 for Sunday. Absent is every day.");

// What a rule does when it is met. `stop` keeps the app closed; `remind` says so on the phone and leaves the person to it;
// `report` shows nothing and only sends the signal, which is how an agent hears of something without the phone acting.
export const PhoneActSchema = z.enum(["stop", "remind", "report"]);
export type PhoneAct = z.infer<typeof PhoneActSchema>;

const ruleBase = {
    id: z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,63}$/),
    name: z.string().min(1).max(80).optional().describe("What a person calls it. Absent, the rule's own sentence is its name."),
    enabled: z.boolean().default(true),
    apps: PhoneAppsSchema,
    act: PhoneActSchema.default("stop"),
};

export const PhoneRuleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("block").describe("Closed, always."), ...ruleBase }),
    z.object({
        kind: z.literal("hours").describe("Closed between two times."),
        ...ruleBase,
        from: minutesOfDay,
        // At or before `from` it ends the next day, and `days` names the day it starts.
        to: minutesOfDay,
        days,
    }),
    z.object({
        kind: z.literal("limit").describe("So many minutes a day, all its apps together."),
        ...ruleBase,
        minutes: z.number().int().min(1).max(1440),
        days,
    }),
    z.object({
        // Minutes of scrolling with no pause longer than a breath and next to no typing or choosing between: what separates a
        // feed from reading a thread or writing one. Counted by the phone from the rhythm alone, never from the screen's words.
        kind: z.literal("streak").describe("So many minutes of scrolling without a break."),
        ...ruleBase,
        minutes: z.number().int().min(1).max(240),
        rest: z.number().int().min(1).max(240).default(15).describe("How long `stop` keeps its apps closed once met, in minutes."),
    }),
]);
export type PhoneRule = z.infer<typeof PhoneRuleSchema>;
export type PhoneRuleKind = PhoneRule["kind"];
export const PHONE_RULES_MAX = 60;

const rulesList = z
    .array(PhoneRuleSchema)
    .max(PHONE_RULES_MAX)
    .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, "two rules share an id");

// One rule lifted until a moment, which is every kind of "a bit more time": while it stands the rule does not hold, and
// what is used under it is not counted against a limit.
export const PhoneExceptionSchema = z.object({
    id: z.string().min(1).max(64),
    rule: z.string().min(1).max(64),
    from: z.number().int(),
    until: z.number().int(),
    by: z.enum(["manager", "agent"]).describe("Who gave it: a person who manages the phone, or the agent (or the phone's own request) within the manager's bounds."),
    why: z.string().max(300).optional(),
});
export type PhoneException = z.infer<typeof PhoneExceptionSchema>;

// APPS CLOSED FOR A WHILE, once, from a moment to a moment: "in five minutes, until six". Not a rule, since it is over by
// itself and nobody has to take it back, and held by the phone just as a rule is: it says beforehand that it is coming,
// closes the apps when it does, with no sandbox to ask, and opens them again. More time is asked for and given on its `id`
// as on a rule's.
export const PhoneInsteadSchema = z.union([
    z.strictObject({
        label: z.string().min(1).max(60).describe("The button's words."),
        url: z
            .url({ protocol: /^https$/ })
            .max(2000)
            .describe("The https address it opens."),
    }),
    z.strictObject({
        label: z.string().min(1).max(60).describe("The button's words."),
        app: packageName.describe("The package name of the app it opens."),
    }),
]);
export type PhoneInstead = z.infer<typeof PhoneInsteadSchema>;

export const PHONE_CLOSURES_MAX = 20;
// The furthest ahead one may begin and the longest it may last: past a day it is a rule.
export const PHONE_CLOSURE_MINUTES_MAX = 1440;

export const PhoneClosureSchema = z.object({
    id: z.string().min(1).max(64),
    apps: PhoneAppsSchema,
    from: z.number().int(),
    until: z.number().int(),
    by: z
        .enum(["manager", "agent"])
        .describe(
            "Whose it is, and so who may end it early: whoever manages the phone (or an agent working only for them), or an agent within the manager's bounds.",
        ),
    why: z.string().max(300).optional().describe("Said on the phone as it is announced and wherever the closed app would have been, in these words."),
    instead: PhoneInsteadSchema.optional().describe("What to do instead, offered as a button beside the reason."),
});
export type PhoneClosure = z.infer<typeof PhoneClosureSchema>;

// What the phone reports beyond its rules being met. Each is shown on the phone itself, in the same words.
export const PhoneReportSchema = z.object({
    usage: z.boolean().default(false).describe("Once a day, how long each app was in front."),
    apps: z.boolean().default(false).describe("Apps installed and removed."),
    // Matched on the phone. A notification that matches nothing never leaves it; one that does sends its app, title and the
    // words around the match.
    notices: z
        .object({
            apps: PhoneAppsSchema,
            phrases: z.array(z.string().min(2).max(100)).min(1).max(100),
        })
        .optional()
        .describe("Notifications holding one of these phrases. Absent reads none."),
});
export type PhoneReport = z.infer<typeof PhoneReportSchema>;

// How far an agent may change things without the manager: minutes of exceptions it may give a day, over all rules
// together, and whether it may tighten: add rules, lower minutes and close apps for a while. Anything else it asks the
// manager for.
export const PhoneAgentBoundsSchema = z.object({
    minutesPerDay: z.number().int().min(0).max(1440).default(0),
    tighten: z.boolean().default(false),
});
export type PhoneAgentBounds = z.infer<typeof PhoneAgentBoundsSchema>;

// The recovery code as the phone holds it, so it can let go with no sandbox to ask: PBKDF2-HMAC-SHA256 over the code's
// digits. The code itself stays on the daemon, shown to whoever manages the phone.
export const PhoneRecoverySchema = z.object({
    salt: z.string().min(1).describe("base64"),
    iterations: z.number().int().min(100_000),
    hash: z.string().min(1).describe("base64, 32 bytes"),
});
export type PhoneRecovery = z.infer<typeof PhoneRecoverySchema>;

// THE WIRE (contracts/phone.contract.ts `setRules`, `signals`): what the daemon tells the phone. The whole of it every time,
// so a phone that missed three edits needs only the last. `revision` only grows for one enrollment.
export const PhonePolicySchema = z.object({
    revision: z.number().int().nonnegative(),
    managed: z.boolean(),
    // Who manages it, as the phone says it to its user: a name or an address. Present while `managed`.
    manager: z.string().max(200).optional(),
    rules: rulesList,
    exceptions: z.array(PhoneExceptionSchema).max(200),
    closures: z.array(PhoneClosureSchema).max(PHONE_CLOSURES_MAX).default([]),
    report: PhoneReportSchema,
    recovery: PhoneRecoverySchema.optional(),
});
export type PhonePolicy = z.infer<typeof PhonePolicySchema>;

// What a phone says happened. `kind` is a string on the wire, so an older daemon keeps a newer phone's signal rather than
// losing the batch; these are the ones this build knows, and what the automation catalogue offers.
export const PHONE_SIGNAL_KINDS = [
    // A rule was met: `rule`, `ruleKind`, `act`, and the app in front. Apps closed for a while (`PhoneClosureSchema`) say it
    // too, with the closure's id as `rule` and `closure` as `ruleKind`.
    "rule_met",
    // The day's use, once: `usage`.
    "day_usage",
    "app_installed",
    "app_removed",
    // A notification held a watched phrase: `title`, `text`, `phrase`.
    "notice_matched",
    // The phone lost an access it held its rules or let its agent work with (`what` says which), and got it back.
    "access_lost",
    "access_restored",
    // The phone's user asked for more time on its own screen: `rule`, `minutes`, `text` for why.
    "time_asked",
    // Management was accepted, declined or ended on the phone: `what`.
    "management",
    // Said by the daemon, not the phone: a managed phone nobody has heard from, and its return.
    "phone_silent",
    "phone_back",
] as const;
export type PhoneSignalKind = (typeof PHONE_SIGNAL_KINDS)[number];

export const PhoneAppUseSchema = z.object({ package: z.string(), label: z.string(), minutes: z.number().nonnegative() });
export type PhoneAppUse = z.infer<typeof PhoneAppUseSchema>;

export const PhoneSignalSchema = z.object({
    // Counted by the phone from 1 within its `epoch`, so the daemon asks for what follows the last it kept.
    seq: z.number().int().nonnegative(),
    at: z.number().int().describe("When, on the phone's clock, in milliseconds."),
    kind: z.string().min(1).max(40),
    package: z.string().max(255).optional(),
    label: z.string().max(200).optional(),
    rule: z.string().max(64).optional(),
    ruleKind: z.string().max(20).optional(),
    act: z.string().max(20).optional(),
    minutes: z.number().nonnegative().optional(),
    what: z.string().max(60).optional(),
    title: z.string().max(200).optional(),
    phrase: z.string().max(100).optional(),
    text: z.string().max(500).optional(),
    usage: z.array(PhoneAppUseSchema).max(100).optional(),
});
export type PhoneSignal = z.infer<typeof PhoneSignalSchema>;

export const PHONE_SIGNALS_BATCH = 200;

// The daemon asks (`after` the last it kept in this `epoch`), the phone answers and forgets what the daemon says it has.
// An epoch the phone does not know (a reinstall) is answered from its start.
export const PhoneSignalsAskSchema = z.object({ epoch: z.string().max(64).optional(), after: z.number().int().nonnegative() });
export type PhoneSignalsAsk = z.infer<typeof PhoneSignalsAskSchema>;
export const PhoneSignalsBatchSchema = z.object({
    epoch: z.string().min(1).max(64),
    signals: z.array(PhoneSignalSchema).max(PHONE_SIGNALS_BATCH),
    more: z.boolean().describe("Whether the phone holds later ones than these."),
});
export type PhoneSignalsBatch = z.infer<typeof PhoneSignalsBatchSchema>;

// What the phone says of the rules it holds, on its facts (`PhoneFactsSchema.rules`). Strings where a newer app may say
// something new.
export const PhoneRulesFactsSchema = z.object({
    revision: z.number().int().nonnegative().describe("The policy it holds; 0 when it was never sent one."),
    // "pending": the sandbox asked to manage it and nobody has answered on the phone, so nothing of the management holds yet.
    management: z.string().describe('"none", "pending", "accepted" or "declined"'),
    // "managed": Android lets the app close others for good and keeps it installed (the app is the device's owner). "basic": it
    // sends the person back to the home screen, and can be switched off in Android's settings. "none": it cannot hold a rule now.
    enforcement: z.string().describe('"managed", "basic" or "none"'),
    // Whether the service that hears which app is in front, and the rhythm of scrolling, is running.
    watching: z.boolean(),
});
export type PhoneRulesFacts = z.infer<typeof PhoneRulesFactsSchema>;

// THE RECORD the sandbox keeps of one phone, under the auth root: `.intentic/config/` is a file an agent can write, and an
// agent must not lift what holds the person it is talking to. Keyed by the phone's card.
export const PhoneRulesConfigSchema = z.object({
    user: z.string().max(320).optional().describe("Whose phone it is, by address: who is asked on it, and whose assistant hears of it. Absent is the sandbox's owner."),
    managed: z.boolean().default(false),
    rules: rulesList.default([]),
    report: PhoneReportSchema.default({ usage: false, apps: false }),
    agent: PhoneAgentBoundsSchema.default({ minutesPerDay: 0, tighten: false }),
});
export type PhoneRulesConfig = z.infer<typeof PhoneRulesConfigSchema>;

// A rule the sandbox's organisation holds on every phone of a bound sandbox: listed beside the phone's own, read-only.
export const ORG_PHONE_RULE_PREFIX = "org:";

// More time asked for and not answered yet.
export const PhoneTimeAskSchema = z.object({
    id: z.string(),
    rule: z.string(),
    minutes: z.number().int().min(1).max(1440),
    why: z.string().max(300).optional(),
    at: z.number().int(),
    by: z.string().describe("Who asked: the user's address, `phone` from its own screen, or `agent`."),
});
export type PhoneTimeAsk = z.infer<typeof PhoneTimeAskSchema>;

// How long a phone may say nothing before that is said of it: it wakes to check in every hour, however late Android lets it,
// so half a day is one switched off, out of signal, or whose app was stopped.
export const PHONE_SILENT_AFTER_MS = 12 * 60 * 60_000;

// One phone as its page draws it, for its manager and for its user alike: nothing here is kept from the user but the
// recovery code, which has a route of its own.
export const PhoneRulesStateSchema = z.object({
    phone: z.string().describe("The phone's card."),
    config: PhoneRulesConfigSchema,
    organisation: z.array(PhoneRuleSchema).describe("The organisation's own rules, which nobody here changes."),
    exceptions: z.array(PhoneExceptionSchema).describe("The ones still standing."),
    closures: z.array(PhoneClosureSchema).describe("Apps closed for a while, now or soon."),
    asks: z.array(PhoneTimeAskSchema).describe("Waiting for whoever manages the phone, oldest first."),
    revision: z.number().int().nonnegative(),
    manager: z.string().optional().describe("Who manages it, by the name the phone says it under. Present while `managed`."),
    // Minutes of exceptions given today without the manager, against `config.agent.minutesPerDay`.
    givenToday: z.number().nonnegative(),
    // What the phone last said it holds; absent until a phone whose app knows rules has connected.
    held: PhoneRulesFactsSchema.optional(),
    // Whether the app on the phone can hold rules at all (the store build cannot); absent before it ever connected.
    supported: z.boolean().optional(),
    heardAt: z.number().optional().describe("When the phone was last heard from, in milliseconds."),
    // Its rules are somebody else's to change, and yet its user's agents here run commands. An agent with a shell runs as
    // root and could rewrite the rules, so management is not switched on over it; said here when it came to be since.
    exposed: z.literal(true).optional(),
    // Whether the reader may change it, or only see it and ask.
    manages: z.boolean(),
});
export type PhoneRulesState = z.infer<typeof PhoneRulesStateSchema>;
export const PhoneRulesListSchema = z.object({ phones: z.array(PhoneRulesStateSchema) });

export const PhoneRulesSaveSchema = PhoneRulesConfigSchema.extend({
    id: z.string(),
    // The revision it was edited from; another by now refuses the save, so two people never undo each other unseen.
    revision: z.number().int().nonnegative().optional(),
});

export const PhoneTimeInputSchema = z.object({
    id: z.string(),
    rule: z.string().min(1).max(64),
    minutes: z.number().int().min(1).max(1440),
    why: z.string().max(300).optional(),
});
export const PhoneCloseInputSchema = z.object({
    id: z.string(),
    apps: PhoneAppsSchema,
    after: z
        .number()
        .int()
        .min(0)
        .max(PHONE_CLOSURE_MINUTES_MAX)
        .default(0)
        .describe("Minutes from now until they close, which the phone tells its user beforehand. 0 is now."),
    minutes: z.number().int().min(1).max(PHONE_CLOSURE_MINUTES_MAX).describe("How long they stay closed."),
    why: PhoneClosureSchema.shape.why,
    instead: PhoneClosureSchema.shape.instead,
});
// `given`: it holds now. `asked`: it waits for whoever manages the phone.
export const PhoneTimeAnswerSchema = z.object({
    outcome: z.enum(["given", "asked"]),
    until: z.number().optional(),
});
export type PhoneTimeAnswer = z.infer<typeof PhoneTimeAnswerSchema>;

export const PhoneAskAnswerSchema = z.object({
    id: z.string(),
    ask: z.string(),
    answer: z.enum(["give", "refuse"]),
    minutes: z.number().int().min(1).max(1440).optional().describe("Give this many instead of what was asked."),
});

export const PhoneSignalsQuerySchema = z.object({
    id: z.string(),
    before: z.coerce.number().optional().describe("Paging cursor: only signals before this moment. Pass the previous page's `next`."),
    limit: z.coerce.number().int().min(1).max(200).default(50),
});
// A signal as the sandbox keeps it: `key` is its own name in the log, `text` and `title` outside content.
export const PhoneSignalRowSchema = PhoneSignalSchema.extend({ key: z.string() });
export type PhoneSignalRow = z.infer<typeof PhoneSignalRowSchema>;
export const PhoneSignalsListSchema = z.object({ signals: z.array(PhoneSignalRowSchema), next: z.number().optional() });

export const PhoneRecoveryCodeSchema = z.object({ code: z.string().describe("Digits, typed on the phone under Release this phone.") });

// THE NEED an agent raises (one of needs.ts `NeedSubjectSchema`'s kinds, kept here beside what it carries) for a change its
// bounds do not cover. The card shows the rules as they are against the ones asked for; a yes is a manager's alone and
// writes `rules` whole, unless they were changed since the card was raised.
const phoneChange = {
    kind: z.literal("phone-rules"),
    phone: z.string().min(1).max(120).describe("The phone's card."),
    rules: rulesList.describe("Every rule of the phone's own as they would be, the organisation's left out."),
};
export const PhoneRulesNeedAskSchema = z.object(phoneChange);
export const PhoneRulesNeedSchema = z.object({
    ...phoneChange,
    before: rulesList.describe("The rules as they were when it was asked."),
    device: z.string().max(200).optional().describe("What the phone is, as it said it (Google Pixel 8)."),
});
export type PhoneRulesNeed = z.infer<typeof PhoneRulesNeedSchema>;
