import { type DiskShare, diskShareOf } from "@intentic/sandbox-contract/schemas/host-reserve";
import { LOW_BELOW, REAP_BELOW } from "../disk-pressure.js";
import { readHostReserve } from "./disk-room.js";

// THE SANDBOX HOLDING THE MOST CLEANS FIRST (2026-12-22). Every sandbox on a computer reads the same disk, so all of them
// used to start cleaning in the same minute, and whoever looked first emptied its caches for room another had taken. The
// host's machine agent writes what each sandbox holds (schemas/host-reserve.ts); this one's threshold follows from it:
// - over its equal share: it starts at OVER_SHARE_BELOW, before the disk is short for anyone else;
// - under it while another is over: it waits until the disk is LOW_BELOW, the level where everyone cleans whoever is big;
// - otherwise, and wherever no host measured (a Linux host, a hosted machine, a volume of its own): REAP_BELOW, as before.

export const OVER_SHARE_BELOW = 0.2;

export const reapBelowFor = (share: Pick<DiskShare, "over" | "othersOver"> | undefined): number => {
    if (share?.over === true) {
        return OVER_SHARE_BELOW;
    }
    return share?.othersOver === true ? LOW_BELOW : REAP_BELOW;
};

/** The free fraction this sandbox starts cleaning under now, by its share of the disk as its host last measured it. */
export const reapBelowByShare = async (now: number = Date.now(), slug: string | undefined = process.env["HOST_SANDBOX_SLUG"]): Promise<number> => {
    const reserve = slug === undefined || slug === "" ? undefined : await readHostReserve(now);
    return reapBelowFor(reserve === undefined || slug === undefined ? undefined : diskShareOf(reserve, slug, now));
};
