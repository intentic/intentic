import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createPaneRenderer, type PaneUpdate } from "../../src/logs/pane-log-clean.js";
import { compile, compiler } from "./compile.js";
import { randomStream } from "./vt-streams.js";

// The screen of vt-screen.h held against the xterm.js renderer it stands in for: the same random streams, cut into the
// same chunks, and after each the same answer to "which bytes of the log stand, and what follows them".

const cc = compiler();
const native = requires(cc !== undefined, "a C compiler", { absentOnCi: "the image builds the native helpers with its own compiler" });

const CASES = 250;
const FAILURES_SHOWN = 3;

interface Expected extends PaneUpdate {
    readonly seed: number;
    readonly chunk: number;
}

let root = "";
beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vt-screen-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const words = (...values: number[]): Buffer => {
    const bytes = Buffer.alloc(4 * values.length);
    values.forEach((value, at) => bytes.writeUInt32LE(value, 4 * at));
    return bytes;
};

// The streams as the driver's commands (vt-driver.c), and what xterm.js makes of them.
const streams = async (): Promise<{ readonly commands: readonly Buffer[]; readonly expected: readonly Expected[] }> => {
    const commands: Buffer[] = [];
    const expected: Expected[] = [];
    for (let seed = 0; seed < CASES; seed++) {
        const { chunks, ...size } = randomStream(seed);
        const renderer = createPaneRenderer(size);
        commands.push(Buffer.from("n"), words(size.cols, size.rows, size.scrollback));
        for (const [chunk, { bytes, update }] of chunks.entries()) {
            await renderer.write(bytes); // one terminal, fed in order
            commands.push(Buffer.from("w"), words(bytes.length), bytes);
            if (update) {
                commands.push(Buffer.from("u"));
                expected.push({ seed, chunk, ...renderer.update() });
            }
        }
    }
    return { commands, expected };
};

const differences = (answers: Buffer, expected: readonly Expected[]): unknown[] => {
    const found = new Map<number, unknown>();
    let at = 0;
    for (const { seed, chunk, keep, text } of expected) {
        const [nativeKeep, length] = [answers.readUInt32LE(at), answers.readUInt32LE(at + 4)];
        const nativeText = answers.toString("utf8", at + 8, at + 8 + length);
        at += 8 + length;
        if ((nativeKeep !== keep || nativeText !== text) && !found.has(seed)) {
            found.set(seed, { seed, chunk, xterm: { keep, text }, native: { keep: nativeKeep, text: nativeText } });
        }
    }
    expect(at).toBe(answers.length);
    return [...found.values()].slice(0, FAILURES_SHOWN);
};

describe.skipIf(!native.runs)(native.title("the native screen"), () => {
    it("leaves the log as xterm.js does, whatever a program prints", async () => {
        const driver = join(root, "vt-driver");
        compile(cc as string, "tests/vt-driver.c", driver);
        const said = jest.spyOn(console, "error").mockImplementation(() => {}); // xterm.js on every sequence it refuses
        const { commands, expected } = await streams();
        said.mockRestore();
        expect(expected.length).toBeGreaterThan(CASES);
        for (const portable of [0, 1]) {
            const { status, signal, stdout } = spawnSync(driver, { input: Buffer.concat([Buffer.from("s"), words(portable), ...commands]), maxBuffer: 1 << 30 });
            expect({ status, signal }).toEqual({ status: 0, signal: null });
            expect(differences(stdout, expected)).toEqual([]);
        }
    });

    it("passes its own checks", () => {
        const checks = join(root, "native-unit");
        compile(cc as string, "tests/native-unit.c", checks);
        const { status, stdout, stderr } = spawnSync(checks, { encoding: "utf8" });
        expect({ status, output: status === 0 ? "" : stdout + stderr }).toEqual({ status: 0, output: "" });
    });
});
