import { scheduledContinueRow } from "../continuation.js";

// Three Continues booked two days earlier went out at a boot and failed, with nothing saying they had been scheduled
// (2026-11-09): the turn a waiting continuation starts now opens on a row that does.
test.each([
    [59_999, undefined],
    [5 * 60_000, "5m"],
    [41 * 3_600_000 + 3 * 60_000, "41h 3m"],
    [75 * 3_600_000, "3d 3h"],
])("a Continue that waited %p ms says so as %p", (waitedMs, waited) => {
    expect(scheduledContinueRow(waitedMs)?.noticeCode).toEqual(waited === undefined ? undefined : { code: "scheduledContinue", params: { waited } });
});
