import { S2S_ATTESTATION_VALID_MAX_MS, S2sAttestationSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { claimsFrom, fieldsFrom, validUntilOf, vouchFacts } from "./attestations";

// Built from the reader's calendar, as a date input gives it, so the suite reads the same in any time zone.
const NOW = new Date(2026, 10, 28, 15, 30).getTime();
const endOf = (year: number, month: number, day: number): number => new Date(year, month - 1, day + 1).getTime() - 1;

describe(`a vouch's facts`, () => {
    it(`are none for a type this editor does not read`, () => {
        expect(vouchFacts(S2sAttestationSchema.parse({ type: `zk-uniqueness`, v: 3 }))).toBe(undefined);
    });
});

describe(`the claims form`, () => {
    it(`claims what was filled in or switched on, trimmed, and nothing else`, () => {
        expect(claimsFrom(fieldsFrom())).toEqual({});
        expect(
            claimsFrom([
                { key: `kind`, kind: `text`, text: ` organisation ` },
                { key: `country`, kind: `text`, text: `  ` },
                { key: `over18`, kind: `yesNo`, checked: false },
                { key: `staff`, kind: `text`, text: `12` },
            ]),
        ).toEqual({ kind: `organisation`, staff: `12` });
        expect(claimsFrom([{ key: `over18`, kind: `yesNo`, checked: true }])).toEqual({ over18: true });
    });
});

describe(`the valid-until date`, () => {
    it(`stands for the end of the day picked, held inside the year`, () => {
        expect(validUntilOf(`2027-02-01`, NOW)).toBe(endOf(2027, 2, 1));
        expect(validUntilOf(`2027-11-28`, NOW)).toBe(NOW + S2S_ATTESTATION_VALID_MAX_MS - 60_000);
        expect(validUntilOf(`2030-01-01`, NOW)).toBe(NOW + S2S_ATTESTATION_VALID_MAX_MS - 60_000);
    });

    it(`is none for today's date already gone by, a day past, or no date`, () => {
        expect(validUntilOf(`2026-11-28`, NOW)).toBe(endOf(2026, 11, 28));
        expect(validUntilOf(`2026-11-27`, NOW)).toBe(undefined);
        expect(validUntilOf(``, NOW)).toBe(undefined);
        expect(validUntilOf(`28.11.2027`, NOW)).toBe(undefined);
    });
});
