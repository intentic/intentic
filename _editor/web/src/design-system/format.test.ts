import {
    formatBinaryBytes,
    formatBytes,
    formatCompact,
    formatCount,
    formatClock,
    formatDate,
    formatDayFull,
    formatDayHeading,
    formatDayHeadingShort,
    formatElapsed,
    formatList,
    formatMoney,
    formatWeekdayMonthDay,
    formatZoneOffset,
    initialsOf,
    setFormatLocale,
    timeAgo,
} from "@intentic/ui/format";

// The kit's one formatter per concept (format.ts), each in two languages: the separators, the unit words and the
// compact suffixes are the language's own, while the rounding rule is the same in every one of them. Polish separates
// with a no-break space, spelled \u00a0 here so the expectation shows it.

afterEach(() => setFormatLocale(`en`));

const inLocale = <T>(tag: string, read: () => T): T => {
    setFormatLocale(tag);
    return read();
};

describe(`formatBinaryBytes: resource counters in explicit binary units`, () => {
    it(`retains unknown and zero, then scales at powers of 1024 with the existing compact rounding`, () => {
        expect([
            formatBinaryBytes(undefined),
            formatBinaryBytes(0),
            formatBinaryBytes(1023),
            formatBinaryBytes(1024),
            formatBinaryBytes(9.94 * 1024),
            formatBinaryBytes(10 * 1024),
            formatBinaryBytes(2 ** 20),
            formatBinaryBytes(5.5 * 2 ** 30),
            formatBinaryBytes(2 ** 40),
        ]).toEqual([``, `0 B`, `1023 B`, `1.0 KiB`, `9.9 KiB`, `10 KiB`, `1.0 MiB`, `5.5 GiB`, `1.0 TiB`]);
        expect(formatBytes(2 ** 30)).toBe(`1.0 GB`);
    });

    it(`uses Polish decimals and grouping without changing unit symbols`, () => {
        expect(inLocale(`pl`, () => [formatBinaryBytes(5.5 * 2 ** 30), formatBinaryBytes(12_345 * 2 ** 40)])).toEqual([`5,5 GiB`, `12 345 TiB`]);
    });
});

describe(`formatElapsed: a span of time in its two largest units, rounded down`, () => {
    it(`speaks English narrowly, drops a zero second unit, and never rounds up`, () => {
        expect([formatElapsed(0), formatElapsed(45.9), formatElapsed(187), formatElapsed(14 * 60), formatElapsed(2 * 3_600 + 5 * 60 + 59)]).toEqual([
            `0s`,
            `45s`,
            `3m 7s`,
            `14m`,
            `2h 5m`,
        ]);
        expect([formatElapsed(3 * 86_400 + 4 * 3_600 + 59 * 60), formatElapsed(-5), formatElapsed(Number.NaN)]).toEqual([`3d 4h`, `0s`, `0s`]);
    });

    it(`says the largest unit alone where one is asked for, still rounded down`, () => {
        const short = [0, 45, 28 * 60 + 55, 2 * 3_600 + 59 * 60, 86_400 + 3_600].map((seconds) => formatElapsed(seconds, { units: 1 }));
        expect(short).toEqual([`0s`, `45s`, `28m`, `2h`, `1d`]);
    });

    it(`speaks Polish in Polish`, () => {
        expect(inLocale(`pl`, () => [formatElapsed(187), formatElapsed(45)])).toEqual([`3 min i 7 s`, `45 s`]);
    });
});

describe(`formatMoney: always cents, and nothing spent only when nothing was`, () => {
    it(`writes dollars the Polish way`, () => {
        expect(inLocale(`pl`, () => [formatMoney(47.2), formatMoney(0.004)])).toEqual([`47,20\u00a0USD`, `<0,01\u00a0USD`]);
    });
});

describe(`formatCount and formatCompact: exact and grouped, or at chip width`, () => {
    it(`groups an exact count by the language's own separator, and rounds a fraction away`, () => {
        expect([formatCount(1_234_567), formatCount(9.6)]).toEqual([`1,234,567`, `10`]);
        expect(inLocale(`pl`, () => formatCount(1_234_567))).toBe(`1\u00a0234\u00a0567`);
        expect(inLocale(`de`, () => formatCount(1_234_567))).toBe(`1.234.567`);
    });

    it(`compacts past a thousand, one decimal while the scaled figure is under a hundred`, () => {
        expect([formatCompact(999), formatCompact(1_284), formatCompact(142_345), formatCompact(18_400_000), formatCompact(99_960)]).toEqual([
            `999`,
            `1.3K`,
            `142K`,
            `18.4M`,
            `100K`,
        ]);
        expect(inLocale(`pl`, () => [formatCompact(1_284), formatCompact(18_400_000)])).toEqual([`1,3\u00a0tys.`, `18,4\u00a0mln`]);
    });
});

describe(`formatList: joined with the language's own words`, () => {
    it(`says "and" or "or" as the language does, and follows a language change`, () => {
        expect([formatList([`a`, `b`, `c`]), formatList([`a`, `b`], `disjunction`)]).toEqual([`a, b, and c`, `a or b`]);
        expect(inLocale(`pl`, () => [formatList([`a`, `b`, `c`]), formatList([`a`, `b`], `disjunction`)])).toEqual([`a, b i c`, `a lub b`]);
    });
});

describe(`timeAgo with days: an age for a week, then the day itself`, () => {
    const now = Date.UTC(2026, 9, 5, 12);
    it(`floors every unit, in the language's own words`, () => {
        expect([timeAgo(now - 90 * 60_000, { now, days: true }), timeAgo(now - 6 * 86_400_000, { now, days: true })]).toEqual([`1h ago`, `6d ago`]);
        expect(inLocale(`pl`, () => timeAgo(now - 90 * 60_000, { now, days: true }))).toBe(`1 g. temu`);
    });
});

describe(`formatDayHeading: the day over a run of rows, written out or short`, () => {
    it(`has a word for today and yesterday, and the year once it is not this one's`, () => {
        const now = new Date(2026, 9, 16, 12).getTime();
        const days = [new Date(2026, 9, 16, 1), new Date(2026, 9, 15, 23), new Date(2026, 9, 14), new Date(2025, 9, 14)].map((day) => day.getTime());
        expect(days.map((day) => formatDayHeading(day, now))).toEqual([`Today`, `Yesterday`, `Wednesday, October 14`, `October 14, 2025`]);
        expect(days.map((day) => formatDayHeadingShort(day, now))).toEqual([`Today`, `Yesterday`, `Oct 14`, `Oct 14, 2025`]);
    });
});

describe(`dates and clocks: the machine's own zone, also after it changes`, () => {
    const zone = process.env[`TZ`];
    afterEach(() => {
        process.env[`TZ`] = zone ?? `UTC`;
    });

    it(`tells the time where the machine is now, not where the page was opened`, () => {
        const at = Date.UTC(2026, 11, 22, 23, 30);
        process.env[`TZ`] = `UTC`;
        expect([formatClock(at), formatDate(at)]).toEqual([`23:30`, `Dec 22, 2026`]);
        // The time zone set in Intentic OS's System settings, under a bar that has been up since the machine started.
        process.env[`TZ`] = `Europe/Warsaw`;
        expect([formatClock(at), formatDate(at)]).toEqual([`00:30`, `Dec 23, 2026`]);
    });

    it(`tells it in the zone a clock names, and keeps the two apart`, () => {
        const at = Date.UTC(2026, 11, 22, 23, 30);
        process.env[`TZ`] = `UTC`;
        expect([formatClock(at, `Asia/Tokyo`), formatDayFull(at, `Asia/Tokyo`)]).toEqual([`08:30`, `Wednesday, December 23, 2026`]);
        expect([formatClock(at), formatDayFull(at)]).toEqual([`23:30`, `Tuesday, December 22, 2026`]);
    });

    it(`says how far a zone is from GMT on that day, and nothing of one it does not know`, () => {
        const [winter, summer] = [Date.UTC(2026, 11, 22, 12), Date.UTC(2026, 5, 22, 12)];
        expect([formatZoneOffset(`Europe/Warsaw`, winter), formatZoneOffset(`Europe/Warsaw`, summer)]).toEqual([`GMT+1`, `GMT+2`]);
        expect([formatZoneOffset(`Asia/Kolkata`, winter), formatZoneOffset(`UTC`, winter)]).toEqual([`GMT+5:30`, `GMT`]);
        expect(formatZoneOffset(`Mars/Olympus`, winter)).toBeUndefined();
    });
});

it(`says a day by its weekday and number, in that order in every language`, () => {
    const at = new Date(2026, 11, 31, 20, 2).getTime();
    expect([`en`, `de`, `pl`].map((tag) => inLocale(tag, () => formatWeekdayMonthDay(at)))).toEqual([`Thu 31`, `Do 31`, `czw. 31`]);
});

it(`makes a monogram of letters and numbers alone, whatever else a name is dressed with`, () => {
    expect([`John Doe`, `ada@example.com`, `intentic`, `Loom & Co`, `Simon 🦀`, `🚀 Theo`].map(initialsOf)).toEqual([
        `JD`,
        `AE`,
        `IN`,
        `LC`,
        `SI`,
        `TH`,
    ]);
    expect([initialsOf(``), initialsOf(`🦀`)]).toEqual([undefined, undefined]);
});
