// How many awake hours a month asks for, and the smallest size that gives them. Pure and free of the ladder itself, so
// the page's script carries these few lines and reads the sizes from the HTML the build wrote.

/** Working days in a month, on average: 52 weeks of five days over twelve months, to the nearest day. */
export const WEEKDAYS_A_MONTH = Math.round((52 * 5) / 12);
export const DAYS_A_MONTH = 30;

export const monthlyHours = (hoursADay: number, everyDay: boolean): number => Math.round(hoursADay * (everyDay ? DAYS_A_MONTH : WEEKDAYS_A_MONTH));

/** The index of the first size, smallest first, whose hours cover the month; undefined when none does. */
export const sizeFor = (needed: number, sizes: readonly number[]): number | undefined => {
    const index = sizes.findIndex((hours) => hours >= needed);
    return index === -1 ? undefined : index;
};
