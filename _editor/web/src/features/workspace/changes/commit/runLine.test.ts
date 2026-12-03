import type { IndexRun } from "@intentic/sandbox-contract/schemas/git/index-run";
import { phaseWords } from "./runLine";

// A Stage or Commit run waiting in a repo whose landed work is still having its generated files written waits on those
// files (GitChanges.deriving), and says so rather than reading as a lock nobody can name.

const waiting: IndexRun = { status: `running`, id: `run`, repo: `root`, op: `commit`, phase: `waiting`, command: `git commit`, output: `` };

test("a run waiting where generated files are being written says it waits on them", () => {
    expect(phaseWords(`root`, waiting, [`root`])).toBe(`Waiting for generated files in root…`);
});

test("a run waiting anywhere else waits for the repo", () => {
    expect(phaseWords(`root`, waiting)).toBe(`Waiting for root to be free…`);
    expect(phaseWords(`root`, waiting, [`app`])).toBe(`Waiting for root to be free…`);
});
