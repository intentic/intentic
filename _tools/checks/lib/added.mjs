// WHICH OF A CHANGE'S FINDINGS ARE NEW, given what the base commit held: the reading the file rules (lib/file-rules.mjs)
// and the whole-tree checks' printed reports (_tools/scripts/verify/turn-findings.mjs) share.

// A count a finding states, standing alone between spaces or brackets: "31 files", "2 silent catch(es), the baseline
// allows 0". A number inside a path or a name (`file2.ts`, `TS2307`) is part of what the finding names, never a count.
const COUNT = /(?<=^|[\s(])\d+(?=$|[\s),;%])/g;
const uncounted = (key) => key.replace(COUNT, "#");
const countsIn = (key) => [...key.matchAll(COUNT)].map(([count]) => Number(count));

/** Whether a finding is one the base printed, at counts no higher: a directory that went from 32 files to 31 still
 *  holds too many, and that is the base's finding, made smaller, not the change's. A count that rose is the change's. */
export const noWorseThan = (key, baseKey) => {
    const now = countsIn(key);
    const before = countsIn(baseKey);
    return uncounted(key) === uncounted(baseKey) && now.length === before.length && now.every((count, index) => count <= (before[index] ?? -1));
};

/**
 * The findings of one file past those it held at the base (`{ why, source }`: what is wrong, and the source line it
 * stands on). Each base finding stands for one now: the one on the same source line first, so of two alike the moved one
 * is known, then one saying the same thing, so a standing finding whose line was edited is still the base's.
 */
export const addedSites = (now, held) => {
    const spare = [...held];
    const unmatched = (sites, same) =>
        sites.filter((site) => {
            const at = spare.findIndex((each) => same(site, each));
            if (at !== -1) {
                spare.splice(at, 1);
            }
            return at === -1;
        });
    const moved = unmatched(now, (site, each) => site.why === each.why && site.source === each.source);
    return unmatched(moved, (site, each) => noWorseThan(site.why ?? "", each.why ?? ""));
};
