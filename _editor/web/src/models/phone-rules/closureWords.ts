import type { PhoneClosure, PhoneRule } from "@intentic/sandbox-contract/schemas/phone-rules";
import { formatClock } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { AppName } from "./phoneApps";
import { appsWords, minutesWords, ruleOf, ruleTitle } from "./phoneRuleWords";

// APPS CLOSED FOR A WHILE, in words. More time is asked for and given on one as on a rule, by its id, so whatever names a
// rule by its id has to know them too.

const left = (from: number, until: number): string => minutesWords(Math.ceil((until - from) / 60_000));

/** The closures that are not over: standing first, then the ones still to come, each by when it ends or begins. */
export const closuresNow = (closures: readonly PhoneClosure[], now: number): readonly PhoneClosure[] =>
    closures.filter((closure) => closure.until > now).sort((one, other) => one.from - other.from || one.until - other.until);

/** When it holds: "Until 18:00, 23 min left", or "17:05–18:00, in 4 min" before it begins. */
export const closureWhen = (closure: PhoneClosure, now: number): string =>
    closure.from <= now
        ? t(`phoneRules.closures.until`, { until: formatClock(closure.until), left: left(now, closure.until) })
        : t(`phoneRules.closures.soon`, { from: formatClock(closure.from), until: formatClock(closure.until), wait: left(now, closure.from) });

export type HeldTitle = (id: string) => string | undefined;

/** What a rule, or apps closed for a while, is called by its id; nothing for one that is gone. */
export const heldTitles =
    (rules: readonly PhoneRule[], closures: readonly PhoneClosure[], nameOf: AppName): HeldTitle =>
    (id) => {
        const rule = ruleOf(rules, id);
        if (rule !== undefined) {
            return ruleTitle(rule, nameOf);
        }
        const closure = closures.find((each) => each.id === id);
        return closure === undefined ? undefined : appsWords(closure.apps, nameOf);
    };
