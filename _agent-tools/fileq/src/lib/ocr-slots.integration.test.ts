/* The machine-wide OCR slots: flock locks in a directory every process shares. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { ocrSlotCount, runInOcrSlot } from "./ocr-slots.js";
import { onPath } from "./tools.js";

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fileq-ocr-slots-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

test("one slot per eight cores and per 8 GiB, never none and never more than two", () => {
    const GiB = 1024 ** 3;
    expect([ocrSlotCount(4, 64 * GiB), ocrSlotCount(16, 64 * GiB), ocrSlotCount(64, 256 * GiB), ocrSlotCount(16, 12 * GiB), ocrSlotCount(1, GiB)]).toEqual([1, 2, 2, 1, 1]);
});

const flock = requires(onPath("flock"), "flock (util-linux) on PATH");
const run = (script: string, options: { slots?: number; lockDir?: string } = {}) =>
    runInOcrSlot("sh", ["-c", script], { slots: 1, lockDir: dir, timeoutMs: 30_000, ...options });

test.skipIf(!flock.runs)(flock.title("with one slot, runs take turns, each keeping its own output"), async () => {
    // Making the folder fails while another run still holds it.
    const results = await Promise.all(["a", "b", "c"].map((name) => run(`mkdir ${dir}/held || exit 9; sleep 0.05; rmdir ${dir}/held; echo ${name}`)));
    expect(results.map((result) => [result.exitCode, result.stdout.text])).toEqual([
        [0, "a\n"],
        [0, "b\n"],
        [0, "c\n"],
    ]);
});

test.skipIf(!flock.runs)(flock.title("with two slots, two runs go at once"), async () => {
    // Each ends only once it has seen the other start.
    const meet = (own: string, other: string) => run(`touch ${dir}/${own}; until [ -e ${dir}/${other} ]; do sleep 0.02; done; echo met`, { slots: 2 });
    const results = await Promise.all([meet("a", "b"), meet("b", "a")]);
    expect(results.map((result) => result.stdout.text)).toEqual(["met\n", "met\n"]);
});

test.skipIf(!flock.runs)(flock.title("the command's own exit code comes back, and a lock directory flock cannot use costs the slot, not the run"), async () => {
    expect(await run("echo read; exit 1")).toMatchObject({ exitCode: 1, stdout: { text: "read\n" } });
    expect(await run("echo read", { lockDir: join(dir, "missing", "deeper") })).toMatchObject({ exitCode: 0, stdout: { text: "read\n" } });
});
