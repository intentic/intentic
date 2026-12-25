import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";
import { DOWNLOAD_POLL_MS, downloadPollMs, downloadWanted, OFFER_POLL_MS, updateOffer } from "./updateDownload";

const NOW = 1_790_000_000_000;
const pulling: PreparingUpdate = { channel: `stable`, startedAt: NOW - 60_000, at: NOW, phase: `download`, percent: 41.6 };
const idle = { offered: true, staged: false, preparing: undefined, starting: false };

it(`re-reads often while a download runs, now and then while one may start, and not at all otherwise`, () => {
    expect(downloadPollMs({ ...idle, preparing: pulling }, false)).toBe(DOWNLOAD_POLL_MS);
    expect(downloadPollMs({ ...idle, starting: true }, false)).toBe(DOWNLOAD_POLL_MS);
    expect(downloadPollMs(idle, false)).toBe(OFFER_POLL_MS);
    expect(downloadPollMs({ ...idle, staged: true }, false)).toBe(false);
    expect(downloadPollMs({ ...idle, offered: false }, false)).toBe(false);
});

// The daemon says when a download starts, moves on and ends (the `update-download` domain): only a pull's percent is
// left for the card to read on a timer.
it(`re-reads only for a pull's percent where the daemon pushes the download's moves`, () => {
    expect(downloadPollMs({ ...idle, preparing: pulling }, true)).toBe(DOWNLOAD_POLL_MS);
    expect(downloadPollMs({ ...idle, preparing: { ...pulling, phase: `build`, percent: undefined } }, true)).toBe(false);
    expect(downloadPollMs({ ...idle, starting: true }, true)).toBe(false);
    expect(downloadPollMs(idle, true)).toBe(false);
    expect(downloadPollMs({ ...idle, preparing: pulling, staged: true }, true)).toBe(false);
});

it(`offers an update, and wants it downloaded, by one rule for the card and the runner that asks`, () => {
    const facts = { updateAvailable: true, localImage: false, planOk: undefined, hosted: false, compose: false };
    const where = { staged: false, preparing: undefined, slug: `demo`, latest: `1.54.0` };
    expect(updateOffer(facts)).toEqual({ offering: true, planRefused: false, throughIc: true });
    expect(downloadWanted(updateOffer(facts), where)).toEqual({ slug: `demo`, version: `1.54.0` });
    // Downloaded, downloading, refused by its own pre-flight, built here, or swapped by somebody else: nothing to ask.
    expect(downloadWanted(updateOffer(facts), { ...where, staged: true })).toBeUndefined();
    expect(downloadWanted(updateOffer(facts), { ...where, preparing: pulling })).toBeUndefined();
    expect(updateOffer({ ...facts, planOk: false })).toEqual({ offering: false, planRefused: true, throughIc: true });
    expect(updateOffer({ ...facts, localImage: true }).offering).toBe(false);
    expect(downloadWanted(updateOffer({ ...facts, hosted: true }), where)).toBeUndefined();
    expect(downloadWanted(updateOffer({ ...facts, compose: true }), where)).toBeUndefined();
    expect(downloadWanted(updateOffer({ ...facts, updateAvailable: false }), where)).toBeUndefined();
});
