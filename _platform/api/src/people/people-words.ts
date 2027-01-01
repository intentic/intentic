// How the people watches count and date, shared by what is told of troubles and of stopped journeys.

export const people = (count: number): string => (count === 1 ? `One person` : `${count} people`);

/** `1.480.0 (3), 1.479.2`: each value with how many it was, most first; the count is left out for one. */
export const tally = (values: readonly string[], shown = 5): string => {
    const counted = [...Map.groupBy(values, (value) => value)].map(([value, all]) => ({ value, count: all.length })).toSorted((a, b) => b.count - a.count);
    const rest = counted.length - shown;
    const words = counted.slice(0, shown).map(({ value, count }) => (count === 1 ? value : `${value} (${count})`));
    return [...words, ...(rest > 0 ? [`${rest} more`] : [])].join(`, `);
};

/** To the minute, in UTC: `2026-12-31 14:05 UTC`. */
export const when = (at: Date): string => `${at.toISOString().slice(0, 16).replace(`T`, ` `)} UTC`;
