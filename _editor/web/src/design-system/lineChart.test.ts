import { labelledPlaces, limitScale, linePath, lineScale } from "@intentic/ui/line-chart";

describe(`a line chart's axis`, () => {
    it(`goes in round steps, from zero unless the values are all well away from it`, () => {
        expect(lineScale([3, 18, 41]).ticks).toEqual([0, 20, 40, 60]);
        expect(lineScale([0.1, 0.25, 0.3]).ticks).toEqual([0, 0.1, 0.2, 0.3]);
        expect(lineScale([96.2, 97.1, 98.9])).toMatchObject({ min: 96, max: 99 });
        expect(lineScale([-4, 6])).toMatchObject({ min: -5, max: 7.5 });
    });

    it(`is the whole of a measure that has a limit, with the ticks that fall inside it`, () => {
        expect(limitScale([0, 100])).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
        expect(limitScale([0, 15.5])).toEqual({ min: 0, max: 15.5, ticks: [0, 5, 10, 15] });
        expect(limitScale([0, 100], 3).ticks).toEqual([0, 50, 100]);
    });

    it(`has room for one value, and for none`, () => {
        for (const values of [[7, 7], [0], []]) {
            const { min, max, ticks } = lineScale(values);
            expect(max).toBeGreaterThan(min);
            expect(ticks.length).toBeGreaterThan(1);
        }
    });
});

describe(`a line`, () => {
    const scale = { min: 0, max: 10, ticks: [0, 10] };

    it(`is broken where there is no value, and is a dot where one stands alone`, () => {
        expect(linePath([0, 10, null, 5, null], scale)).toBe(`M0.000 100.000L25.000 0.000M75.000 50.000L75.000 50.000`);
    });

    it(`names the last place on x, and evenly back from it the fewer the longer their names are`, () => {
        const days = Array.from({ length: 30 }, (_, day) => `Aug ${day + 1}`);
        expect(labelledPlaces(days)).toEqual([5, 11, 17, 23, 29]);
        expect(labelledPlaces(days.map((day) => `${day}, a rather long name for it`))).toEqual([0, 29]);
        expect(labelledPlaces([`a`, `b`])).toEqual([0, 1]);
    });
});
