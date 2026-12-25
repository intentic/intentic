import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { conversationEntry } from "../../registry/agents-store.testing.js";
import { headOf, landWorkspace, logger, sh, write } from "../tests/land-workspace.testing.js";
import { VERSION } from "../tests/version-daemon.testing.js";
import { mainTurnVersion } from "./main-turn-version.js";

// A main-tree conversation's turn, committed as it closes in a hands-off sandbox: what the turn changed goes in under the
// conversation's title and trailer, and the owner's edits it left alone stay for the quiet save.

// A tree the owner has edits in, and a turn opened over it.
const openedTurn = async (mode: SandboxSettings["mode"]) => {
    const { work, historyRoot, worktrees } = await landWorkspace({ "README.md": "# readme\n", "index.html": "<h1>hi</h1>\n", "old.html": "<p>old</p>\n" });
    await write(work, { "draft.md": "mine\n", "README.md": "# readme, the owner's\n" });
    const stamped: string[] = [];
    const services = unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", { historyRoot }),
        // SAFETY: attribution asks only whether `auth` is there, never what it holds.
        auth: {} as Services["auth"],
        workspace: workspacePaths(work),
        agents: unstubbed<Services["agents"]>("agents", {
            ids: () => ["c1"],
            entry: () => conversationEntry({ id: "c1", social: { title: { text: "tidy the landing page", source: "user" }, reactions: [] } }),
        }),
        agentWorktrees: worktrees,
        // SAFETY: the turn's commit reads the mode, the rules and the attribution policy alone off the settings.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ mode, rules: [VERSION], commitAttribution: "trailer" }) as never }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { lastSaid: async () => undefined }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async (id) => void stamped.push(id) }),
        logger,
    });
    const version = mainTurnVersion(services, "c1");
    await version.open();
    return { work, version, stamped, head: await headOf(work) };
};

test("commits what the turn changed under the conversation's title and trailer, and leaves the owner's edits", async () => {
    const { work, version, stamped } = await openedTurn("hands-off");
    // A new page, an edit, a deletion, and a second edit to a file the owner had dirty.
    await write(work, { "about.html": "<p>about</p>\n", "index.html": "<h1>hello</h1>\n", "README.md": "# readme, the owner's and the turn's too\n" });
    await unlink(join(work, "old.html"));
    await version.close();

    expect(await sh(work, "log", "-1", "--format=%B")).toBe("Agent: tidy the landing page\n\nConversation-Id: c1");
    expect((await sh(work, "show", "--name-status", "--format=", "HEAD")).split("\n").toSorted()).toEqual(["A\tabout.html", "D\told.html", "M\tREADME.md", "M\tindex.html"]);
    expect([await sh(work, "status", "--porcelain"), stamped]).toEqual(["?? draft.md", ["auto-version"]]);
});

test("commits nothing for a turn that changed nothing, nor for any turn of a hands-on sandbox", async () => {
    const idle = await openedTurn("hands-off");
    await idle.version.close();
    expect(await headOf(idle.work)).toBe(idle.head);
    const handsOn = await openedTurn("hands-on");
    await write(handsOn.work, { "about.html": "<p>about</p>\n" });
    await handsOn.version.close();
    expect(await headOf(handsOn.work)).toBe(handsOn.head);
});
