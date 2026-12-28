// How far everything on its way here has got, for the ring a downloads button wears: this sandbox's (features/workspace/downloads)
// and Intentic Browser's own (local/browser/downloads).

/** As much of a download as says how far it is. */
export interface Arriving {
    readonly state: string;
    readonly receivedBytes: number;
    readonly totalBytes?: number | undefined;
}

export const underway = <One extends Arriving>(list: readonly One[]): One[] => list.filter((download) => download.state === `progress`);

// In percent: everything arriving whose size is known, counted together. Undefined when nothing is arriving; 0 while only
// sizes nobody announced are, so the ring is drawn but says nothing it cannot know.
export const ringPercent = (list: readonly Arriving[]): number | undefined => {
    const arriving = underway(list);
    if (arriving.length === 0) {
        return undefined;
    }
    const sized = arriving.filter((download) => (download.totalBytes ?? 0) > 0);
    const total = sized.reduce((sum, download) => sum + (download.totalBytes ?? 0), 0);
    const received = sized.reduce((sum, download) => sum + download.receivedBytes, 0);
    return total === 0 ? 0 : Math.min(100, Math.round((received / total) * 100));
};
