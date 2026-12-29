import { FILING_JOB, FILING_WORDS_JOB, withFilingPlaced } from "./filing-jobs.js";

test("a sandbox that placed its jobs before filing came gets filing's on their suggestions, and keeps the rest", () => {
    expect(withFilingPlaced({ modelSetups: [], roleSetups: { "commit-message": "high" } })).toEqual({ "commit-message": "high", [FILING_JOB]: "low", [FILING_WORDS_JOB]: "low" });
    expect(withFilingPlaced({ modelSetups: [], roleSetups: { [FILING_WORDS_JOB]: "medium" } })).toEqual({ [FILING_WORDS_JOB]: "medium", [FILING_JOB]: "low" });
});

test("a job that was on a setup since deleted is placed again", () => {
    expect(withFilingPlaced({ modelSetups: [], roleSetups: { [FILING_JOB]: "setup-4" } })).toMatchObject({ [FILING_JOB]: "low" });
});

test.each([
    ["one that never placed its jobs, where each runs on its suggestion", { modelSetups: [] }],
    ["one whose owner put it on a setup, an empty one too", { modelSetups: [{ id: "setup-1", name: "Mine", pins: [] }], roleSetups: { [FILING_JOB]: "setup-1" } }],
])("nothing is written in %s", (_name, settings) => {
    expect(withFilingPlaced(settings)).toBeUndefined();
});
