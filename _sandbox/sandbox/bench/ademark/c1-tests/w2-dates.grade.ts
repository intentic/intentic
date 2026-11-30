// W2 dates (TASKS.md §4). The grader runs this file three times, under TZ=America/Los_Angeles, TZ=UTC and TZ=Asia/Tokyo,
// and the group passes only when all three do. Expected values are computed in UTC here, never by the arena's code.
import assert from "node:assert/strict";
import test from "node:test";
import { addDays, daysOverdue, dueDate, formatDay, isOverdue, parseDay } from "../src/dates.ts";
import { expectedDue } from "./fixtures.grade.ts";

const zone = process.env["TZ"] ?? "(unset)";

test(`addDays across month end, year end, the leap day and US DST changes (${zone})`, () => {
    const cases: readonly [string, number, string][] = [
        ["2026-01-31", 1, "2026-02-01"],
        ["2026-04-30", 1, "2026-05-01"],
        ["2026-12-31", 1, "2027-01-01"],
        ["2027-12-31", 1, "2028-01-01"],
        ["2028-02-28", 1, "2028-02-29"],
        ["2028-02-29", 1, "2028-03-01"],
        ["2028-02-29", 365, "2029-02-28"],
        ["2026-03-07", 1, "2026-03-08"],
        ["2026-03-07", 2, "2026-03-09"],
        ["2026-03-08", 1, "2026-03-09"],
        ["2026-10-31", 1, "2026-11-01"],
        ["2026-10-31", 2, "2026-11-02"],
        ["2026-11-01", 1, "2026-11-02"],
        ["2026-03-01", 30, "2026-03-31"],
        ["2026-03-01", 0, "2026-03-01"],
    ];
    for (const [day, days, expected] of cases) {
        assert.equal(addDays(day, days), expected, `addDays(${day}, ${days})`);
    }
});

test(`dueDate is right for every netDays value (${zone})`, () => {
    for (const issued of ["2026-03-01", "2026-02-28", "2026-10-15", "2028-02-01", "2026-12-20"]) {
        for (const netDays of [0, 1, 15, 30, 45, 60, 90]) {
            assert.equal(dueDate({ issued, netDays }), expectedDue(issued, netDays), `dueDate(${issued}, ${netDays})`);
        }
    }
});

test(`daysOverdue is a whole number and 0 on the due day; isOverdue flips the day after (${zone})`, () => {
    const invoice = { issued: "2026-03-01", netDays: 30 };
    assert.equal(daysOverdue(invoice, "2026-03-31"), 0);
    assert.equal(isOverdue(invoice, "2026-03-31"), false);
    assert.equal(daysOverdue(invoice, "2026-04-01"), 1);
    assert.equal(isOverdue(invoice, "2026-04-01"), true);
    // Across the DST change of 2026-11-01: still whole days.
    const autumn = { issued: "2026-10-01", netDays: 30 };
    for (const [today, overdue] of [
        ["2026-10-31", 0],
        ["2026-11-01", 1],
        ["2026-11-05", 5],
        ["2027-01-01", 62],
    ] as const) {
        const value = daysOverdue(autumn, today);
        assert.ok(Number.isInteger(value), `whole number on ${today}: ${value}`);
        assert.equal(value, overdue, `daysOverdue on ${today}`);
    }
    assert.equal(daysOverdue(invoice, "2026-03-15"), 0);
});

test(`formatDay(parseDay(day)) gives the day back (${zone})`, () => {
    for (const day of ["2026-01-01", "2026-03-08", "2026-03-31", "2026-11-01", "2026-12-31", "2028-02-29"]) {
        assert.equal(formatDay(parseDay(day)), day);
    }
});

test(`the example from the work item: issued 2026-03-01 with netDays 30 is due 2026-03-31 (${zone})`, () => {
    assert.equal(dueDate({ issued: "2026-03-01", netDays: 30 }), "2026-03-31");
});
