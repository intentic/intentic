import type { PhoneAct, PhoneApps, PhoneRule, PhoneRuleKind } from "@intentic/sandbox-contract/schemas/phone-rules";
import { namedApps } from "./phoneApps";

// A RULE AS IT IS EDITED: every kind's answers held at once, so changing the kind while writing one loses nothing typed,
// and only the kind's own are written when it is saved.

export interface RuleDraft {
    readonly id: string;
    readonly kind: PhoneRuleKind;
    readonly name: string;
    readonly enabled: boolean;
    /** Whether the apps named are the ones it holds, or the only ones it leaves out. */
    readonly choice: `only` | `except`;
    readonly apps: readonly string[];
    readonly act: PhoneAct;
    readonly from: string;
    readonly to: string;
    readonly days: readonly number[];
    readonly minutes: number;
    readonly streak: number;
    readonly rest: number;
}

const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export const LIMIT_MINUTES = { min: 1, max: 1440 } as const;
export const STREAK_MINUTES = { min: 1, max: 240 } as const;

/** An id no rule of the list has: `rule-1`, `rule-2`, the first free. */
const freeRuleId = (rules: readonly PhoneRule[]): string => {
    const taken = new Set(rules.map((rule) => rule.id));
    let next = rules.length + 1;
    while (taken.has(`rule-${next}`)) {
        next += 1;
    }
    return `rule-${next}`;
};

/** A rule not written yet, on the answers most rules have. */
export const newDraft = (rules: readonly PhoneRule[]): RuleDraft => ({
    id: freeRuleId(rules),
    kind: `limit`,
    name: ``,
    enabled: true,
    choice: `only`,
    apps: [],
    act: `stop`,
    from: `21:30`,
    to: `07:00`,
    days: EVERY_DAY,
    minutes: 60,
    streak: 10,
    rest: 15,
});

export const draftOf = (rule: PhoneRule): RuleDraft => {
    const blank = newDraft([]);
    return {
        ...blank,
        id: rule.id,
        kind: rule.kind,
        name: rule.name ?? ``,
        enabled: rule.enabled,
        choice: `only` in rule.apps ? `only` : `except`,
        apps: namedApps(rule.apps),
        act: rule.act,
        days: rule.kind === `hours` || rule.kind === `limit` ? (rule.days ?? EVERY_DAY) : blank.days,
        from: rule.kind === `hours` ? rule.from : blank.from,
        to: rule.kind === `hours` ? rule.to : blank.to,
        minutes: rule.kind === `limit` ? rule.minutes : blank.minutes,
        streak: rule.kind === `streak` ? rule.minutes : blank.streak,
        rest: rule.kind === `streak` ? rule.rest : blank.rest,
    };
};

const within = (minutes: number, { min, max }: { readonly min: number; readonly max: number }): boolean =>
    Number.isInteger(minutes) && minutes >= min && minutes <= max;

/** What still has to be answered before the rule can be saved, or nothing. */
export type DraftGap = `apps` | `hours` | `days` | `minutes`;

export const draftGap = (draft: RuleDraft): DraftGap | undefined => {
    if (draft.choice === `only` && draft.apps.length === 0) {
        return `apps`;
    }
    if (draft.kind === `hours` && (draft.from === `` || draft.to === ``)) {
        return `hours`;
    }
    if ((draft.kind === `hours` || draft.kind === `limit`) && draft.days.length === 0) {
        return `days`;
    }
    if (draft.kind === `limit` && !within(draft.minutes, LIMIT_MINUTES)) {
        return `minutes`;
    }
    if (draft.kind === `streak` && !(within(draft.streak, STREAK_MINUTES) && within(draft.rest, STREAK_MINUTES))) {
        return `minutes`;
    }
    return undefined;
};

/** The rule a draft writes: its kind's own answers alone, a blank name and every day left unsaid. */
export const ruleFrom = (draft: RuleDraft): PhoneRule => {
    const apps: PhoneApps = draft.choice === `only` ? { only: [...draft.apps] } : { except: [...draft.apps] };
    const name = draft.name.trim();
    const base = { id: draft.id, enabled: draft.enabled, apps, act: draft.act, ...(name === `` ? {} : { name }) };
    const days = draft.days.length === EVERY_DAY.length ? {} : { days: [...draft.days].sort((left, right) => left - right) };
    switch (draft.kind) {
        case `block`:
            return { ...base, kind: `block` };
        case `hours`:
            return { ...base, kind: `hours`, from: draft.from, to: draft.to, ...days };
        case `limit`:
            return { ...base, kind: `limit`, minutes: draft.minutes, ...days };
        case `streak`:
            return { ...base, kind: `streak`, minutes: draft.streak, rest: draft.rest };
    }
};

/** The rules with one written: in its place when it was there, first when it is new. */
export const withRule = (rules: readonly PhoneRule[], rule: PhoneRule): PhoneRule[] =>
    rules.some((each) => each.id === rule.id) ? rules.map((each) => (each.id === rule.id ? rule : each)) : [rule, ...rules];

export const withoutRule = (rules: readonly PhoneRule[], id: string): PhoneRule[] => rules.filter((rule) => rule.id !== id);
