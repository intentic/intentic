import {
    PHONE_SIGNAL_KINDS,
    type PhoneAppUse,
    type PhoneSignal,
    type PhoneSignalKind,
} from "@intentic/sandbox-contract/schemas/phone-rules";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { HeldTitle } from "./closureWords";
import type { AppName } from "./phoneApps";
import { minutesWords } from "./phoneRuleWords";

// ONE THING A PHONE REPORTED, as a line of its history: what happened in a few words, and under it what it was about. A
// kind this build does not know is kept and named by its own word, since a newer phone may report more than this knows.

export type SignalTone = `default` | `success` | `warning`;

export interface SignalLine {
    readonly icon: IconName;
    readonly tone: SignalTone;
    readonly title: string;
    readonly detail?: string | undefined;
    /** The day's use of each app, longest first, for the line that opens onto it. */
    readonly usage?: readonly PhoneAppUse[];
}

const isKnown = (kind: string): kind is PhoneSignalKind => PHONE_SIGNAL_KINDS.some((known) => known === kind);

const joined = (...parts: readonly (string | undefined)[]): string | undefined => {
    const said = parts.filter((part) => part !== undefined && part !== ``);
    return said.length === 0 ? undefined : said.join(` · `);
};

const metWords = (act: string | undefined, app: string): string =>
    act === `remind`
        ? t(`phoneRules.signal.reminded`, { app })
        : act === `report`
          ? t(`phoneRules.signal.reported`, { app })
          : t(`phoneRules.signal.closed`, { app });

const managementWords = (what: string | undefined): string =>
    what === `accepted`
        ? t(`phoneRules.signal.managementAccepted`)
        : what === `declined`
          ? t(`phoneRules.signal.managementDeclined`)
          : t(`phoneRules.signal.managementEnded`);

/** How long the phone was in use on the day a signal sums up. */
const usageMinutes = (usage: readonly PhoneAppUse[]): number => usage.reduce((total, app) => total + app.minutes, 0);

// What a line is written from: the signal, the app it names, the rule it names where that still stands, and what to say of
// that rule under a title already naming the app.
interface Told {
    readonly signal: PhoneSignal;
    readonly app: string;
    readonly rule: string | undefined;
    readonly about: string | undefined;
}

const metIcon = (act: string | undefined): IconName => (act === `remind` ? `bell` : act === `report` ? `eye` : `lock`);

// Which part of holding its rules a phone lost or got back: both usually go at once, two lines that would read the same.
const accessWords = (what: string | undefined): string | undefined => {
    switch (what) {
        case `watching`:
            return t(`phoneRules.signal.access.watching`);
        case `closing`:
            return t(`phoneRules.signal.access.closing`);
        case `notices`:
            return t(`phoneRules.signal.access.notices`);
        case `touching`:
            return t(`phoneRules.signal.access.touching`);
        case `notifying`:
            return t(`phoneRules.signal.access.notifying`);
        default:
            return undefined;
    }
};

const LINES: Readonly<Record<PhoneSignalKind, (told: Told) => SignalLine>> = {
    rule_met: ({ signal, app, about }) => ({ icon: metIcon(signal.act), tone: `default`, title: metWords(signal.act, app), detail: about }),
    day_usage: ({ signal }) => {
        const usage = [...(signal.usage ?? [])].sort((left, right) => right.minutes - left.minutes);
        return { icon: `usage`, tone: `default`, title: t(`phoneRules.signal.dayUsage`, { time: minutesWords(usageMinutes(usage)) }), usage };
    },
    app_installed: ({ app }) => ({ icon: `download`, tone: `default`, title: t(`phoneRules.signal.installed`, { app }) }),
    app_removed: ({ app }) => ({ icon: `trash`, tone: `default`, title: t(`phoneRules.signal.removed`, { app }) }),
    notice_matched: ({ signal, app }) => ({
        icon: `envelope`,
        tone: `default`,
        title: t(`phoneRules.signal.noticeMatched`, { app, phrase: signal.phrase ?? `` }),
        detail: joined(signal.title, signal.text),
    }),
    access_lost: ({ signal }) => ({ icon: `exclamation-triangle`, tone: `warning`, title: t(`phoneRules.signal.accessLost`), detail: accessWords(signal.what) }),
    access_restored: ({ signal }) => ({ icon: `check-circle`, tone: `success`, title: t(`phoneRules.signal.accessRestored`), detail: accessWords(signal.what) }),
    time_asked: ({ signal, rule }) => ({
        icon: `clock`,
        tone: `default`,
        title: t(`phoneRules.signal.timeAsked`, { time: minutesWords(signal.minutes ?? 0) }),
        detail: joined(rule, signal.text),
    }),
    management: ({ signal }) => ({ icon: `shield`, tone: signal.what === `accepted` ? `success` : `warning`, title: managementWords(signal.what) }),
    phone_silent: () => ({ icon: `link-broken`, tone: `warning`, title: t(`phoneRules.signal.silent`) }),
    phone_back: () => ({ icon: `mobile`, tone: `success`, title: t(`phoneRules.signal.back`) }),
};

export const signalLine = (signal: PhoneSignal, titleOf: HeldTitle, nameOf: AppName): SignalLine => {
    if (!isKnown(signal.kind)) {
        return { icon: `mobile`, tone: `default`, title: signal.kind.replaceAll(`_`, ` `), detail: joined(signal.label, signal.title, signal.text) };
    }
    const app = signal.label ?? (signal.package === undefined ? t(`phoneRules.signal.anApp`) : nameOf(signal.package));
    const rule = signal.rule === undefined ? undefined : titleOf(signal.rule);
    // A rule named after its one app would only repeat the title; one removed since has no name left to say.
    return LINES[signal.kind]({ signal, app, rule, about: rule === app ? undefined : rule });
};
