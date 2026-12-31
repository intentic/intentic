import type { SecondHost } from "@intentic/api-contract";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { backupAge, takeOverOffered, takeOverStand } from "./secondComputer";

const second = (over: Partial<SecondHost> = {}): SecondHost => ({
    host: `omen`,
    heardAt: `2026-12-31T10:00:00.000Z`,
    here: true,
    backupAt: `2026-12-31T03:00:00.000Z`,
    ...over,
});
const lost = { since: `2026-12-31T10:00:00.000Z`, toldAt: `2026-12-31T10:05:00.000Z`, tag: `silence-1`, title: ``, body: `` };
const MINUTES = 60_000;

describe(`what a press comes to`, () => {
    it.each([
        [`a computer that is there with a backup can`, second(), { kind: `ready`, backupAt: Date.parse(`2026-12-31T03:00:00.000Z`) }],
        [`one pressed for says so until it begins`, second({ askedAt: `2026-12-31T10:06:00.000Z` }), { kind: `asked` }],
        [`one that restores says that before anything else`, second({ askedAt: `x`, takingSince: `2026-12-31T10:07:00.000Z`, here: false }), { kind: `taking` }],
        [`one not heard lately is switched on first`, second({ here: false }), { kind: `off` }],
        [`one without a backup says why`, second({ backupAt: undefined, problem: `The disk is not plugged in.` }), { kind: `cannot`, why: `The disk is not plugged in.` }],
    ] as const)(`%s`, (_name, given, stand) => {
        expect(takeOverStand(given)).toEqual(stand);
    });
});

test(`the backup's age is what is lost`, () => {
    expect(backupAge(Date.parse(`2026-12-31T03:00:00.000Z`), Date.parse(`2026-12-31T10:00:00.000Z`))).toBe(`7h ago`);
});

describe(`whether the way over is offered`, () => {
    const box = sandboxSummary({ id: `shop`, secondHost: second() });

    it(`waits out what a restart takes, unless the platform gave the sandbox up already`, () => {
        expect(takeOverOffered(box, 1 * MINUTES)).toBe(false);
        expect(takeOverOffered(box, 5 * MINUTES)).toBe(true);
        expect(takeOverOffered({ ...box, silence: lost }, 0)).toBe(true);
    });

    it(`stays while it was pressed for`, () => {
        expect(takeOverOffered({ ...box, secondHost: second({ askedAt: `2026-12-31T10:06:00.000Z` }) }, 0)).toBe(true);
    });

    it.each([
        [`with no computer named`, { ...box, secondHost: null }],
        [`to a guest`, { ...box, tier: `writer` as const }],
        [`on a platform from before`, sandboxSummary({ id: `shop` })],
        [`with no sandbox open`, undefined],
    ])(`never %s`, (_name, given) => {
        expect(takeOverOffered(given, 60 * MINUTES)).toBe(false);
    });
});
