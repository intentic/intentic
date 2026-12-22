import type { PhoneAct, PhoneApps, PhoneReport, PhoneRule, PhoneRuleKind } from "@intentic/sandbox-contract/schemas/phone-rules";
import { formatList, formatWeekday, weekStart } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type AppName, namedApps } from "./phoneApps";

// A RULE IN PLAIN WORDS, for its row, for what an opened request asks about and for what a save ran into. Two parts that
// stand by themselves, the apps and what holds for them, so no language has to bend an app's name into a sentence.

const HOUR = 60;
const WEEK: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/** Minutes as a length of time: "45 min", "2 h", "1 h 30 min", never broken over two lines. */
export const minutesWords = (minutes: number): string => {
    const whole = Math.max(0, Math.round(minutes));
    const hours = Math.floor(whole / HOUR);
    const rest = whole % HOUR;
    const words =
        hours === 0
            ? t(`phoneRules.words.minutes`, { count: rest })
            : rest === 0
              ? t(`phoneRules.words.hours`, { count: hours })
              : t(`phoneRules.words.hoursMinutes`, { hours, minutes: rest });
    return words.replaceAll(` `, `\u00a0`);
};

// 7 January 2024 was a Sunday, so day `n` of that week is a moment a weekday's name is read from; noon, clear of any clock change.
const dayAt = (day: number): number => new Date(2024, 0, 7 + day, 12).getTime();
export const dayWord = (day: number): string => formatWeekday(dayAt(day));

/** The week's days in the order the reader's calendar starts them. */
export const weekDays = (): readonly number[] => {
    const first = weekStart();
    return WEEK.map((day) => (day + first) % 7);
};

/** The days a rule holds, as a range where they follow each other ("Mon–Fri"); nothing for every day. */
export const daysWords = (days: readonly number[] | undefined): string => {
    const held = new Set(days ?? WEEK);
    if (held.size === WEEK.length) {
        return ``;
    }
    const runs: number[][] = [];
    // From Monday, so a weekend reads as one stretch wherever the reader's week starts.
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
        if (!held.has(day)) {
            continue;
        }
        const last = runs.at(-1);
        if (last !== undefined && (last.at(-1)! + 1) % 7 === day) {
            last.push(day);
        } else {
            runs.push([day]);
        }
    }
    // Sunday runs on into Monday: nights before a working day are "Sun–Thu", not "Mon–Thu, Sun".
    if (runs.length > 1 && runs[0]![0] === 1 && runs.at(-1)!.at(-1) === 0) {
        runs[0] = [...runs.pop()!, ...runs[0]!];
    }
    // A word joiner after the dash, so a range never breaks over two lines.
    return runs.flatMap((run) => (run.length > 2 ? [`${dayWord(run[0]!)}–\u2060${dayWord(run.at(-1)!)}`] : run.map(dayWord))).join(`, `);
};

// Past this many, the rest is a count: a rule over thirty apps is still one line.
const NAMED = 3;

const shortList = (names: readonly string[]): string =>
    names.length <= NAMED + 1
        ? formatList(names)
        : formatList([...names.slice(0, NAMED), t(`phoneRules.words.moreApps`, { count: names.length - NAMED }, names.length - NAMED)]);

/** The apps a rule is about: "YouTube and TikTok", "Every app", "Every app except: Phone, Maps". `whole` names every one of them. */
export const appsWords = (apps: PhoneApps, nameOf: AppName, whole = false): string => {
    const names = namedApps(apps).map(nameOf);
    const listed = whole ? formatList(names) : shortList(names);
    if (`only` in apps) {
        return listed;
    }
    return names.length === 0 ? t(`phoneRules.words.everyApp`) : t(`phoneRules.words.everyAppBut`, { apps: listed });
};

export const kindWords = (): Readonly<Record<PhoneRuleKind, string>> => ({
    block: t(`phoneRules.kind.block`),
    hours: t(`phoneRules.kind.hours`),
    limit: t(`phoneRules.kind.limit`),
    streak: t(`phoneRules.kind.streak`),
});

export const actWords = (): Readonly<Record<PhoneAct, string>> => ({
    stop: t(`phoneRules.act.stop`),
    remind: t(`phoneRules.act.remind`),
    report: t(`phoneRules.act.report`),
});

const manyApps = (apps: PhoneApps): boolean => !(`only` in apps) || apps.only.length > 1;

const heldWords = (rule: PhoneRule): string => {
    switch (rule.kind) {
        case `block`:
            return { stop: t(`phoneRules.block.stop`), remind: t(`phoneRules.block.remind`), report: t(`phoneRules.block.report`) }[rule.act];
        case `hours`: {
            const between = { from: rule.from, to: rule.to };
            return {
                stop: t(`phoneRules.hours.stop`, between),
                remind: t(`phoneRules.hours.remind`, between),
                report: t(`phoneRules.hours.report`, between),
            }[rule.act];
        }
        case `limit`: {
            const time = { time: minutesWords(rule.minutes) };
            // One allowance over all of a rule's apps, which only a rule with several has to say.
            const allowed = manyApps(rule.apps) ? t(`phoneRules.limit.together`, time) : t(`phoneRules.limit.each`, time);
            return {
                stop: t(`phoneRules.limit.stop`, { allowed }),
                remind: t(`phoneRules.limit.remind`, { allowed }),
                report: t(`phoneRules.limit.report`, { allowed }),
            }[rule.act];
        }
        case `streak`: {
            const time = { time: minutesWords(rule.minutes), rest: minutesWords(rule.rest) };
            return {
                stop: t(`phoneRules.streak.stop`, time),
                remind: t(`phoneRules.streak.remind`, time),
                report: t(`phoneRules.streak.report`, time),
            }[rule.act];
        }
    }
};

/** What a rule holds its apps to, with its days: "Closed from 21:30 to 07:00 · Mon–Fri". */
export const ruleSentence = (rule: PhoneRule): string => {
    const days = rule.kind === `hours` || rule.kind === `limit` ? daysWords(rule.days) : ``;
    return days === `` ? heldWords(rule) : `${heldWords(rule)} · ${days}`;
};

/** What a rule is called: the name a person gave it, else its apps. */
export const ruleTitle = (rule: PhoneRule, nameOf: AppName, whole = false): string => rule.name ?? appsWords(rule.apps, nameOf, whole);

/** The line under that name: what holds, and for a named rule which apps it holds for. */
export const ruleLine = (rule: PhoneRule, nameOf: AppName, whole = false): string =>
    rule.name === undefined ? ruleSentence(rule) : `${appsWords(rule.apps, nameOf, whole)} · ${ruleSentence(rule)}`;

/** One of a phone's rules by its id, the organisation's among them. */
export const ruleOf = (rules: readonly PhoneRule[], id: string): PhoneRule | undefined => rules.find((rule) => rule.id === id);

/** The notifications a phone reports: the phrases it looks for, and the apps it looks in when they are not all of them. */
export const noticesWords = (notices: NonNullable<PhoneReport[`notices`]>, nameOf: AppName): string => {
    const phrases = shortList(notices.phrases.map((phrase) => t(`phoneRules.words.quoted`, { phrase })));
    const everywhere = `except` in notices.apps && notices.apps.except.length === 0;
    return everywhere ? phrases : `${appsWords(notices.apps, nameOf)} · ${phrases}`;
};
