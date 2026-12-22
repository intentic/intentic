import { randomUUID } from "node:crypto";
import { minutesGiven, withinBounds } from "@intentic/sandbox-contract/policy/devices/phone-bounds";
import type { PhoneException, PhoneRule, PhoneTimeAnswer, PhoneTimeAsk } from "@intentic/sandbox-contract/schemas/phone-rules";
import { opt } from "../../opt.js";
import { phoneTimeAnswered, phoneTimeAsked, phoneTimeSettled } from "../../push/notifications.js";
import { type Audience, OPERATORS, peopleAudience } from "../../push/push-audience.js";
import { isOrgRule } from "./phone-policy.js";
import type { PhoneRecords } from "./phone-records.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import { freshRecord, type PhoneRecord } from "./phone-rules-store.js";
import { ruleTitle } from "./phone-words.js";

/* More time on a rule: given within the manager's bounds, else asked of them, and taken back. */

const MINUTE_MS = 60_000;
// How long time that ran out stays on record: past any day it could still count towards.
const EXCEPTION_KEPT_MS = 2 * 24 * 60 * MINUTE_MS;
const EXCEPTIONS_KEPT = 200;
const ASKS_KEPT = 50;

export interface TimeAsk {
    readonly rule: string;
    readonly minutes: number;
    readonly why?: string | undefined;
}

export interface PhoneTime {
    // More time on one rule. `manages`: a person who manages the phone gives it, past any bound. `who` is recorded on a
    // request that waits: an address, `phone` or `agent`. Whether the asker may see the phone is for whoever calls to ask first.
    readonly time: (id: string, ask: TimeAsk, by: { readonly manages: boolean; readonly who: string }) => Promise<PhoneTimeAnswer>;
    readonly answer: (id: string, ask: string, answer: { readonly give: boolean; readonly minutes?: number | undefined }) => Promise<PhoneRecord>;
    readonly endTime: (id: string, exception: string) => Promise<PhoneRecord>;
}

const ruleOf = (record: PhoneRecord, id: string): PhoneRule => {
    if (isOrgRule(id)) {
        throw new PhoneRulesRefused("forbidden", "That rule is the organisation's: nobody here lifts it.");
    }
    const rule = record.config.rules.find((one) => one.id === id);
    if (rule === undefined) {
        throw new PhoneRulesRefused("missing", "That rule is no longer on this phone.");
    }
    return rule;
};

// A rule in words, or its id once it is gone.
const titleIn = (record: PhoneRecord, id: string): string => {
    const rule = record.config.rules.find((one) => one.id === id);
    return rule === undefined ? id : ruleTitle(rule);
};

// The rule lifted from `at`, or from the end of the time already given on it.
const lifted = (
    record: PhoneRecord,
    { minutes, ...given }: Omit<PhoneException, "id" | "from" | "until"> & { readonly minutes: number },
    at: number,
): { readonly record: PhoneRecord; readonly until: number } => {
    const from = Math.max(at, ...record.exceptions.filter((one) => one.rule === given.rule).map((one) => one.until));
    const until = from + minutes * MINUTE_MS;
    const kept = record.exceptions.filter((one) => one.until > at - EXCEPTION_KEPT_MS).slice(1 - EXCEPTIONS_KEPT);
    return { record: { ...record, exceptions: [...kept, { ...given, id: randomUUID(), from, until }], asks: record.asks.filter((ask) => ask.rule !== given.rule) }, until };
};

const answered = (): PhoneRulesRefused => new PhoneRulesRefused("stale", "Somebody answered that already.");

export const createPhoneTime = (deps: PhoneRulesDeps, { known, change }: Pick<PhoneRecords, "known" | "change">): PhoneTime => {
    const settleAsks = (id: string, asks: readonly PhoneTimeAsk[]): void => {
        for (const ask of asks) {
            deps.withdraw(phoneTimeSettled(id, ask.id));
        }
    };

    const userAudience = async (record: PhoneRecord): Promise<Audience> => {
        const user = record.config.user ?? (await deps.ownerEmail());
        return user === undefined ? OPERATORS : peopleAudience([user]);
    };

    const time: PhoneTime["time"] = async (id, { rule, minutes, why }, { manages, who }) => {
        const current = (await known(id)) ?? freshRecord();
        ruleOf(current, rule);
        // An unmanaged phone's rules are its user's own, so asking for time on one is giving it.
        const manager = manages || !current.config.managed;
        const midnight = await deps.dayStart(deps.now());
        let answer: PhoneTimeAnswer = { outcome: "asked" };
        let ask: PhoneTimeAsk | undefined;
        let settled: readonly PhoneTimeAsk[] = [];
        // Weighed inside the write, so two requests at once cannot both fit what is left of the day.
        const record = await change(id, (before) => {
            settled = before.asks.filter((one) => one.rule === rule);
            if (manager || withinBounds(before.config.agent, minutesGiven(before.exceptions, midnight), minutes)) {
                const given = lifted(before, { rule, minutes, by: manager ? "manager" : "agent", ...opt("why", why) }, deps.now());
                answer = { outcome: "given", until: given.until };
                return given.record;
            }
            answer = { outcome: "asked" };
            ask = { id: randomUUID(), rule, minutes, at: deps.now(), by: who, ...opt("why", why) };
            return { ...before, asks: [...before.asks.filter((one) => one.rule !== rule), ask].slice(-ASKS_KEPT) };
        });
        settleAsks(id, settled);
        if (ask !== undefined) {
            deps.notify(phoneTimeAsked(id, ask, titleIn(record, rule)), OPERATORS);
        }
        return answer;
    };

    const answer: PhoneTime["answer"] = async (id, askId, { give, minutes }) => {
        const current = await known(id);
        const ask = current?.asks.find((one) => one.id === askId);
        if (current === undefined || ask === undefined) {
            throw answered();
        }
        const given = minutes ?? ask.minutes;
        const written = await change(id, (before) => {
            if (!before.asks.some((one) => one.id === askId)) {
                throw answered();
            }
            return give
                ? lifted(before, { rule: ruleOf(before, ask.rule).id, minutes: given, by: "manager", ...opt("why", ask.why) }, deps.now()).record
                : { ...before, asks: before.asks.filter((one) => one.id !== askId) };
        });
        settleAsks(id, [ask]);
        deps.notify(phoneTimeAnswered(id, ask, titleIn(current, ask.rule), give ? given : undefined), await userAudience(current));
        return written;
    };

    const endTime: PhoneTime["endTime"] = async (id, exception) => {
        await known(id);
        const at = deps.now();
        // What was used of it stays on the day's count; time not begun yet leaves none.
        return change(id, (before) => ({
            ...before,
            exceptions: before.exceptions.flatMap((one) => (one.id !== exception || one.until <= at ? [one] : one.from >= at ? [] : [{ ...one, until: at }])),
        }));
    };

    return { time, answer, endTime };
};
