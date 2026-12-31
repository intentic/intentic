import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";
import { RAW_ROUTE_LIST } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { ApprovalSummarySchema } from "@intentic/sandbox-contract/schemas/approvals";
import { CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { type Automation, AutomationSchema } from "@intentic/sandbox-contract/schemas/automations";
import { ZoneSchema } from "@intentic/sandbox-contract/time/zone";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { approvalsDocument, fileApprovalsStore } from "../../approvals/approvals-store.js";
import { automationsDocument, fileAutomationsStore } from "../../automations/automations-store.js";
import { capabilitiesDocument, fileCapabilitiesStore } from "../../capabilities/capabilities-store.js";
import type { Services } from "../../composition.js";
import { commitOnly } from "../../git/changes/changes-index.js";
import { fileRolesStore, rolesDocument } from "../../roles/roles-store.js";
import { fileSandboxSettingsStore, settingsDocument } from "../../settings/settings-store.js";
import { CONFIG_WRITES, commitConfigWrites, commitDocumentWrites, committingConfigWrites } from "./config-write-commits.js";
import type { SettingsVersionHost } from "./settings-versions.js";

// A real repository, the real stores, and a tiny app with the middleware in front of a few routes: what matters is what
// git holds afterwards, a commit of exactly the files the app wrote, with the owner's own work around it left as it was.

const roots: string[] = [];
let stop = (): void => undefined;
afterEach(() => stop());
afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

const git = (root: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });

const SKILL = `${STATE_DIR}/config/skills/notes/SKILL.md`;
const DRAFT = `${STATE_DIR}/config/environment.d/tool.Dockerfile`;
const AUTOMATIONS = automationsDocument.path;

const asOwner = (root: string, ...args: string[]): string => git(root, "-c", "user.name=owner", "-c", "user.email=owner@example.com", ...args);

const put = (root: string, path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
};

const nightly: Automation = AutomationSchema.parse({ id: "nightly", trigger: { kind: "schedule", cron: "0 3 * * *" }, prompt: "Sweep.", enabled: true });

const workspace = (): string => {
    const root = mkdtempSync(join(tmpdir(), "config-write-commits-"));
    roots.push(root);
    git(root, "init", "-q");
    put(root, SKILL, "Take notes.\n");
    put(root, AUTOMATIONS, `${JSON.stringify([nightly], undefined, 2)}\n`);
    put(root, "notes.md", "mine\n");
    git(root, "add", "-A");
    asOwner(root, "commit", "-q", "-m", "Initialize workspace");
    return root;
};

// The daemon over `root`, its stores' writes committed from here to the end of the test. `settled` waits out the commits
// no request waits for, which queue under the repo lock.
const daemonOn = (root: string, boot?: SettingsVersionHost["boot"]) => {
    let lock: Promise<unknown> = Promise.resolve();
    // Holds the repo lock, as a land does, until the returned release.
    const land = (): (() => void) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        lock = lock.then(() => promise);
        return resolve;
    };
    const host = unstubbed<SettingsVersionHost>("services", {
        boot,
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            mainDir: () => root,
            withRepoLock: (_repo, run) => {
                const held = lock.then(run);
                lock = held.catch(() => undefined);
                return held;
            },
        }),
        git: unstubbed<Services["git"]>("git", { commitOnly }),
        logger: unstubbed<Services["logger"]>("logger", { debug: () => undefined }),
    });
    stop = commitDocumentWrites(host);
    return {
        host,
        land,
        settled: () => lock,
        settings: fileSandboxSettingsStore(join(root, settingsDocument.path)),
        automations: fileAutomationsStore(join(root, AUTOMATIONS), join(root, "history", "automation-runs.json"), join(root, "history", "automation-watch.json")),
        capabilities: fileCapabilitiesStore(join(root, capabilitiesDocument.path)),
        roles: fileRolesStore(join(root, rolesDocument.path)),
        approvals: fileApprovalsStore(join(root, approvalsDocument.path)),
    };
};

// One request to the daemon over `root` that runs `write`, on a route the table names or, by default, one it does not.
const request = async (daemon: ReturnType<typeof daemonOn>, write: () => Promise<void> | void, path = "/areas", status: 200 | 500 = 200): Promise<void> => {
    const app = new Hono<AppEnv>();
    app.use("*", commitConfigWrites(daemon.host));
    app.post("*", async (c) => {
        await write();
        return c.json({ ok: true }, status);
    });
    await app.request(path, { method: "POST" });
};
const LISTED = "/environment/approve";

const commits = (root: string, count: number): string[] =>
    git(root, "log", `-${count}`, "--format=%s|%an", "--name-only").trim().split("\n").filter((line) => line !== "");
const status = (root: string): string => git(root, "status", "--porcelain", "--untracked-files=all", "--", ".", ":!history").trim();

const connection = (id: string) => CapabilitySchema.parse({ id, kind: "mcp", config: { url: `https://${id}.example.com/mcp` } });

// A name that matches no route would commit nothing, silently: a renamed route must be renamed here too.
test("every listed route name is a route this build serves", () => {
    const names = new Set([...SANDBOX_ROUTES, ...RAW_ROUTE_LIST].map((route) => route.name));
    expect([...CONFIG_WRITES.keys()].filter((name) => !names.has(name))).toEqual([]);
});

test("a listed request's write to a file no document describes is committed on its own, and the owner's edits stay theirs, dirty and staged as they were", async () => {
    const root = workspace();
    put(root, "notes.md", "mine, edited\n");
    put(root, "draft.md", "staged\n");
    git(root, "add", "draft.md");
    const daemon = daemonOn(root);

    await request(daemon, () => put(root, DRAFT, "RUN true\n"), LISTED);
    await request(daemon, () => rmSync(join(root, SKILL)), LISTED);

    expect(commits(root, 2)).toEqual(["Settings: environment approved|intentic", SKILL, "Settings: environment approved|intentic", DRAFT]);
    expect(status(root)).toBe("A  draft.md\n M notes.md");
});

test("such a file that already held uncommitted edits is left uncommitted with the write in it, and a failed request commits none", async () => {
    const root = workspace();
    put(root, SKILL, "Edited by hand.\n");
    const head = git(root, "rev-parse", "HEAD");
    const daemon = daemonOn(root);

    await request(daemon, () => put(root, SKILL, "Saved on the page.\n"), LISTED);
    await request(daemon, () => put(root, DRAFT, "RUN true\n"), LISTED, 500);
    // Not a route the table names: a hand edit through the file API stays the owner's, a document's file too.
    await request(daemon, () => put(root, AUTOMATIONS, "[]\n"));

    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(status(root).split("\n").map((line) => line.trim()).sort()).toEqual([`?? ${DRAFT}`, `M ${AUTOMATIONS}`, `M ${SKILL}`]);
});

// Until 2026-12-21 a route had to be listed, or its handler to wrap its write, and a writer with neither left the file
// dirty: an extension taking its own update and an account an agent opened (both a connection stored), an automation its
// run switched off, the boot's move of automations' models onto the ladder.
test("a document written by nobody's request is committed by its store's announcement, saying what changed", async () => {
    const root = workspace();
    const { capabilities, automations, settings, settled } = daemonOn(root);

    await capabilities.upsert(connection("notes"));
    await settled();
    await automations.setEnabled("nightly", false);
    await settled();
    await settings.patch(() => ({ timezone: ZoneSchema.parse("Europe/Warsaw"), chatPages: false }));
    await settled();
    await automations.remove("nightly");
    await settled();

    expect(commits(root, 4)).toEqual([
        "Settings: nightly removed in automations.json|intentic",
        AUTOMATIONS,
        "Settings: timezone, chatPages, workspaceMap in settings.json|intentic",
        settingsDocument.path,
        "Settings: nightly in automations.json|intentic",
        AUTOMATIONS,
        "Settings: notes in capabilities.json|intentic",
        capabilitiesDocument.path,
    ]);
    expect(status(root)).toBe("");
});

test("a directory's entries are committed one file at a time, a removed one as gone", async () => {
    const root = workspace();
    const { approvals, settled } = daemonOn(root);

    await approvals.upsert(ApprovalSummarySchema.parse({ id: "launch", kind: "post", platform: "x", content: "We are live." }));
    await settled();
    expect(await approvals.remove("launch")).toBe(true);
    await settled();

    const file = `${approvalsDocument.path}/launch.json`;
    expect(commits(root, 1)).toEqual(["Settings: approvals/launch.json removed|intentic", file]);
    expect(git(root, "ls-files", file)).toBe("");
    expect(status(root)).toBe("");
});

test("everything one request writes is one commit, made before it is answered, whether or not it succeeds", async () => {
    const root = workspace();
    const daemon = daemonOn(root);
    const { capabilities, roles } = daemon;
    await capabilities.upsert(connection("notes"));
    await roles.upsert({ id: "studio", capabilities: ["notes"] });
    await daemon.settled();

    // A connection renamed, and the role that names it with it.
    await request(daemon, async () => {
        await capabilities.upsert(connection("wiki"));
        await capabilities.remove("notes");
        await roles.upsert({ id: "studio", capabilities: ["wiki"] });
    });
    expect(commits(root, 1)).toEqual([
        "Settings: notes removed, wiki in capabilities.json; studio in roles.json|intentic",
        capabilitiesDocument.path,
        rolesDocument.path,
    ]);

    // Under a listed route's own words, with the files no document describes.
    await request(
        daemon,
        async () => {
            put(root, DRAFT, "RUN true\n");
            await capabilities.remove("wiki");
        },
        LISTED,
    );
    expect(commits(root, 1)).toEqual(["Settings: environment approved|intentic", capabilitiesDocument.path, DRAFT]);

    await request(daemon, () => roles.remove("studio").then(() => undefined), "/areas", 500);
    expect(commits(root, 1)).toEqual(["Settings: studio removed in roles.json|intentic", rolesDocument.path]);
    expect(status(root)).toBe("");
});

test("work a request leaves running commits its own writes once the request is answered", async () => {
    const root = workspace();
    const daemon = daemonOn(root);
    const { promise: answered, resolve: release } = Promise.withResolvers<void>();
    let left: Promise<unknown> = Promise.resolve();

    await request(
        daemon,
        () => {
            left = answered.then(() => daemon.automations.setEnabled("nightly", false));
        },
        LISTED,
    );
    release();
    await left;
    await daemon.settled();

    expect(commits(root, 1)).toEqual(["Settings: nightly in automations.json|intentic", AUTOMATIONS]);
});

// Until 2026-12-31 only a request could commit a file no document describes, so an app installed by a job after its press
// was answered left environment.custom.Dockerfile uncommitted.
test("work no request waits for commits the files it names itself, and none when it throws", async () => {
    const root = workspace();
    const daemon = daemonOn(root);
    put(root, "notes.md", "mine, edited\n");
    const { promise: answered, resolve: release } = Promise.withResolvers<void>();
    let left: Promise<unknown> = Promise.resolve();

    await request(daemon, () => {
        left = answered.then(() =>
            committingConfigWrites(daemon.host, "gimp added to the environment", async () => {
                put(root, DRAFT, "RUN true\n");
                await daemon.automations.setEnabled("nightly", false);
            }),
        );
    });
    release();
    await left;
    expect(commits(root, 1)).toEqual(["Settings: gimp added to the environment|intentic", AUTOMATIONS, DRAFT]);

    const refused = committingConfigWrites(daemon.host, "gimp added to the environment", async () => {
        put(root, SKILL, "Half written.\n");
        throw new Error("no room");
    });
    await expect(refused).rejects.toThrow("no room");
    expect(commits(root, 1)).toEqual(["Settings: gimp added to the environment|intentic", AUTOMATIONS, DRAFT]);
    expect(status(root).split("\n").map((line) => line.trim()).toSorted()).toEqual([`M ${SKILL}`, "M notes.md"]);
});

test("a document that already held uncommitted edits, unstaged or staged, is written but left uncommitted", async () => {
    const root = workspace();
    const daemon = daemonOn(root);
    const head = git(root, "rev-parse", "HEAD");
    const byHand = `${JSON.stringify([nightly, { ...nightly, id: "mine" }], undefined, 2)}\n`;

    put(root, AUTOMATIONS, byHand);
    await daemon.automations.setEnabled("nightly", false);
    await request(daemon, () => daemon.automations.setEnabled("nightly", true).then(() => undefined));
    await daemon.settled();
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(status(root)).toBe(`M ${AUTOMATIONS}`);

    // Staged, then put back on disk: the index still holds what the owner means to commit.
    git(root, "add", AUTOMATIONS);
    git(root, "restore", "--source=HEAD", "--worktree", AUTOMATIONS);
    await daemon.automations.setEnabled("nightly", false);
    await daemon.settled();
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
});

test("an edit the owner makes between two of the app's writes keeps the second uncommitted, until they commit it", async () => {
    const root = workspace();
    const { automations, settled } = daemonOn(root);
    await automations.setEnabled("nightly", false);
    await settled();
    const head = git(root, "rev-parse", "HEAD");

    put(root, AUTOMATIONS, `${JSON.stringify([{ ...nightly, prompt: "Sweep well." }], undefined, 2)}\n`);
    await automations.setEnabled("nightly", false);
    await settled();
    expect(git(root, "rev-parse", "HEAD")).toBe(head);

    asOwner(root, "commit", "-qam", "By hand");
    await automations.setEnabled("nightly", true);
    await settled();
    expect(commits(root, 2)).toEqual(["Settings: nightly in automations.json|intentic", AUTOMATIONS, "By hand|owner", AUTOMATIONS]);
    expect(status(root)).toBe("");
});

test("an edit the owner makes while the commit waits for a land keeps both uncommitted", async () => {
    const root = workspace();
    const { automations, land, settled } = daemonOn(root);
    const head = git(root, "rev-parse", "HEAD");
    const landed = land();

    await automations.setEnabled("nightly", false);
    put(root, AUTOMATIONS, `${JSON.stringify([{ ...nightly, enabled: false, prompt: "Sweep well." }], undefined, 2)}\n`);
    landed();
    await settled();

    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(status(root)).toBe(`M ${AUTOMATIONS}`);
});

test("writes that overtake the commits of the ones before them all end up committed", async () => {
    const root = workspace();
    const daemon = daemonOn(root);

    const inRequest = request(daemon, async () => {
        for (let step = 0; step < 6; step += 1) {
            await daemon.automations.setEnabled("nightly", step % 2 === 1);
        }
        await daemon.automations.upsert({ ...nightly, prompt: "Sweep twice." });
    });
    for (let step = 0; step < 6; step += 1) {
        await daemon.automations.upsert({ ...nightly, id: `job-${step}` });
    }
    await inRequest;
    await daemon.settled();

    expect(status(root)).toBe("");
    expect((await daemon.automations.list()).length).toBe(7);
});

test("the same document in another checkout is that conversation's work, and is not committed", async () => {
    const root = workspace();
    const { settled } = daemonOn(root);
    const checkout = workspace();
    const head = git(checkout, "rev-parse", "HEAD");

    await fileRolesStore(join(checkout, rolesDocument.path)).upsert({ id: "studio", capabilities: [] });
    await settled();

    expect(git(checkout, "rev-parse", "HEAD")).toBe(head);
    expect(status(checkout)).toBe(`?? ${rolesDocument.path}`);
});

// A workspace that brought its own `.git` excludes `.intentic` altogether: the write stays a plain file, and the save
// still succeeds.
test("a workspace that ignores its settings folder keeps the write uncommitted, without failing it", async () => {
    const root = workspace();
    writeFileSync(join(root, ".git", "info", "exclude"), "/.intentic/\n");
    git(root, "rm", "-r", "-q", "--cached", STATE_DIR);
    asOwner(root, "commit", "-q", "-m", "untrack settings");
    const head = git(root, "rev-parse", "HEAD");
    const { settings, settled } = daemonOn(root);

    await settings.patch(() => ({ chatPages: false }));
    await settled();

    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect((await settings.get()).chatPages).toBe(false);
});

// Settings open while the boot is still at work on the workspace's repository.
test("a setting saved before the repositories are ready is answered at once and committed when they are", async () => {
    const root = workspace();
    const head = git(root, "rev-parse", "HEAD");
    const ready = Promise.withResolvers<void>();
    let open = false;
    const daemon = daemonOn(root, { isOpen: () => open, opened: () => ready.promise });

    await request(daemon, () => daemon.settings.patch(() => ({ chatPages: false })).then(() => undefined));
    await daemon.settled();
    expect(git(root, "rev-parse", "HEAD")).toBe(head);

    open = true;
    ready.resolve();
    await ready.promise;
    await Promise.resolve();
    await daemon.settled();
    expect(commits(root, 1).at(-1)).toBe(settingsDocument.path);
    expect(status(root)).toBe("");
});
