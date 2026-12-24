import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sidecarPathFor } from "@intentic/fileq/sidecar";
import { deriveText, readDerivedText, subscribeDerived } from "./derived-text.js";
import { type ExecFn, NO_FILEQ } from "./fileq.js";

/* The on-demand half: what a reader gets back when they ask for a file to be rendered now. */

let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "derived-text-"));
});
const writeShadow = async (relPath: string, body: string): Promise<void> => {
    const path = sidecarPathFor(root, relPath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `---\nsource: ${relPath}\nsha256: abc\nderiver: archive+tar v1\n---\n\n${body}\n`);
};

// A zip's magic, so the file is one a reader claims before any rendering of it exists.
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

test.each([
    ["fileq's own refusal", { code: 1, stdout: '{"kind":"skipped","relPath":"x.pdf","reason":"too-large (300 MB)"}\n' }, "undeliverable", "too-large (300 MB)"],
    ["a run past its limit", { code: null, killed: true, signal: "SIGTERM", stdout: "" }, "undeliverable", "fileq ran past its 120s limit and was stopped"],
    ["a crash", { code: 134, stdout: "" }, "undeliverable", "fileq failed: exit"],
    ["no fileq here, which blames the sandbox and not the file", { code: "ENOENT", stdout: "" }, "broken", NO_FILEQ],
] as const)("%s comes back as the reason", async (_what, failure, state, reason) => {
    const exec: ExecFn = () => Promise.reject(Object.assign(new Error("exit"), failure));
    expect(await deriveText(root, "x.pdf", exec)).toEqual({ present: false, path: "x.pdf", derivable: false, state, reason });
});

// Opening a file asks for a derivation without anyone pressing a button, so sharing a run and the two slots are what
// keeps a reader walking a folder of documents from putting a child process per file on the box at once.
test("asks for one file share its run: a reader arriving meanwhile is told it is being read, and hears the text land", async () => {
    await writeFile(join(root, "slow.zip"), ZIP);
    const gate = Promise.withResolvers<void>();
    const commands: string[][] = [];
    const exec: ExecFn = async (command, args) => {
        commands.push([command, ...args]);
        await gate.promise;
        await writeShadow("slow.zip", "- Archive: zip");
        return { stdout: '{"kind":"derived","relPath":"slow.zip"}\n' };
    };
    const heard: string[][] = [];
    const stop = subscribeDerived((paths) => heard.push(paths));
    try {
        const first = deriveText(root, "slow.zip", exec);
        const second = deriveText(root, "slow.zip", exec);
        expect(await readDerivedText(root, "slow.zip")).toMatchObject({ present: false, derivable: true, state: "deriving" });
        gate.resolve();
        expect(await first).toMatchObject({ present: true, state: "idle", deriver: "archive+tar v1", content: "- Archive: zip\n" });
        expect(await second).toEqual(await first);
        expect(heard).toEqual([["slow.zip"]]);
        expect(commands).toEqual([["fileq", "derive", "--json", "slow.zip"]]);
        // The sharing lasts exactly as long as the run: the next ask is a fresh one, since the file may have moved on.
        await deriveText(root, "slow.zip", exec);
        expect(commands).toHaveLength(2);
    } finally {
        stop();
    }
});

test("never more than two children at once, however many files a reader opens", async () => {
    let live = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const exec: ExecFn = async () => {
        live += 1;
        peak = Math.max(peak, live);
        await new Promise<void>((resolve) => releases.push(resolve));
        live -= 1;
        return { stdout: '{"kind":"skipped","relPath":"x","reason":"unsupported"}\n' };
    };
    const all = Promise.all(Array.from({ length: 6 }, (_, index) => deriveText(root, `file${index}.zip`, exec)));
    // Released one at a time, so a queue that let everything through would have shown its peak before the first ends.
    const releaseNext = async (): Promise<void> => {
        let release = releases.shift();
        while (release === undefined) {
            await new Promise((resolve) => setImmediate(resolve));
            release = releases.shift();
        }
        release();
    };
    for (let child = 0; child < 6; child += 1) {
        await releaseNext();
    }
    await all;
    expect(peak).toBe(2);
});

// The same relative path under two roots is two files: a run in one must neither be shared with nor reported to a reader
// of the other.
test("a derivation under one root is not another root's, though the relative path is the same", async () => {
    const other = await mkdtemp(join(tmpdir(), "derived-text-other-"));
    try {
        await writeFile(join(root, "same.zip"), ZIP);
        await writeFile(join(other, "same.zip"), ZIP);
        const gate = Promise.withResolvers<void>();
        let runs = 0;
        const exec: ExecFn = async () => {
            runs += 1;
            await gate.promise;
            return { stdout: "" };
        };
        const held = deriveText(root, "same.zip", exec);

        expect(await readDerivedText(other, "same.zip")).toMatchObject({ present: false, derivable: true, state: "idle" });
        const second = deriveText(other, "same.zip", exec);
        gate.resolve();
        await Promise.all([held, second]);
        expect(runs).toBe(2);
    } finally {
        await rm(other, { recursive: true, force: true });
    }
});
