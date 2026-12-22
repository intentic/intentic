// A rule in plain words, and what each signal of a phone reads as: the lines the phone's page, the card an agent's change is
// answered on and a save that ran into another are all written from.
import type { PhoneRule, PhoneSignal } from "@intentic/sandbox-contract/schemas/phone-rules";
import { appNames, toldApps, typedPackage } from "./phoneApps";
import { appsWords, daysWords, minutesWords, noticesWords, ruleLine, ruleSentence, ruleTitle } from "./phoneRuleWords";
import { heldTitles } from "./closureWords";
import { signalLine } from "./signalWords";

const YOUTUBE = `com.google.android.youtube`;
const TIKTOK = `com.zhiliaoapp.musically`;
const nameOf = appNames([{ package: `com.example.chess`, label: `Chess` }]);
const limit = (overrides: Partial<Extract<PhoneRule, { kind: `limit` }>> = {}): PhoneRule => ({
    id: `r`,
    kind: `limit`,
    enabled: true,
    apps: { only: [YOUTUBE] },
    act: `stop`,
    minutes: 60,
    ...overrides,
});
const plain = (words: string): string => words.replaceAll(`\u2060`, ``);

test(`minutes read as a length of time`, () => {
    expect([0, 45, 60, 90, 120].map(minutesWords)).toEqual([`0\u00a0min`, `45\u00a0min`, `1\u00a0h`, `1\u00a0h\u00a030\u00a0min`, `2\u00a0h`]);
});

test(`days read as ranges, a week's end running on into its start, and every day says nothing`, () => {
    expect(daysWords(undefined)).toBe(``);
    expect(daysWords([0, 1, 2, 3, 4, 5, 6])).toBe(``);
    expect(plain(daysWords([1, 2, 3, 4, 5]))).toBe(`Mon–Fri`);
    expect(plain(daysWords([0, 1, 2, 3, 4]))).toBe(`Sun–Thu`);
    expect(plain(daysWords([6, 0]))).toBe(`Sat, Sun`);
    expect(plain(daysWords([1, 3, 5]))).toBe(`Mon, Wed, Fri`);
});

test(`apps are called what the phone calls them, then what most phones do, then by their package`, () => {
    expect(appsWords({ only: [`com.example.chess`, YOUTUBE, `org.unknown.app`] }, nameOf)).toBe(`Chess, YouTube, and org.unknown.app`);
    expect(appsWords({ except: [] }, nameOf)).toBe(`Every app`);
    expect(appsWords({ except: [YOUTUBE] }, nameOf)).toBe(`Every app except: YouTube`);
});

test(`a long list of apps is counted on a row and named whole where a yes is given on it`, () => {
    const apps = { only: [`a.a`, `b.b`, `c.c`, `d.d`, `e.e`] };
    expect(appsWords(apps, nameOf)).toBe(`a.a, b.b, c.c, and 2 more`);
    expect(appsWords(apps, nameOf, true)).toBe(`a.a, b.b, c.c, d.d, and e.e`);
});

test(`each kind says what it holds its apps to, one allowance over several of them said as one`, () => {
    expect(ruleSentence(limit())).toBe(`1\u00a0h a day, then closed`);
    expect(plain(ruleSentence(limit({ apps: { only: [YOUTUBE, TIKTOK] }, act: `remind`, days: [1, 2, 3, 4, 5] })))).toBe(
        `1\u00a0h a day together, then a reminder · Mon–Fri`,
    );
    expect(ruleSentence({ id: `n`, kind: `hours`, enabled: true, apps: { except: [] }, act: `stop`, from: `21:30`, to: `07:00` })).toBe(
        `Closed from 21:30 to 07:00`,
    );
    expect(ruleSentence({ id: `s`, kind: `streak`, enabled: true, apps: { only: [TIKTOK] }, act: `stop`, minutes: 10, rest: 15 })).toBe(
        `10\u00a0min of unbroken scrolling, then closed for 15\u00a0min`,
    );
    expect(ruleSentence({ id: `b`, kind: `block`, enabled: true, apps: { only: [TIKTOK] }, act: `report` })).toBe(`Reported whenever opened`);
});

test(`a named rule is called by its name and says its apps under it`, () => {
    const named = limit({ name: `Evenings` });
    expect([ruleTitle(named, nameOf), ruleLine(named, nameOf)]).toEqual([`Evenings`, `YouTube · 1\u00a0h a day, then closed`]);
    expect([ruleTitle(limit(), nameOf), ruleLine(limit(), nameOf)]).toEqual([`YouTube`, `1\u00a0h a day, then closed`]);
});

test(`watched notifications say their words, and their apps only when they are not all of them`, () => {
    expect(noticesWords({ apps: { except: [] }, phrases: [`gift card`] }, nameOf)).toBe(`“gift card”`);
    expect(noticesWords({ apps: { only: [YOUTUBE] }, phrases: [`gift card`, `the code`] }, nameOf)).toBe(`YouTube · “gift card” and “the code”`);
});

const signal = (said: Omit<PhoneSignal, `seq` | `at`>): PhoneSignal => ({ seq: 1, at: 1, ...said });

test(`the apps a phone named are read off its facts and its signals, the last name an app went by`, () => {
    const told = toldApps(undefined, [
        signal({ kind: `rule_met`, package: `a.b`, label: `New name` }),
        signal({
            kind: `day_usage`,
            usage: [
                { package: `a.b`, label: `Old name`, minutes: 3 },
                { package: `c.d`, label: `c.d`, minutes: 1 },
            ],
        }),
    ]);
    // An app the phone could only name by its package has told nobody a name.
    expect(told).toEqual([{ package: `a.b`, label: `New name` }]);
});

test(`only what can be a package name is taken as one typed by hand`, () => {
    expect(typedPackage(` com.example.chess `)).toBe(`com.example.chess`);
    expect([`chess`, `com.`, `com.example chess`, `1.2`].map(typedPackage)).toEqual([undefined, undefined, undefined, undefined]);
});

test(`a signal says what happened, and which rule it was where the app alone does not`, () => {
    const closed = { id: `c1`, apps: { only: [TIKTOK] }, from: 0, until: 1, by: `agent` as const };
    const titleOf = heldTitles([limit(), limit({ id: `pair`, apps: { only: [YOUTUBE, TIKTOK] } })], [closed], nameOf);
    // Apps closed for a while are named by their apps, as a rule nobody named is.
    expect(signalLine(signal({ kind: `rule_met`, ruleKind: `closure`, act: `stop`, rule: `c1`, package: YOUTUBE }), titleOf, nameOf).detail).toBe(`TikTok`);
    expect(signalLine(signal({ kind: `rule_met`, act: `stop`, rule: `r`, package: YOUTUBE }), titleOf, nameOf)).toMatchObject({
        title: `YouTube closed`,
        detail: undefined,
    });
    expect(signalLine(signal({ kind: `rule_met`, act: `stop`, rule: `pair`, package: YOUTUBE }), titleOf, nameOf)).toMatchObject({
        detail: `YouTube and TikTok`,
    });
    // A rule removed since has no name left to say; a request for time names its rule even where the title names no app.
    expect(signalLine(signal({ kind: `rule_met`, act: `stop`, rule: `gone`, package: YOUTUBE }), titleOf, nameOf).detail).toBeUndefined();
    expect(signalLine(signal({ kind: `time_asked`, rule: `r`, minutes: 40, text: `The final` }), titleOf, nameOf).detail).toBe(`YouTube · The final`);
    expect(signalLine(signal({ kind: `management`, what: `released` }), titleOf, nameOf)).toMatchObject({ title: `Management ended`, tone: `warning` });
});

test(`a day's use is one line, its apps the longest first`, () => {
    const line = signalLine(
        signal({
            kind: `day_usage`,
            usage: [
                { package: `a`, label: `A`, minutes: 5 },
                { package: `b`, label: `B`, minutes: 70 },
            ],
        }),
        () => undefined,
        nameOf,
    );
    expect(line.title).toBe(`1\u00a0h\u00a015\u00a0min on the phone`);
    expect(line.usage?.map((app) => app.label)).toEqual([`B`, `A`]);
});

test(`a kind this build does not know is kept and called by its own word`, () => {
    expect(signalLine(signal({ kind: `screen_shared`, text: `with a laptop` }), () => undefined, nameOf)).toMatchObject({
        title: `screen shared`,
        detail: `with a laptop`,
    });
});

test(`a phone that lost two things at once says which, on lines that would otherwise read the same`, () => {
    const lost = (what: string) => signalLine({ seq: 1, at: 0, kind: `access_lost`, what }, () => undefined, nameOf);
    expect([lost(`watching`), lost(`closing`)].map(({ title, detail }) => [title, detail])).toEqual([
        [`Stopped holding its rules`, `Hearing which app is in front`],
        [`Stopped holding its rules`, `Closing apps`],
    ]);
    expect(lost(`something newer`).detail).toBeUndefined();
});
