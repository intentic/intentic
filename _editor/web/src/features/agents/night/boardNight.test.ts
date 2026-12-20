// Pins what the board's moon says: day with the morning a night begun now would end at, a night begun by hand until
// that morning, and the owner's own hours, which win over a night begun inside them and which the board cannot end.
import { NightHoursSchema } from "@intentic/sandbox-contract/schemas/night-hours";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { asZone, UTC } from "@intentic/sandbox-contract/time";
import { beginNight, boardNight, endNight, nightTip } from "./boardNight";

const at = (iso: string): number => Date.parse(iso);
const settingsWith = (nightHours: Partial<ReturnType<typeof NightHoursSchema.parse>>, timezone = `UTC`) =>
    SandboxSettingsSchema.parse({ timezone, nightHours: NightHoursSchema.parse(nightHours) });

test(`by day it offers a night until the next morning`, () => {
    expect(boardNight(settingsWith({}), at(`2026-11-04T21:40:00Z`))).toEqual({ kind: `day`, until: at(`2026-11-05T07:00:00Z`) });
    // Past this morning's end, the morning offered is tomorrow's.
    expect(boardNight(settingsWith({}), at(`2026-11-05T09:00:00Z`))).toEqual({ kind: `day`, until: at(`2026-11-06T07:00:00Z`) });
});

test(`a night begun by hand lasts until the morning, with the switch off, and is day again after it`, () => {
    const begun = settingsWith({ daily: false, asleepSince: at(`2026-11-04T21:40:00Z`) });
    expect(boardNight(begun, at(`2026-11-05T02:00:00Z`))).toEqual({ kind: `hand`, until: at(`2026-11-05T07:00:00Z`), since: at(`2026-11-04T21:40:00Z`) });
    expect(boardNight(begun, at(`2026-11-05T07:00:00Z`)).kind).toBe(`day`);
});

test(`read off a minute clock that has not ticked since the press, the night has begun already`, () => {
    const begun = settingsWith({ asleepSince: at(`2026-11-04T21:40:30Z`) });
    expect(boardNight(begun, at(`2026-11-04T21:40:00Z`)).kind).toBe(`hand`);
});

test(`inside the owner's hours it is their night, even one begun by hand before them`, () => {
    const hours = settingsWith({ daily: true, from: `23:00`, to: `07:00`, asleepSince: at(`2026-11-04T21:40:00Z`) });
    expect(boardNight(hours, at(`2026-11-04T23:30:00Z`))).toEqual({ kind: `hours`, until: at(`2026-11-05T07:00:00Z`) });
    // Before they begin, the night begun by hand is the one in force.
    expect(boardNight(hours, at(`2026-11-04T22:00:00Z`)).kind).toBe(`hand`);
});

test(`the morning is the sandbox clock's, drawn as an instant`, () => {
    // 07:00 in Warsaw is 06:00 UTC in November.
    expect(boardNight(settingsWith({}, `Europe/Warsaw`), at(`2026-11-04T21:40:00Z`)).until).toBe(at(`2026-11-05T06:00:00Z`));
});

test(`beginning and ending a night move only the stamp, since settings are written whole`, () => {
    const hours = NightHoursSchema.parse({ daily: true, from: `22:30`, questions: `defer` });
    const begun = beginNight(hours, 1234);
    expect(begun).toEqual({ ...hours, asleepSince: 1234 });
    expect(endNight(begun)).toEqual(hours);
    expect(`asleepSince` in endNight(begun)).toBe(false);
});

// The moon's hover card, read by someone checking when their night is: the nightly hours or that they are off, and when a
// night begun here began. Read on a UTC reader's clock, so only a sandbox on another clock names it.
describe(`the hover card`, () => {
    const reader = UTC;
    const evening = at(`2026-11-04T21:40:00Z`);
    const labels = (tip: ReturnType<typeof nightTip>): string[] => tip.rows?.map((row) => row.label) ?? [];

    test(`by day it names the nightly hours, or says they are off`, () => {
        const off = settingsWith({ daily: false });
        expect(nightTip(boardNight(off, evening), off, reader)).toEqual({
            title: `Good night`,
            rows: [{ label: `Every night`, value: `Off` }],
            note: `Agents stop waiting on you`,
        });
        const on = settingsWith({ daily: true, from: `22:30`, to: `06:45` });
        expect(nightTip(boardNight(on, evening), on, reader).rows).toEqual([{ label: `Every night`, value: `22:30–06:45` }]);
    });

    test(`a night begun by hand says when it began beside the nightly hours`, () => {
        const begun = settingsWith({ asleepSince: evening });
        const tip = nightTip(boardNight(begun, at(`2026-11-04T22:00:00Z`)), begun, reader);
        expect(tip.title).toMatch(/^Night until /);
        expect(labels(tip)).toEqual([`Begun`, `Every night`]);
    });

    test(`inside the nightly hours there is no night begun here to date`, () => {
        const hours = settingsWith({ daily: true });
        expect(labels(nightTip(boardNight(hours, at(`2026-11-04T23:30:00Z`)), hours, reader))).toEqual([`Every night`]);
    });

    test(`hours on a sandbox clock other than the reader's name it`, () => {
        const warsaw = settingsWith({ daily: true }, `Europe/Warsaw`);
        expect(nightTip(boardNight(warsaw, evening), warsaw, reader).rows?.[0]?.value).toBe(`23:00–07:00 · Europe/Warsaw`);
        const atHome = asZone(`Europe/Warsaw`) ?? UTC;
        expect(nightTip(boardNight(warsaw, evening), warsaw, atHome).rows?.[0]?.value).toBe(`23:00–07:00`);
    });
});
