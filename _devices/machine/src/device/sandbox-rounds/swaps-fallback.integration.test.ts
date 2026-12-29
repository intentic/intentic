import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { DeviceSwap } from "@intentic/sandbox-contract/schemas/device-swaps";
import { swapsFromFiles } from "./swaps-fallback.js";

/* COMPAT(ic-swaps): remove with swaps-fallback.ts. The fallback for an ic without `ic sandbox swaps` applies ic's rule to
the records on disk, and is held to it by the contract's golden: the same file ic's test builds every row of
(ic/src/sandbox/swaps.blood). */

interface VerdictCase {
    readonly name: string;
    readonly record: string;
    readonly now: number;
    readonly swap: DeviceSwap | null;
}

// SAFETY: the golden is this repository's own file; the assertions below fail on any field it lacks.
const GOLDEN = JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/swap-verdicts.json"), "utf8")) as {
    readonly slug: string;
    readonly cases: VerdictCase[];
};

/* What only an ic with the command says of a swap: without it a sandbox on probation is looked at every minute, as it always
was (probation-watch.ts). */
const withoutPace = ({ settled: _settled, stopped: _stopped, ...swap }: DeviceSwap): DeviceSwap => swap;

test.each(GOLDEN.cases)("$name", async ({ record, now, swap }) => {
    const home = mkdtempSync(join(tmpdir(), "ic-home-"));
    writeFileSync(join(home, `sandbox-${GOLDEN.slug}.channel`), record);
    // Not one of ic's records, whatever it says.
    writeFileSync(join(home, `sandbox-${GOLDEN.slug}.log`), record);
    expect(await swapsFromFiles(home, now)).toEqual(swap === null ? [] : [withoutPace(swap)]);
});

// Every caller defers or pauses on the answer; a directory ic never made must read as "no swap", not stop the agent.
test("a home that does not exist has no swaps", async () => {
    expect(await swapsFromFiles(join(tmpdir(), "ic-home-that-was-never-made"), 0)).toEqual([]);
});
