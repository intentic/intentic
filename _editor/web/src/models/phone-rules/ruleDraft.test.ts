import type { PhoneRule } from "@intentic/sandbox-contract/schemas/phone-rules";
import { configChanges, ruleChanges } from "./configChanges";
import { appNames } from "./phoneApps";
import { draftGap, draftOf, newDraft, ruleFrom, withoutRule, withRule } from "./ruleDraft";

// A rule as it is edited and written back, and what changed between two readings of a phone's rules in the words they are
// answered on.

const YOUTUBE = `com.google.android.youtube`;
const nameOf = appNames([]);
const videos: PhoneRule = { id: `videos`, kind: `limit`, enabled: true, apps: { only: [YOUTUBE] }, act: `stop`, minutes: 60 };
const night: PhoneRule = {
    id: `night`,
    kind: `hours`,
    name: `Night`,
    enabled: true,
    apps: { except: [YOUTUBE] },
    act: `remind`,
    from: `21:30`,
    to: `07:00`,
    days: [1, 2],
};
const feeds: PhoneRule = { id: `feeds`, kind: `streak`, enabled: false, apps: { only: [`a.b`, `c.d`] }, act: `stop`, minutes: 10, rest: 15 };

test.each([videos, night, feeds])(`$kind survives being opened and saved untouched`, (rule) => {
    expect(ruleFrom(draftOf(rule))).toEqual(rule);
});

test(`a kind changed mid-edit keeps what was typed, and only the kind kept is written`, () => {
    const turned = { ...draftOf(videos), kind: `block` } as const;
    expect(ruleFrom(turned)).toEqual({ id: `videos`, kind: `block`, enabled: true, apps: { only: [YOUTUBE] }, act: `stop` });
    expect(ruleFrom({ ...turned, kind: `limit` })).toEqual(videos);
});

test(`a draft says what it still lacks`, () => {
    const blank = newDraft([]);
    expect(draftGap(blank)).toBe(`apps`);
    expect(draftGap({ ...blank, choice: `except` })).toBeUndefined();
    const filled = { ...blank, apps: [YOUTUBE] };
    expect(draftGap({ ...filled, days: [] })).toBe(`days`);
    expect(draftGap({ ...filled, minutes: 0 })).toBe(`minutes`);
    expect(draftGap({ ...filled, kind: `hours`, from: `` })).toBe(`hours`);
    // The unbroken minutes are answered for by their own kind alone.
    expect(draftGap({ ...filled, streak: 0 })).toBeUndefined();
});

test(`a new rule goes first under an id nothing has, a changed one keeps its place`, () => {
    const taken = { ...feeds, id: `rule-3` };
    expect(newDraft([videos, taken]).id).toBe(`rule-4`);
    expect(withRule([videos, night], feeds).map((rule) => rule.id)).toEqual([`feeds`, `videos`, `night`]);
    expect(withRule([videos, night], { ...night, name: `Later` })[1]).toMatchObject({ name: `Later` });
    expect(withoutRule([videos, night], `videos`)).toEqual([night]);
});

test(`added, removed and changed rules each say so, a changed one what it was`, () => {
    expect(
        ruleChanges(
            [videos, night],
            [
                { ...videos, minutes: 90 },
                { ...feeds, enabled: true },
            ],
            nameOf,
        ),
    ).toEqual([
        `Changed: YouTube. 1\u00a0h a day, then closed → 1\u00a0h\u00a030\u00a0min a day, then closed`,
        `Added: a.b and c.d. 10\u00a0min of unbroken scrolling, then closed for 15\u00a0min`,
        `Removed: Night. Every app except: YouTube · A reminder when opened from 21:30 to 07:00 · Mon, Tue`,
    ]);
});

test(`a rule switched off beside another change of it says both, and one added switched off says that`, () => {
    expect(ruleChanges([videos], [{ ...videos, minutes: 61, enabled: false }, feeds], nameOf)).toEqual([
        `Changed: YouTube. 1\u00a0h a day, then closed → 1\u00a0h\u00a01\u00a0min a day, then closed`,
        `YouTube: off`,
        `Added: a.b and c.d. 10\u00a0min of unbroken scrolling, then closed for 15\u00a0min`,
        `a.b and c.d: off`,
    ]);
});

test(`an app swapped far down a long list is named`, () => {
    const apps = [`a.a`, `b.b`, `c.c`, `d.d`, `e.e`];
    const [line] = ruleChanges([{ ...videos, apps: { only: apps } }], [{ ...videos, apps: { only: [...apps.slice(0, 4), `f.f`] } }], nameOf);
    expect(line).toContain(`e.e`);
    expect(line).toContain(`f.f`);
});

test(`the rest of a phone's record says what it became, and an unchanged one nothing`, () => {
    const before = { managed: false, rules: [videos], report: { usage: false, apps: false }, agent: { minutesPerDay: 0, tighten: false } };
    expect(configChanges(before, structuredClone(before), nameOf)).toEqual([]);
    expect(
        configChanges(
            before,
            { ...before, managed: true, user: `jo@acme.dev`, report: { ...before.report, usage: true }, agent: { minutesPerDay: 30, tighten: true } },
            nameOf,
        ),
    ).toEqual([
        `Time in each app, once a day: on`,
        `Give more time: 30\u00a0min`,
        `Add rules and lower minutes: on`,
        `Phone’s user: jo@acme.dev`,
        `Managed: on`,
    ]);
});
