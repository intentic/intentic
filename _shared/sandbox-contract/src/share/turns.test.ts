import type { TranscriptRow } from "../events/transcript.js";
import { pickTurns, turnOutline } from "./turns.js";

describe("a share of some turns", () => {
    const record: TranscriptRow[] = [
        { role: "notice", text: "Opened from an automation", rowId: "n0" },
        { role: "assistant", text: "Morning report ready.", rowId: "a0" },
        { role: "user", text: "Why is   the build\nred?", rowId: "u1", sentAt: 1000 },
        { role: "assistant", text: "A flaky test.", rowId: "a1" },
        { role: "user", text: "Fix it", sentAt: 2000 },
        { role: "assistant", text: "Done." },
    ];

    it("lists each turn by the row it opens with, a record opening on the agent being a turn of its own", () => {
        expect(turnOutline(record)).toEqual([
            { id: "n0", text: "Opened from an automation", rows: 2 },
            { id: "u1", text: "Why is the build red?", at: 1000, rows: 2 },
            { id: "@4", text: "Fix it", at: 2000, rows: 2 },
        ]);
    });

    it("keeps only the turns named, in the record's order, whatever order they were named in", () => {
        expect(pickTurns(record, ["@4", "u1"]).map((row) => row.text)).toEqual(["Why is   the build\nred?", "A flaky test.", "Fix it", "Done."]);
    });

    it("keeps everything when no turn is named, and nothing of a turn the record no longer holds", () => {
        expect(pickTurns(record, undefined)).toHaveLength(record.length);
        expect(pickTurns(record, ["gone"])).toEqual([]);
    });

    it("cuts one line of a long prompt to a recognisable head", () => {
        const [turn] = turnOutline([{ role: "user", text: "x".repeat(400) }]);
        expect(turn?.text).toHaveLength(160);
        expect(turn?.text.endsWith("…")).toBe(true);
    });
});
