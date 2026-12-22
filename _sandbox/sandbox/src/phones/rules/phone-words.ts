import type { PhoneApps, PhoneClosure, PhoneRule, PhoneSignal, PhoneSignalKind } from "@intentic/sandbox-contract/schemas/phone-rules";

// A rule and a signal as one line of plain words: what an agent reads, and what a push says.

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

// `com.instagram.android` read as `instagram` where the phone never gave a name for it.
const LABEL_NOISE = new Set(["com", "org", "net", "android", "app", "apps", "google", "mobile"]);
const appName = (id: string, labels: ReadonlyMap<string, string>): string =>
    labels.get(id) ?? id.split(".").findLast((part) => !LABEL_NOISE.has(part)) ?? id;

const NAMED = 3;
const appsWords = (apps: PhoneApps, labels: ReadonlyMap<string, string> = new Map()): string => {
    const list = "only" in apps ? apps.only : apps.except;
    const named = list.slice(0, NAMED).map((id) => appName(id, labels));
    const words = list.length > NAMED ? `${named.join(", ")} and ${String(list.length - NAMED)} more` : named.join(", ");
    return "only" in apps ? words : list.length === 0 ? "every app" : `every app but ${words}`;
};

const daysWords = (days: readonly number[] | undefined): string =>
    days === undefined || new Set(days).size === DAYS.length ? "" : ` on ${[...new Set(days)].toSorted((left, right) => left - right).map((day) => DAYS[day]).join(", ")}`;

const minutesWords = (minutes: number): string => `${String(Math.round(minutes))} min`;

export const ruleWords = (rule: PhoneRule, labels?: ReadonlyMap<string, string>): string => {
    const apps = appsWords(rule.apps, labels);
    switch (rule.kind) {
        case "block":
            return `${apps}: closed`;
        case "hours":
            return `${apps}: closed ${rule.from} to ${rule.to}${daysWords(rule.days)}`;
        case "limit":
            return `${apps}: ${minutesWords(rule.minutes)} a day${daysWords(rule.days)}`;
        case "streak":
            return `${apps}: ${minutesWords(rule.minutes)} of unbroken scrolling${rule.act === "stop" ? `, then ${minutesWords(rule.rest)} closed` : ""}`;
    }
};

const ruleTitle = (rule: PhoneRule): string => rule.name ?? ruleWords(rule);

export const closureWords = (closure: Pick<PhoneClosure, "apps">): string => `${appsWords(closure.apps)}: closed for a while`;

// What a phone is held to, for the words a signal or a request about one of them is said in.
export interface PhoneHeldTo {
    readonly rules?: readonly PhoneRule[];
    readonly closures?: readonly PhoneClosure[];
}

/** A rule, or apps closed for a while, in words; its id once it is gone. */
export const titleOf = (id: string, { rules = [], closures = [] }: PhoneHeldTo): string => {
    const rule = rules.find((one) => one.id === id);
    if (rule !== undefined) {
        return ruleTitle(rule);
    }
    const closure = closures.find((one) => one.id === id);
    return closure === undefined ? id : closureWords(closure);
};

const ACTED: Readonly<Record<string, string>> = { stop: "closed it", remind: "said so on the phone", report: "did nothing but report it" };

// How a day's use reads in one line: the apps used longest.
const MOST_USED = 5;
const usageWords = (signal: PhoneSignal): string => {
    const used = [...(signal.usage ?? [])].toSorted((left, right) => right.minutes - left.minutes);
    const total = used.reduce((sum, app) => sum + app.minutes, 0);
    const most = used.slice(0, MOST_USED).map((app) => `${app.label} ${minutesWords(app.minutes)}`);
    return most.length === 0 ? "A day without use" : `${minutesWords(total)} in the day: ${most.join(", ")}`;
};

// What a phone lost or got back, by the name it sends for it; a name a newer app made up is said as it came.
const ACCESS: Readonly<Record<string, string>> = {
    watching: "hearing which app is in front",
    closing: "closing apps",
    notices: "reading notifications",
    touching: "letting an agent work the screen",
    notifying: "showing notifications",
};
const accessWords = (what: string | undefined, now: string): string => (what === undefined ? "" : `: ${ACCESS[what] ?? what} ${now}`);

interface Said {
    readonly signal: PhoneSignal;
    readonly app: string;
    readonly rule: string;
}
const SAID = new Map<string, (said: Said) => string>(
    Object.entries({
        rule_met: ({ signal, app, rule }) =>
            `${app} ${signal.ruleKind === "closure" ? "was opened while closed for a while" : `met ${rule}${signal.minutes === undefined ? "" : ` after ${minutesWords(signal.minutes)}`}`}; the phone ${ACTED[signal.act ?? ""] ?? "acted on it"}`,
        day_usage: ({ signal }) => usageWords(signal),
        app_installed: ({ app }) => `${app} was installed`,
        app_removed: ({ app }) => `${app} was removed`,
        notice_matched: ({ signal, app }) => `A notification from ${app} holds "${signal.phrase ?? "a watched phrase"}"`,
        access_lost: ({ signal }) => `The phone lost an access it works with${accessWords(signal.what, "stopped working")}`,
        access_restored: ({ signal }) => `The phone has an access back${accessWords(signal.what, "works again")}`,
        time_asked: ({ signal, rule }) =>
            `${minutesWords(signal.minutes ?? 0)} more asked for on ${rule}${signal.text === undefined ? "" : `: ${signal.text}`}`,
        management: ({ signal }) => `Management was ${signal.what ?? "changed"} on the phone`,
        phone_silent: () => "The phone has not been heard from",
        phone_back: () => "The phone is back",
    } satisfies Readonly<Record<PhoneSignalKind, (said: Said) => string>>),
);

/** One signal in one line; a kind only a newer app knows is said by its name. A notification's words are left out: they
 *  go beside it, marked as somebody else's. */
export const signalWords = (signal: PhoneSignal, heldTo: PhoneHeldTo = {}): string => {
    const title = titleOf(signal.rule ?? "a rule", heldTo);
    const rule = title === signal.rule || signal.rule === undefined ? title : `"${title}"`;
    return SAID.get(signal.kind)?.({ signal, app: signal.label ?? signal.package ?? "an app", rule }) ?? signal.kind;
};
