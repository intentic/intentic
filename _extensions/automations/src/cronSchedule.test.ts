import { ZoneSchema } from "@intentic/sandbox-contract/time";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { cronOf, defaultSchedule, nextIn, parseCron, type ScheduleState, scheduleTriggerLabel } from "./cronSchedule";
import { messages } from "./i18n";
import { manifest } from "./manifest";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const schedule = (overrides: Partial<ScheduleState>): ScheduleState => ({ ...defaultSchedule(), ...overrides });

// What the builder writes, it reads back as the same choices.
it.each<[Partial<ScheduleState>, string]>([
    [{ freq: `minutes`, everyMinutes: 5 }, `*/5 * * * *`],
    [{ freq: `hourly` }, `0 * * * *`],
    [{ freq: `daily`, time: `09:05` }, `5 9 * * *`],
    [{ freq: `weekly`, days: [1, 3, 5] }, `0 9 * * 1,3,5`],
    [{ freq: `monthly`, dayOfMonth: 22, time: `08:30` }, `30 8 22 * *`],
    [{ freq: `custom`, cron: `*/15 9 * * *` }, `*/15 9 * * *`],
])(`%j is %s, both ways`, (picked, cron) => {
    expect(cronOf(schedule(picked))).toBe(cron);
    expect(parseCron(cron)).toEqual(schedule(picked));
});

it.each<Partial<ScheduleState>>([
    { freq: `weekly`, days: [] },
    { freq: `custom`, cron: ` ` },
    { freq: `daily`, time: `` },
    { freq: `daily`, time: `24:00` },
    { freq: `minutes`, everyMinutes: Number.NaN },
    { freq: `minutes`, everyMinutes: 60 },
    { freq: `monthly`, dayOfMonth: 32 },
])(`%j is no schedule to save yet`, (picked) => {
    expect(cronOf(schedule(picked))).toBeUndefined();
});

it(`reads day ranges, with 7 as Sunday, and keeps a shape the builder has no choices for as written`, () => {
    expect(parseCron(`0 9 * * 1-3,5`).days).toEqual([1, 2, 3, 5]);
    expect(parseCron(`0 9 * * 7`).days).toEqual([0]);
    for (const cron of [`0 9 * 2 *`, `0 9 1 * 1`, `0 9,17 * * *`, `0 25 * * *`, `30 * * * *`, `garbage`, `0 9 * * MON`]) {
        expect(parseCron(cron)).toEqual(schedule({ freq: `custom`, cron }));
    }
});

// "Daily 20:43" said nothing about whose 20:43, and the answer was the container's: the rule's clock is named to a reader
// who is not on it, and only where the shape names an hour.
const WARSAW = ZoneSchema.parse(`Europe/Warsaw`);
const NEW_YORK = ZoneSchema.parse(`America/New_York`);
it.each<[string, Parameters<typeof scheduleTriggerLabel>[0], typeof WARSAW, string]>([
    [`a reader on its clock`, { cron: `43 20 * * *` }, WARSAW, `Daily 20:43`],
    [`a reader on another`, { cron: `43 20 * * *` }, NEW_YORK, `Daily 20:43 Europe/Warsaw`],
    [`a rule on a clock of its own`, { cron: `0 9 * * 1,3,0`, tz: `Asia/Tokyo` }, WARSAW, `Mon, Wed, Sun 09:00 Asia/Tokyo`],
    [`an interval, the same on every clock`, { cron: `*/5 * * * *` }, NEW_YORK, `Every 5 min`],
    [`a watch's hour step`, { cron: `23 */6 * * *` }, NEW_YORK, `Every 6h`],
    [`a session bar`, { cron: `0 5 22 * *`, afterSessions: 30 }, WARSAW, `Monthly 22nd 05:00 · after 30 sessions`],
    [`a shape with no words`, { cron: `7 3 * 2 *` }, WARSAW, `7 3 * 2 *`],
])(`labels a schedule for %s`, (_name, trigger, reader, label) => {
    expect(scheduleTriggerLabel(trigger, reader, WARSAW)).toBe(label);
});

// The scheduler polls, so a next run a moment behind the clock is normal, not a missed run.
it(`counts down to the next fire, and reads a slipped one as due`, () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.UTC(2026, 0, 15, 12));
    const inMinutes = (minutes: number): string => nextIn(Date.now() + minutes * 60_000);
    expect([-5, 0, 59, 60, 23 * 60, 50 * 60].map(inMinutes)).toEqual([`due`, `due`, `in 59m`, `in 1h`, `in 23h`, `in 2d`]);
    jest.useRealTimers();
});
