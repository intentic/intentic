import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileHandoverLedger, handoverSignature } from "./backup-handovers.js";

// Which backup problems were handed to an agent, as a restarted daemon reads them back off the history volume.

let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "backup-handovers-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

test("a hand-over written before a restart is found after it, and goes when the repository's problem is over", async () => {
    const key = { repo: "site", kind: "hook", signature: handoverSignature("pre-push hook failed at 3f9c2a1b in 12 tests") };
    await fileHandoverLedger(root).add({ ...key, conversation: "backup-fix-site-1", at: 1 });

    const restarted = fileHandoverLedger(root);
    const again = { ...key, signature: handoverSignature("pre-push hook failed at 7d01e4c9 in 13 tests") };
    expect(await restarted.find(again)).toMatchObject({ conversation: "backup-fix-site-1" });
    expect(await restarted.find({ ...key, kind: "too-large" })).toBeUndefined();

    await restarted.forget("site");
    expect(await fileHandoverLedger(root).find(key)).toBeUndefined();
});
