// The days a rule holds, a package typed by hand, and what each signal of a phone reads as.
import type { PhoneRule, PhoneSignal } from "@intentic/sandbox-contract/schemas/phone-rules";
import { appNames, typedPackage } from "./phoneApps";
import { daysWords } from "./phoneRuleWords";
import { heldTitles } from "./closureWords";
import { signalLine } from "./signalWords";

const YOUTUBE = `com.google.android.youtube`;
const TIKTOK = `com.zhiliaoapp.musically`;
const nameOf = appNames([]);
const limit = (id: string, ...apps: string[]): PhoneRule => ({ id, kind: `limit`, enabled: true, apps: { only: apps }, act: `stop`, minutes: 60 });
const plain = (words: string): string => words.replaceAll(`\u2060`, ``);

test(`days read as ranges, a week's end running on into its start, and every day says nothing`, () => {
    expect(daysWords(undefined)).toBe(``);
    expect(daysWords([0, 1, 2, 3, 4, 5, 6])).toBe(``);
    expect(plain(daysWords([1, 2, 3, 4, 5]))).toBe(`Mon–Fri`);
    expect(plain(daysWords([0, 1, 2, 3, 4]))).toBe(`Sun–Thu`);
    expect(plain(daysWords([6, 0]))).toBe(`Sat, Sun`);
    expect(plain(daysWords([1, 3, 5]))).toBe(`Mon, Wed, Fri`);
});

const signal = (said: Omit<PhoneSignal, `seq` | `at`>): PhoneSignal => ({ seq: 1, at: 1, ...said });

test(`only what can be a package name is taken as one typed by hand`, () => {
    expect(typedPackage(` com.example.chess `)).toBe(`com.example.chess`);
    expect([`chess`, `com.`, `com.example chess`, `1.2`].map(typedPackage)).toEqual([undefined, undefined, undefined, undefined]);
});

test(`a signal says what happened, and which rule it was where the app alone does not`, () => {
    const closed = { id: `c1`, apps: { only: [TIKTOK] }, from: 0, until: 1, by: `agent` as const };
    const titleOf = heldTitles([limit(`r`, YOUTUBE), limit(`pair`, YOUTUBE, TIKTOK)], [closed], nameOf);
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

test(`a kind this build does not know is kept and called by its own word`, () => {
    expect(signalLine(signal({ kind: `screen_shared`, text: `with a laptop` }), () => undefined, nameOf)).toMatchObject({
        title: `screen shared`,
        detail: `with a laptop`,
    });
});
