import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import { batteryLow, phoneRowOf } from "./phoneRows";

const facts = (paused = false): NonNullable<PhoneSummary[`facts`]> => ({
    device: `Google Pixel 8`,
    android: `16`,
    sdk: 36,
    build: `direct`,
    paused,
    access: { accessibility: true, notifications: false, screenCapture: `accessibility` },
    folders: [],
    apps: [],
    battery: { level: 81.4, charging: true },
});
const phone = (overrides: Partial<PhoneSummary>): PhoneSummary => ({ id: `pixel`, platform: `android`, online: false, wake: `ready`, ...overrides });

test(`asleep is calm when the sandbox can wake it, and a warning with the way out when it cannot`, () => {
    expect(phoneRowOf(phone({ lastSeen: 1, facts: facts() }))).toMatchObject({ state: `asleep`, tone: `neutral`, glyph: `moon`, wants: undefined });
    // What is missing is done on its card, so that is what it opens; a phone nothing can wake has nothing to finish there.
    expect(phoneRowOf(phone({ lastSeen: 1, facts: facts(), wake: `register` }))).toMatchObject({
        state: `unreachable`,
        tone: `warning`,
        wants: `Finish setting up waking`,
        fixedOnCard: true,
    });
    expect(phoneRowOf(phone({ lastSeen: 1, facts: facts(), wake: `none` }))).toMatchObject({
        wants: `Answers only while its app is open`,
        fixedOnCard: false,
    });
});

test(`the person's pause wins over everything, and a phone never seen says how to pair it`, () => {
    expect(phoneRowOf(phone({ online: true, lastSeen: 1, facts: facts(true) }))).toMatchObject({ state: `paused`, tone: `warning`, glyph: `pause` });
    expect(phoneRowOf(phone({ wake: `none` }))).toMatchObject({ state: `never paired`, wants: `Scan its code to connect it`, fixedOnCard: true });
});

test(`a phone the sandbox holds a pairing for is not "never paired" just because it has not connected since a restart`, () => {
    // The hub remembers nothing across a restart: no lastSeen, no facts, but the enrollment is on disk.
    expect(phoneRowOf(phone({ paired: true, wake: `ready` }))).toMatchObject({ state: `asleep`, tone: `neutral`, battery: undefined });
    expect(phoneRowOf(phone({ paired: true, wake: `none` }))).toMatchObject({ state: `unreachable`, tone: `warning` });
    expect(phoneRowOf(phone({ paired: false, wake: `none` }))).toMatchObject({ state: `never paired` });
});

test(`what the row draws without words is in words on its hover`, () => {
    const now = 3 * 60 * 60_000;
    const { tip, battery } = phoneRowOf(phone({ lastSeen: 60 * 60_000, facts: facts() }), now);
    expect(battery).toEqual({ level: 81, charging: true });
    expect(tip.title).toBe(`Google Pixel 8`);
    expect((tip.rows ?? []).map((row) => row.value)).toEqual([expect.stringMatching(/^asleep · last seen 2h/u), `Android 16`, `81%, charging`]);
});

test(`a battery is low only while nothing charges it`, () => {
    expect([
        batteryLow({ level: 15, charging: false }),
        batteryLow({ level: 16, charging: false }),
        batteryLow({ level: 3, charging: true }),
    ]).toEqual([true, false, false]);
});
