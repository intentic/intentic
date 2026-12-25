import { settlePendingVersions, versionCommitsSettled, versionMainTree } from "../version-landed.js";
import { write } from "./land-workspace.testing.js";
import { LANDED, versionedTree } from "./version-daemon.testing.js";

// A land's version commit is made off the land's own clock, after a model drafts its subject. A daemon that died in
// between left the landed paths uncommitted, and the next isolated turn took them into the owner's own edits with no
// conversation trailer.

const LAND = { message: LANDED.message, files: ["NOTES.md"] };
const OWN = { message: "Add scratch.md\n\nEdits-By: owner", files: ["scratch.md"] };

test("the boot makes the version commit a restart cut, under the land's subject and trailer, before a turn's remainder", async () => {
    const { work, boot, landThenDie, history } = await versionedTree();
    await landThenDie();
    // The owner's own edit, made while the daemon was down.
    await write(work, { "scratch.md": "mine\n" });

    const { agents, services } = await boot();
    expect(settlePendingVersions(services)).toEqual([LANDED.id]);
    // What the next isolated turn does as it opens, at once: it waits for that commit rather than taking its paths.
    await versionMainTree(services, ["root"]);
    const made = await history();
    expect(made.slice(0, 2)).toEqual([OWN, LAND]);
    expect(agents.entry(LANDED.id)?.landMarks).toBeUndefined();

    // Nothing is owed any more: a further restart commits nothing twice.
    const again = await boot();
    expect(settlePendingVersions(again.services)).toEqual([]);
    expect(await history()).toEqual(made);
});

test("a turn's remainder leaves a pending land's paths alone, and its own commit takes them once it runs", async () => {
    const { work, boot, landThenDie, history, status } = await versionedTree();
    await landThenDie();
    await write(work, { "scratch.md": "mine\n" });

    // A daemon whose settle has not run (the boot step did not reach it, or its draft outlasted the wait).
    const { services } = await boot();
    await versionMainTree(services, ["root"]);
    expect([(await history())[0], await status()]).toEqual([OWN, "?? NOTES.md"]);

    settlePendingVersions(services);
    await versionCommitsSettled(services, ["root"]);
    expect([(await history())[0], await status()]).toEqual([LAND, ""]);
});
