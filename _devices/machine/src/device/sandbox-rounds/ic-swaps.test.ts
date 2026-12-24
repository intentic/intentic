import { readSwaps, swapsUnderway } from "./ic-swaps.js";

/* Which swaps are going on is ic's answer. These hold the choice between ic and the fallback, and what the agent does with
what ic says, without a binary. */

const ROW_LIVE = { slug: "work", phase: "cutover", at: 1_000, alive: 5_000, cutoverInProgress: true };
const ROW_DEAD = { slug: "dead", phase: "cutover", at: 1_000, cutoverInProgress: false };
const ROW_PROVING = { slug: "proving", phase: "probation", at: 1_000, probationUntil: 90_000_000, cutoverInProgress: false };

// What the fallback would say if it were asked, which no answer of ic's here is.
const FILES = [{ slug: "files", phase: "cutover", at: 1_000, cutoverInProgress: true }];

test.each([
    ["every row, with the verdict ic gave", [ROW_LIVE, ROW_DEAD, ROW_PROVING]],
    ["an empty list, which is an answer", []],
])("ic's answer is the answer: %s", async (_what, rows) => {
    expect(await readSwaps({ ic: async () => `${JSON.stringify(rows)}\n`, files: async () => FILES })).toEqual(rows);
});

// COMPAT(ic-swaps): an ic from before the command exits with its usage, or is not installed, or fails.
test.each([
    ["no ic could answer", undefined],
    ["an ic printed its usage for a verb it does not know", "error: unrecognized subcommand 'swaps'\n"],
    ["an ic answered with a shape this agent cannot read", JSON.stringify({ swaps: [] })],
    ["a row comes without ic's verdict", JSON.stringify([{ slug: "work", phase: "cutover", at: 1 }])],
])("when %s, the same rule is applied to the records here", async (_why, stdout) => {
    expect(await readSwaps({ ic: async () => stdout, files: async () => FILES })).toEqual(FILES);
});

test("a restart is held by the cutovers a live ic run is doing, and by nothing else", () => {
    expect(swapsUnderway([ROW_LIVE, ROW_DEAD, ROW_PROVING])).toEqual(["work"]);
});
