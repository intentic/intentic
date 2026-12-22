import { formatClock, formatDate, formatDayMonthTime } from "@intentic/extension-ui/format";

/** A wall-clock minute, with its day once it is not today's: "10:20", "Sep 24, 09:10". */
export const when = (at: number): string => (formatDate(at) === formatDate(Date.now()) ? formatClock(at) : formatDayMonthTime(at));
