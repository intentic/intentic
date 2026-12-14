import { execFile } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Rule, SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { commitRootBaseline, ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { conversationEntry } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { createAgentWorktrees } from "../../worktrees/worktrees.js";
import { mainTurnVersion } from "./main-turn-version.js";

// A main-tree conversation's turn, committed as it closes in a hands-off sandbox: what the turn changed goes in under the
// conversation's title and trailer, and the owner's edits it left alone stay for the quiet save.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);

const ID = "c1";
const TITLE = "tidy the landing page";
const VERSION: Rule = { id: "auto-version", label: "Version lands", moment: "agent.landed", action: { kind: "builtin", name: "version-landed" }, enabled: true };

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const setup = async (settings: Pick<SandboxSettings, "mode" | "rules"> = { mode: "hands-off", rules: [VERSION] }) => {
    const base = await mkdtemp(join(tmpdir(), "intentic-main-turn-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "README.md"), "# readme\n");
    await writeFile(join(work, "index.html"), "<h1>hi</h1>\n");
    await writeFile(join(work, "old.html"), "<p>old</p>\n");
    await commitRootBaseline(workspace);
    const worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });
    const stamped: string[] = [];
    const services = unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", { historyRoot }),
        // SAFETY: attribution asks only whether `auth` is there, never what it holds.
        auth: {} as Services["auth"],
        workspace,
        agents: unstubbed<Services["agents"]>("agents", {
            ids: () => [ID],
            entry: () => conversationEntry({ id: ID, social: { title: { text: TITLE, source: "user" }, reactions: [] } }),
        }),
        agentWorktrees: worktrees,
        // SAFETY: the turn's commit reads the mode, the rules and the attribution policy alone off the settings.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ ...settings, commitAttribution: "trailer" }) as never }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { lastSaid: async () => undefined }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async (id) => void stamped.push(id) }),
        logger,
    });
    return { work, services, stamped };
};

// A placement starts the open's reading in the background; the test waits for it, so the turn writes after it.
const opened = async (services: Services) => {
    const version = mainTurnVersion(services, ID);
    await version.open();
    return version;
};

test("commits what the turn changed under the conversation's title and trailer, and leaves the owner's edits", async () => {
    const { work, services, stamped } = await setup();
    // The owner's, from before the turn: one the turn leaves alone, and one it edits again.
    await writeFile(join(work, "draft.md"), "mine\n");
    await writeFile(join(work, "README.md"), "# readme, the owner's\n");
    const version = await opened(services);

    // The turn: a new page, an edit, a deletion, and a second edit to a file the owner had dirty.
    await writeFile(join(work, "about.html"), "<p>about</p>\n");
    await writeFile(join(work, "index.html"), "<h1>hello</h1>\n");
    await unlink(join(work, "old.html"));
    await writeFile(join(work, "README.md"), "# readme, the owner's and the turn's too\n");
    await version.close();

    expect(await sh(work, "log", "-1", "--format=%B")).toBe(`Agent: ${TITLE}\n\nConversation-Id: ${ID}`);
    expect((await sh(work, "show", "--name-status", "--format=", "HEAD")).split("\n").toSorted()).toEqual(["A\tabout.html", "D\told.html", "M\tREADME.md", "M\tindex.html"]);
    expect(await sh(work, "status", "--porcelain")).toBe("?? draft.md");
    expect(stamped).toEqual(["auto-version"]);
});

test("a turn that changed nothing commits nothing", async () => {
    const { work, services } = await setup();
    await writeFile(join(work, "draft.md"), "mine\n");
    const head = await sh(work, "rev-parse", "HEAD");
    const version = await opened(services);
    await version.close();
    expect(await sh(work, "rev-parse", "HEAD")).toBe(head);
});

test("a hands-on sandbox leaves the turn's work for the owner", async () => {
    const { work, services } = await setup({ mode: "hands-on", rules: [VERSION] });
    const head = await sh(work, "rev-parse", "HEAD");
    const version = await opened(services);
    await writeFile(join(work, "about.html"), "<p>about</p>\n");
    await version.close();
    expect(await sh(work, "rev-parse", "HEAD")).toBe(head);
    expect(await sh(work, "status", "--porcelain")).toBe("?? about.html");
});
