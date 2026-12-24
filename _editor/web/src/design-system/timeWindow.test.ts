import { formatUntil } from "@intentic/ui/time";

// The one "how far ahead" phrase: the clock and which day, on the reader's own calendar, so these instants are built
// in the runner's zone rather than UTC. Past tomorrow it is the kit's weekday-or-date, which it does not restate.
test(`an instant ahead reads as the clock and today or tomorrow, counted on the reader's calendar`, () => {
    const now = new Date(2026, 8, 28, 16, 30).getTime();
    expect(formatUntil(new Date(2026, 8, 28, 23, 59).getTime(), now)).toBe(`23:59 today`);
    expect(formatUntil(new Date(2026, 8, 29, 0, 0).getTime(), now)).toBe(`00:00 tomorrow`);
    expect(formatUntil(new Date(2026, 8, 29, 14, 5).getTime(), now)).toBe(`14:05 tomorrow`);
    expect(formatUntil(new Date(2026, 8, 30, 9, 0).getTime(), now)).not.toContain(`tomorrow`);
});
