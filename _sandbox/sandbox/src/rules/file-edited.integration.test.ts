import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATTRIBUTION_ENV, TURN_PROOF_ENV, WORKLOAD_ENV } from "../seams/workload-stamp.js";
import { spawnEditCommand } from "./file-edited.js";

/* The default runner against real children: its answers, and what the line it runs is handed. What the ceiling kills and
   the rank the line runs at are workload/run-check.integration.test.ts's. */

const scratch = (): string => mkdtempSync(join(tmpdir(), "file-edited-"));

test("a check that passed, one that found something and one past its ceiling, which judged nothing", async () => {
    expect(await spawnEditCommand(scratch())("echo clean", 10_000)).toEqual({ status: "passed", output: "clean\n" });
    expect(await spawnEditCommand(scratch())("echo 'no-unused-vars' >&2; exit 1", 10_000)).toEqual({ status: "failed", output: "no-unused-vars\n" });
    expect(await spawnEditCommand(scratch())("sleep 31", 500)).toEqual({ status: "error", output: "did not finish within 1s" });
});

// The turn's shell variables (harness-hooks.ts) are laid over the daemon's, never in place of them, and the line carries
// its conversation's name for the count alone: never the turn's own stamp, which a CLI would send as the turn, nor its proof.
test("the line is handed the turn's variables and its conversation's name, never the turn's stamp or proof", async () => {
    const inherited = { ...process.env };
    // This test may itself run inside a turn, whose stamp the daemon never has.
    for (const key of [WORKLOAD_ENV, TURN_PROOF_ENV, ATTRIBUTION_ENV]) {
        delete process.env[key];
    }
    try {
        const line = `printf "%s|%s|%s|%s" "$TURN_CARD_PROBE" "\${PATH:+path}" "\${${ATTRIBUTION_ENV}:-unstamped}" "\${${WORKLOAD_ENV}:-}\${${TURN_PROOF_ENV}:-}"`;
        expect((await spawnEditCommand(scratch(), { TURN_CARD_PROBE: "from the card" }, "conv-a")(line, 10_000)).output).toBe("from the card|path|conv-a|");
        expect((await spawnEditCommand(scratch())(line, 10_000)).output).toBe("|path|unstamped|");
    } finally {
        Object.assign(process.env, inherited);
    }
});
