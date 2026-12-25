import { headOf, sh, write } from "../tests/land-workspace.testing.js";
import { LANDED, versionedTree } from "../tests/version-daemon.testing.js";
import { settlePendingVersions, versionMainTree } from "../version-landed.js";
import { saveOwnEdits } from "./quiet-save.js";

// One repo's quiet save over a real main tree.

const own = (subject: string): string => `${subject}\n\nEdits-By: owner`;

test("commits the owner's edits under a subject that names them, and nothing where there are none", async () => {
    const { work, boot, history, status } = await versionedTree();
    const { services } = await boot();
    for (const { files, subject } of [
        { files: { "README.md": "# readme, edited\n" }, subject: "Edit README.md" },
        { files: { "site/blog/one.md": "one\n", "site/blog/two.md": "two\n" }, subject: "Add 2 files in site/blog" },
    ]) {
        await write(work, files);
        expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
        expect((await history())[0]).toEqual({ message: own(subject), files: Object.keys(files) });
    }
    expect([await status(), await saveOwnEdits(services, "root")]).toEqual(["", { kind: "clean" }]);
});

test("edits a turn's start commits are named as a quiet save names them", async () => {
    const { work, boot, history } = await versionedTree();
    const { services } = await boot();
    await write(work, { "art/mist.png": "new\n", "art/mist-old.png": "old\n" });
    expect(await versionMainTree(services, ["root"])).toEqual(["root"]);
    expect((await history())[0]).toEqual({ message: own("Add 2 files in art"), files: ["art/mist-old.png", "art/mist.png"] });
    expect(await versionMainTree(services, ["root"])).toEqual([]);
});

test("leaves a repo halted mid-merge alone", async () => {
    const { work, boot, status } = await versionedTree();
    const { services } = await boot();
    await write(await sh(work, "rev-parse", "--absolute-git-dir"), { MERGE_HEAD: `${await headOf(work)}\n` });
    await write(work, { "notes.md": "mine\n" });
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "operation-open", operation: "merge" });
    expect(await status()).toBe("?? notes.md");
});

test("waits for a land's version commit, then saves what is the owner's around it", async () => {
    const { work, boot, landThenDie, history, status } = await versionedTree();
    await landThenDie();
    await write(work, { "scratch.md": "mine\n" });

    // Owed and not yet being made: the save leaves the land's paths for it.
    const { services } = await boot();
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    expect([(await history())[0], await status()]).toEqual([{ message: own("Add scratch.md"), files: ["scratch.md"] }, "?? NOTES.md"]);

    // Being made: the save waits for it rather than racing it.
    await write(work, { "README.md": "# readme, edited\n" });
    settlePendingVersions(services);
    const held = await saveOwnEdits(services, "root");
    if (held.kind !== "land-pending") {
        throw new Error(`the save did not wait for the land's commit: ${held.kind}`);
    }
    await held.settled;
    expect(await saveOwnEdits(services, "root")).toEqual({ kind: "saved" });
    expect((await history()).slice(0, 2)).toEqual([
        { message: own("Edit README.md"), files: ["README.md"] },
        { message: LANDED.message, files: ["NOTES.md"] },
    ]);
});
