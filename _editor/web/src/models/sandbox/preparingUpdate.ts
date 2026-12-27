import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";

// HOW FAR THE NEXT UPDATE'S DOWNLOAD HAS GOT, off the marker `ic` keeps while one runs (`info.preparing`): read alike by the
// update card and by the Environment card's step, which waits for the same download.

/** The step a download is on, in the cards' words; a step a newer `ic` names reads as the download itself. */
export type DownloadStep = `starting` | `download` | `build` | `check`;
export const downloadStep = (preparing: PreparingUpdate | undefined): DownloadStep => {
    if (preparing === undefined) {
        return `starting`;
    }
    return preparing.phase === `build` || preparing.phase === `check` ? preparing.phase : `download`;
};

/** A percent only while pulling and only when the machine measured one: every other step is a bar without an end. */
export const downloadPercent = (preparing: PreparingUpdate | undefined): number | undefined =>
    preparing !== undefined && downloadStep(preparing) === `download` && preparing.percent !== undefined ? Math.round(preparing.percent) : undefined;
