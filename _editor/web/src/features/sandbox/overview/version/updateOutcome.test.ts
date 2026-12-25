// What the update card says about this sandbox's version beyond "an update is out", and which of its actions apply.
// Instants are built on the runner's own calendar (`new Date(y, m, d, h, min)`), since "until 14:05 tomorrow" is read
// off the reader's clock and a UTC-built instant would move the day with the machine the suite runs on.
import type { Info } from "@intentic/sandbox-contract/schemas/system";
import type { UpdateOutcome } from "@intentic/sandbox-contract/schemas/updates";
import { outcomeNews, updateCardPlan } from "./updateOutcome";

const NOW = new Date(2026, 8, 28, 16, 30).getTime();
const HOUR = 60 * 60_000;
const TOMORROW_1405 = new Date(2026, 8, 29, 14, 5).getTime();

const outcome = (over: Partial<UpdateOutcome> & Pick<UpdateOutcome, `result`>): UpdateOutcome => ({
    verb: `update`,
    at: NOW - HOUR,
    from: `1.315.0`,
    to: `1.316.0`,
    ...over,
});

const info = (over: Partial<Info> = {}): Info => ({
    version: `1.315.0`,
    latest: `1.316.0`,
    updateAvailable: true,
    running: { build: { base: `` }, bootedAt: 1 },
    ...over,
});

describe(`what the machine last did, in plain words`, () => {
    it(`says an update took, keeping until when the version before it stays ready out of the headline`, () => {
        expect(outcomeNews(outcome({ result: `updated`, keepUntil: TOMORROW_1405 }), `1.316.0`, NOW)).toMatchObject({
            failed: undefined,
            probation: true,
            ready: `14:05 tomorrow`,
        });
    });

    it(`says an update this sandbox took by itself was its own, and a pressed one was not`, () => {
        const took = outcome({ result: `updated`, at: NOW - HOUR });
        const applied = { at: NOW - HOUR - 120_000, to: `1.316.0` };
        expect(outcomeNews(took, `1.316.0`, NOW, applied)?.text).toBe(`Updated by itself from 1.315.0 to 1.316.0, while nothing was going on.`);
        // A later swap by somebody's press, onto another version, is not the one it started.
        expect(outcomeNews(outcome({ result: `updated`, to: `1.317.0` }), `1.317.0`, NOW, applied)?.text).toBe(`Updated from 1.315.0 to 1.317.0.`);
        expect(outcomeNews({ ...took, at: applied.at - 1 }, `1.316.0`, NOW, applied)?.text).toBe(`Updated from 1.315.0 to 1.316.0.`);
    });

    it(`drops the ready line once the previous version is gone, and the whole line a day after the update`, () => {
        const ended = outcome({ result: `updated`, keepUntil: NOW - 1 });
        expect(outcomeNews(ended, `1.316.0`, NOW)).toMatchObject({ text: `Updated from 1.315.0 to 1.316.0.`, probation: false, ready: undefined });
        expect(outcomeNews({ ...ended, at: NOW - 25 * HOUR }, `1.316.0`, NOW)).toBeUndefined();
        // A probation that ended quietly is the host's own "nothing to report".
        expect(outcomeNews(outcome({ result: `kept` }), `1.316.0`, NOW)).toBeUndefined();
    });

    it(`keeps a failure on the card for a week, and past it while that version is still the one on offer`, () => {
        const old = outcome({ result: `restored`, at: NOW - 8 * 24 * HOUR });
        expect(outcomeNews(old, `1.317.0`, NOW)).toBeUndefined();
        expect(outcomeNews(old, `1.316.0`, NOW)?.failed).toBe(`1.316.0`);
    });
});

describe(`which of the card's actions apply`, () => {
    const base = { hosted: false, canRollBack: true, skipServed: true, now: NOW };

    it(`turns Update into Try again, with Skip beside it, when the version on offer is the one that failed`, () => {
        const plan = updateCardPlan({ ...base, info: info({ lastUpdate: outcome({ result: `rolled-back` }) }) });
        expect(plan).toMatchObject({ retry: true, skippable: `1.316.0`, rollbackWhy: undefined, visible: true });
        // An older daemon would refuse the skip, so it is not offered; the retry still is.
        expect(updateCardPlan({ ...base, skipServed: false, info: info({ lastUpdate: outcome({ result: `rolled-back` }) }) })).toMatchObject({
            retry: true,
            skippable: undefined,
        });
        // A newer release than the one that failed is a plain update.
        expect(updateCardPlan({ ...base, info: info({ latest: `1.317.0`, lastUpdate: outcome({ result: `rolled-back` }) }) })).toMatchObject({
            retry: false,
            skippable: undefined,
        });
    });

    it(`says a skip only while it is what holds the newest release back`, () => {
        expect(updateCardPlan({ ...base, info: info({ updateAvailable: false, skippedVersion: `1.316.0` }) }).skipped).toBe(`1.316.0`);
        expect(updateCardPlan({ ...base, info: info({ updateAvailable: true, latest: `1.317.0`, skippedVersion: `1.316.0` }) }).skipped).toBeUndefined();
    });

    it(`puts going back up front only for a withdrawn release, never beside an update that worked`, () => {
        const probation = outcome({ result: `updated`, keepUntil: TOMORROW_1405 });
        expect(updateCardPlan({ ...base, info: info({ updateAvailable: false, lastUpdate: probation }) }).rollbackWhy).toBeUndefined();
        expect(
            updateCardPlan({ ...base, info: info({ updateAvailable: false, lastUpdate: probation, withdrawn: { version: `1.316.0` } }) }).rollbackWhy,
        ).toBe(`withdrawn`);
        expect(updateCardPlan({ ...base, canRollBack: false, info: info({ withdrawn: { version: `1.316.0` } }) })).toMatchObject({
            rollbackWhy: undefined,
            withdrawn: `Version 1.316.0 was withdrawn.`,
        });
    });

    it(`draws for a hosted sandbox the platform can take back, and never reads a host's record for one`, () => {
        const quiet = info({ updateAvailable: false, latest: `1.315.0` });
        expect(updateCardPlan({ ...base, canRollBack: false, info: quiet }).visible).toBe(false);
        expect(updateCardPlan({ ...base, hosted: true, canRollBack: true, info: quiet }).visible).toBe(true);
        expect(updateCardPlan({ ...base, hosted: true, info: info({ lastUpdate: outcome({ result: `rolled-back` }) }) }).news).toBeUndefined();
    });
});
