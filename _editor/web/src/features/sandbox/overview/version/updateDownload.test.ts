import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";
import {
    DOWNLOAD_POLL_MS,
    downloadPercent,
    downloadPollMs,
    downloadStep,
    downloadWanted,
    downloading,
    mayStart,
    OFFER_POLL_MS,
    START_AGAIN_MS,
    updateOffer,
} from "./updateDownload";

const NOW = 1_790_000_000_000;
const pulling: PreparingUpdate = { channel: `stable`, startedAt: NOW - 60_000, at: NOW, phase: `download`, percent: 41.6 };
const idle = { offered: true, staged: false, preparing: undefined, starting: false };

it(`draws a download the machine says is running, and one the card has just asked for, but never once it is downloaded`, () => {
    expect(downloading({ ...idle, preparing: pulling })).toBe(true);
    expect(downloading({ ...idle, starting: true })).toBe(true);
    expect(downloading(idle)).toBe(false);
    expect(downloading({ ...idle, preparing: pulling, staged: true })).toBe(false);
    expect(downloading({ ...idle, preparing: pulling, offered: false })).toBe(false);
});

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

it(`asks for the same release's download again only once half an hour has passed`, () => {
    expect(mayStart(undefined, NOW)).toBe(true);
    expect(mayStart(NOW - START_AGAIN_MS + 1, NOW)).toBe(false);
    expect(mayStart(NOW - START_AGAIN_MS, NOW)).toBe(true);
});

it(`names the step, and gives a percent only for a pull that measured one`, () => {
    expect(downloadStep(undefined)).toBe(`starting`);
    expect(downloadStep(pulling)).toBe(`download`);
    expect(downloadStep({ ...pulling, phase: `build`, percent: undefined })).toBe(`build`);
    expect(downloadStep({ ...pulling, phase: `check` })).toBe(`check`);
    // A step a newer ic names is still the download, as far as this card can say.
    expect(downloadStep({ ...pulling, phase: `verify` })).toBe(`download`);
    expect(downloadPercent(pulling)).toBe(42);
    expect(downloadPercent({ ...pulling, percent: undefined })).toBeUndefined();
    expect(downloadPercent({ ...pulling, phase: `build` })).toBeUndefined();
    expect(downloadPercent(undefined)).toBeUndefined();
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
