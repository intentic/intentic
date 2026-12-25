import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSecretNotes, secretNotesDocument } from "./secret-notes.js";

// The notes kept beside the secrets (secret-notes.ts): a person's group stays theirs whatever an agent says, an agent's
// own pick is its to change, how a secret came is kept once, a removed entry's note goes with it, and an unreadable file
// is refused rather than written over.

let state: string;
let path: string;

beforeEach(async () => {
    state = await mkdtemp(join(tmpdir(), "intentic-secret-notes-"));
    path = join(state, secretNotesDocument.path);
});

afterEach(async () => {
    await rm(state, { recursive: true, force: true });
});

const ASKED = { how: "asked", at: 1, conversation: "conv-1", where: "the Authorization header" } as const;

test("the file is the owner's alone, and one this build cannot read is refused for writes rather than written over", async () => {
    const notes = fileSecretNotes(path);
    await notes.setGroup("STRIPE_KEY", "billing", "owner");
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    await writeFile(path, JSON.stringify({ STRIPE_KEY: { group: { name: "billing", by: "somebody" } } }));
    await expect(notes.all()).rejects.toThrow(`the secret notes at ${path} could not be read`);
    await expect(notes.setGroup("OTHER", "billing", "owner")).rejects.toThrow("could not be read by this build");
    await expect(notes.setAbout("OTHER", ASKED)).rejects.toThrow("could not be read by this build");
});
