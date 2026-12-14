import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TurnTimeParts } from "@intentic/sandbox-contract/time/turn-time";
import { sameTimeSpent, timeSlicesOf, timeSpentOf } from "./turnTimeSplit";

// Where a turn's time went, as its receipt draws it: each run's `timeSpent` row added up, then cut into slices largest
// first with the small parts folded together.

const S = 1000;
const spent = (wallMs: number, parts: TurnTimeParts) => ({ noticeCode: noticeCode({ code: `timeSpent`, params: { ...parts, wallMs } }) });

describe(`timeSpentOf`, () => {
    it(`adds up every run's time, and says nothing for a turn none said it for`, () => {
        const landed = { noticeCode: noticeCode({ code: `landed` }) };
        expect(timeSpentOf([spent(600 * S, { model: 500 * S, commands: 100 * S }), landed, spent(120 * S, { model: 60 * S, memory: 60 * S })])).toEqual({
            wallMs: 720 * S,
            parts: { model: 560 * S, commands: 100 * S, memory: 60 * S },
        });
        expect(timeSpentOf([landed, { noticeCode: undefined }])).toBeUndefined();
        // Facts this build cannot read are not a split.
        expect(timeSpentOf([{ noticeCode: { code: `timeSpent`, params: { model: 5 } } }])).toBeUndefined();
    });

    it(`tells a changed split from the same one`, () => {
        const one = timeSpentOf([spent(60 * S, { model: 60 * S })]);
        expect(sameTimeSpent(one, timeSpentOf([spent(60 * S, { model: 60 * S })]))).toBe(true);
        expect(sameTimeSpent(one, timeSpentOf([spent(60 * S, { model: 50 * S, tools: 10 * S })]))).toBe(false);
        expect(sameTimeSpent(one, undefined)).toBe(false);
        expect(sameTimeSpent(undefined, undefined)).toBe(true);
    });
});

describe(`timeSlicesOf`, () => {
    it(`orders the parts largest first and folds those under a twentieth into one slice at the end`, () => {
        const slices = timeSlicesOf({ wallMs: 1440 * S, parts: { model: 1040 * S, delegated: 245 * S, commands: 115 * S, memory: 30 * S, sandbox: 10 * S } });
        expect(slices.map(({ part, ms, folded }) => ({ part, ms, folded }))).toEqual([
            { part: `model`, ms: 1040 * S, folded: [] },
            { part: `delegated`, ms: 245 * S, folded: [] },
            { part: `commands`, ms: 115 * S, folded: [] },
            { part: `other`, ms: 40 * S, folded: [`memory`, `sandbox`] },
        ]);
        expect(slices[0]!.share).toBeCloseTo(0.722, 3);
    });

    it(`keeps a lone small part by its own name, and draws nothing for a turn with no parts`, () => {
        expect(timeSlicesOf({ wallMs: 100 * S, parts: { model: 97 * S, person: 3 * S } }).map((slice) => slice.part)).toEqual([`model`, `person`]);
        expect(timeSlicesOf({ wallMs: 100 * S, parts: {} })).toEqual([]);
    });
});
