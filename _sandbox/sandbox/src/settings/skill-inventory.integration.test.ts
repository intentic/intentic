import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { SandboxSettings, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { readSkill, RETIRED_OWNER, SANDBOX_OWNER, skillFolderFiles, skillInventory } from "./skill-inventory.js";
import { createTurnFrames } from "../agent/run/frames/frame-reducers.js";
import { recordSkillUses } from "../store/skills/skill-uses.js";
import { stampSkill } from "../store/loaded-skills.js";
import { roleSkillsRoot, writeRoleSkill } from "../roles/role-kit.js";
import { scanSkillFolders, SKILL_FILE } from "../skill-file.js";
import { recordJudged, recordReach, recordSkillsHad } from "../results/result-ledger.js";
import { ownSkillDir, reconcileBakedSkills, switchOwnSkill, writeOwnSkill } from "./skills.js";

// The image's own plugin dirs; none by default, as on a bare dev run.
interface BakedPlugins {
    readonly webqPluginDir: string;
}

// A row's origin decides its switch, edit, and delete controls; getting it wrong is a functional bug, not cosmetic.
// Tests build the four directory shapes the inventory reads: loaded folder, owner's store, plugin and extension
// checkouts.
const stubServices = (
    root: string,
    capabilities: readonly Capability[],
    settings: SandboxSettings,
    roles: readonly Role[] = [],
    baked: BakedPlugins = { webqPluginDir: "" },
): Services =>
    unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", {
            read: (path) => readFile(path, "utf8").catch(() => undefined),
            write: async (path, content) => {
                await mkdir(dirname(path), { recursive: true });
                await writeFile(path, content);
            },
            // Reconcile removes every baked skill omitted from the enabled list, so a partial list here also exercises
            // removal for other baked tools like fileq.
            remove: (path) => rm(path, { recursive: true, force: true }),
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [...capabilities] }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => settings }),
        // Beside the workspace, one per root, so a count one test records is never another's.
        config: unstubbed<Services["config"]>("config", { extensionsDir: "", historyRoot: `${root}-history`, ...baked }),
        // Read on every listing: a role's kit skills are part of what the agent knows (the `role` origin). Empty
        // is the default most cases here want.
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [...roles] }),
    });

const settingsWith = (skills: readonly string[]): SandboxSettings => SandboxSettingsSchema.parse({ skills: [...skills] });

const writeSkill = async (dir: string, name: string, description: string, body = "Body."): Promise<void> => {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, SKILL_FILE), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
};

const rowFor = (rows: readonly SkillSummary[], id: string): SkillSummary => {
    const row = rows.find((entry) => entry.id === id);
    if (row === undefined) {
        throw new Error(`no row for "${id}" — got ${rows.map((entry) => entry.id).join(", ")}`);
    }
    return row;
};

const temp = (): string => mkdtempSync(join(tmpdir(), "inventory-"));
const STUDIO: Role = { id: "studio", label: "Studio", capabilities: [] };
const FIXED = { enabled: true, switchable: false, editable: false, removable: false } as const;

test("a baked tool lists whether or not it is switched on, an own skill by its loaded copy alone, each once", async () => {
    const root = temp();
    const services = stubServices(root, [], settingsWith(["lsp", "notes"]));
    const notes = { name: "notes", description: "Use it.", body: "Body." };
    await writeOwnSkill(services, notes);
    await reconcileBakedSkills(services, ["lsp"]);
    const off = await skillInventory(services);
    expect(rowFor(off, "lsp")).toMatchObject({ origin: "builtin", enabled: true, switchable: true, editable: false, removable: false });
    expect(rowFor(off, "fileq").enabled).toBe(false);
    // Named in the settings list yet off: that list has no say over an own skill.
    expect(rowFor(off, "notes").enabled).toBe(false);

    await switchOwnSkill(services, notes, true);
    const rows = await skillInventory(services);
    // Own skills sort first, and neither that copy nor the baked tool's lists a second time from the loaded folder.
    expect(rows[0]).toMatchObject({ id: "notes", origin: "own", enabled: true, switchable: true, editable: true, removable: true });
    expect(rows.filter((row) => row.name === "lsp" || row.name === "notes")).toHaveLength(2);
});

// A marketplace-hosted plugin's skills sit under its configured subdirectory; an extension's attribute to the name its
// manifest declares, not the capability entry id; a role's kit mounts only once its manifest exists.
test("a mounted plugin's, extension's and role's skills, and the image's own, are attributed to it and offer no control", async () => {
    const root = temp();
    const plugin: Capability = { id: "market", kind: "plugin", config: { url: "https://example.com/m.git", path: "plugins/beta" } };
    const entry: Capability = { id: "ext-1", kind: "extension", config: { url: "https://example.com/ext.git", ref: "a".repeat(40) } };
    const checkout = join(root, ".intentic", "local", "extensions", "ext-1");
    await writeSkill(join(root, ".intentic", "records", "plugins", "market", "plugins", "beta", "skills"), "beta", "Use for beta things.");
    await writeSkill(join(checkout, "plugin", "skills"), "notes", "Use when the user asks about their notes.");
    await writeFile(
        join(checkout, "intentic-extension.json"),
        JSON.stringify({ publisher: "acme", name: "knowledge", version: "1.0.0", icon: "sitemap", engines: { intentic: "^2.1.0" }, contributes: { agent: { path: "plugin" } } }),
    );
    const baked = { webqPluginDir: join(root, "webq-plugin") };
    await writeSkill(join(baked.webqPluginDir, "skills"), "webq", "Web pages as markdown.");
    const services = stubServices(root, [plugin, entry], settingsWith([]), [STUDIO], baked);
    await writeSkill(roleSkillsRoot(root, "studio"), "voice", "How we write.");
    expect((await skillInventory(services)).filter((row) => row.origin === "role")).toEqual([]);

    await writeRoleSkill(root, "studio", "Studio", { name: "voice", description: "How we write.", body: "Kit body." });
    expect((await skillInventory(services)).filter((row) => row.id.includes(":"))).toMatchObject([
        { id: "builtin:webq:webq", origin: "builtin", owner: "Web pages", ...FIXED },
        { id: "plugin:market:beta", name: "beta", origin: "plugin", owner: "market", ...FIXED },
        { id: "role:studio:voice", description: "How we write.", origin: "role", owner: "Studio", ...FIXED },
        { id: "extension:ext-1:notes", origin: "extension", owner: "knowledge", ...FIXED },
    ]);
});

// The fallbacks for a directory in the loaded folder nothing above claims. A shared skill is named for its kind, a site
// group's for the platform or the home host, `identities` for the roster; a daemon leftover is never the owner's
// removable drop.
test("whatever sits in the loaded folder is told apart: a connection's, a feature's, a retired one, and the owner's own drop", async () => {
    const root = temp();
    const loaded = join(root, ".agents", "skills");
    const capabilities: Capability[] = [
        { id: "github", kind: "cli", config: { provider: "github" } },
        { id: "office", kind: "vpn", config: { provider: "wireguard", config: "[Interface]", autoConnect: "off" } },
        { id: "main", kind: "identity", config: { email: "studio@gmail.com", openAccounts: "off" } },
        { id: "reddit-work", kind: "browser", config: { platform: "reddit" } },
        { id: "hunt", kind: "browser", config: { platform: "website", homeUrl: "https://www.producthunt.com/" } },
    ];
    for (const name of ["github", "vpn", "identities", "reddit", "producthunt-com", "approvals", "scratch", "constructor"]) {
        await writeSkill(loaded, name, `Use for ${name}.`);
    }
    await writeSkill(loaded, "drafts", "Create post drafts for owner approval by writing JSON files into .intentic/config/drafts/.");
    for (const [name, writer] of [["old-tool", "baked-tool"], ["gitlab", "cli"]] as const) {
        await mkdir(join(loaded, name), { recursive: true });
        await writeFile(join(loaded, name, SKILL_FILE), stampSkill(`---\nname: ${name}\ndescription: Use for ${name}.\n---\n\nBody.\n`, writer));
    }

    const rows = await skillInventory(stubServices(root, capabilities, settingsWith([])));
    const kept = { removable: false, editable: false, switchable: false };
    for (const [id, origin, owner] of [
        ["github", "capability", "github"],
        ["vpn", "capability", "office"],
        ["identities", "capability", "main"],
        ["reddit", "capability", "reddit-work"],
        ["producthunt-com", "capability", "hunt"],
        ["approvals", "builtin", "Approvals"],
        ["drafts", "builtin", RETIRED_OWNER],
        ["old-tool", "builtin", RETIRED_OWNER],
        // A cli skill whose capability entry is gone: the sandbox's, not a drop.
        ["gitlab", "builtin", SANDBOX_OWNER],
    ] as const) {
        expect(rowFor(rows, id)).toMatchObject({ origin, owner, ...kept });
    }
    for (const id of ["scratch", "constructor"]) {
        expect(rowFor(rows, id)).toMatchObject({ origin: "dropped", removable: true, editable: false, switchable: false });
        expect(rowFor(rows, id).owner).toBeUndefined();
    }
});

// Going without how to work a connection, or the sandbox itself, is work not done rather than done worse, so those are never tested.
test("a row says how the work that had it turned out, how its test stands, and whether it may be tested", async () => {
    const root = temp();
    const loaded = join(root, ".agents", "skills");
    for (const name of ["house-rules", "github", "approvals"]) {
        await writeSkill(loaded, name, `Use for ${name}.`);
    }
    const trial = { skill: "house-rules", since: "2026-12-30T00:00:00.000Z" };
    const services = stubServices(root, [{ id: "github", kind: "cli", config: { provider: "github" } }], SandboxSettingsSchema.parse({ skills: ["lsp"], skillTrials: [trial] }));
    for (const [id, held, result] of [["a", false, "right"], ["b", true, "corrected"]] as const) {
        await recordReach(`${root}-history`, id, trial, held);
        await recordSkillsHad(`${root}-history`, id, held ? [] : ["house-rules"]);
        await recordJudged(`${root}-history`, id, { at: 1, result, corrections: held ? 1 : 0, why: "" });
    }

    const rows = await skillInventory(services);
    expect(rowFor(rows, "house-rules")).toMatchObject({ testable: true, trial: { since: trial.since }, results: { own: { judged: 1, right: 1 }, all: { judged: 2, right: 1 } } });
    expect(rowFor(rows, "lsp").testable).toBe(true);
    expect(rowFor(rows, "lsp").trial).toBeUndefined();
    expect([rowFor(rows, "github").testable, rowFor(rows, "approvals").testable]).toEqual([false, false]);
});

// Every id `skillInventory` mints must read back the same skill; opening the wrong text is worse than failing to open.
test("every id the list mints reads back the right skill, and an id naming nothing reads as absent", async () => {
    const root = temp();
    const plugin: Capability = { id: "my-pack", kind: "plugin", config: { url: "https://example.com/pack.git" } };
    const baked = { webqPluginDir: join(root, "webq-plugin") };
    const services = stubServices(root, [plugin], SandboxSettingsSchema.parse({}), [STUDIO], baked);
    await writeOwnSkill(services, { name: "notes", description: "Use it.", body: "Stored body." });
    await writeSkill(join(root, ".intentic", "records", "plugins", "my-pack", "skills"), "review", "Use when reviewing.", "Plugin body.");
    await writeRoleSkill(root, "studio", "Studio", { name: "voice", description: "How we write.", body: "Kit body." });
    await writeSkill(join(baked.webqPluginDir, "skills"), "webq", "Web pages as markdown.", "Web body.");

    for (const row of await skillInventory(services)) {
        expect((await readSkill(services, row.id))?.name, `reading ${row.id}`).toBe(row.name);
    }
    for (const [id, text] of [
        // Both switched off; no loaded copy, so the text has to come from the store and the registry.
        ["notes", "Stored body."],
        ["lsp", "Rename a TypeScript"],
        ["plugin:my-pack:review", "Plugin body."],
        ["role:studio:voice", "Kit body."],
        ["builtin:webq:webq", "Web body."],
    ] as const) {
        expect((await readSkill(services, id))?.text).toContain(text);
    }
    for (const id of ["nope", "plugin:gone:review", "extension:gone:review"]) {
        expect(await readSkill(services, id)).toBeUndefined();
    }
});

// The one scan every skills folder goes through: the owner's store, a kit, a mounted plugin, the loaded folder.
describe("scanSkillFolders", () => {
    const readAny = (path: string): Promise<string | undefined> => readFile(path, "utf8").catch(() => undefined);

    it("reads each folder's skill in name order, named by the folder, and skips what is not a skill", async () => {
        const dir = join(mkdtempSync(join(tmpdir(), "scan-")), "skills");
        await writeSkill(dir, "beta", "Second.", "Beta body.");
        await writeSkill(dir, "alpha", "First.", "Alpha body.");
        await mkdir(join(dir, "gamma"), { recursive: true });
        await writeFile(join(dir, "gamma", SKILL_FILE), "---\nname: other\n---\nGamma body.\n");
        await mkdir(join(dir, "half-written"), { recursive: true });
        await writeFile(join(dir, "loose.md"), "Not a skill.");

        expect(await scanSkillFolders(dir, readAny)).toEqual([
            { name: "alpha", description: "First.", body: "Alpha body.\n" },
            { name: "beta", description: "Second.", body: "Beta body.\n" },
            { name: "gamma", description: "", body: "Gamma body.\n" },
        ]);
    });

    it("lists an absent folder as none, and one it cannot list as none unless told to throw", async () => {
        const root = mkdtempSync(join(tmpdir(), "scan-"));
        expect(await scanSkillFolders(join(root, "absent"), readAny)).toEqual([]);
        expect(await scanSkillFolders(join(root, "absent"), readAny, "throw")).toEqual([]);
        // A link to itself fails with ELOOP for any user, root included, which is no kind of absence.
        await symlink(join(root, "loop"), join(root, "loop"));
        expect(await scanSkillFolders(join(root, "loop"), readAny)).toEqual([]);
        await expect(scanSkillFolders(join(root, "loop"), readAny, "throw")).rejects.toMatchObject({ code: "ELOOP" });
    });
});

// The skill page opens a folder only where it is the copy the agent reads, and lists its files wherever there is one.
test("a skill's folder is offered where the agent reads it, and its other files listed wherever it has a folder", async () => {
    const root = temp();
    const baked = { webqPluginDir: join(root, "webq-plugin") };
    const services = stubServices(root, [], settingsWith(["lsp"]), [STUDIO], baked);
    const loaded = join(root, ".agents", "skills");
    await writeSkill(loaded, "unsloppify", "Use when tidying prose.");
    await mkdir(join(loaded, "unsloppify", "references"), { recursive: true });
    await mkdir(join(loaded, "unsloppify", "scripts"), { recursive: true });
    await writeFile(join(loaded, "unsloppify", "scripts", "scan.sh"), "#!/bin/sh\n");
    await writeFile(join(loaded, "unsloppify", "references", "patterns.md"), "# Patterns\n");
    await writeOwnSkill(services, { name: "notes", description: "Use it.", body: "Stored body." });
    await switchOwnSkill(services, { name: "notes", description: "Use it.", body: "Stored body." }, true);
    await writeFile(join(ownSkillDir(root, "notes"), "example.md"), "An example.\n");
    await reconcileBakedSkills(services, ["lsp"]);
    await writeRoleSkill(root, "studio", "Studio", { name: "voice", description: "How we write.", body: "Kit body." });
    await writeFile(join(roleSkillsRoot(root, "studio"), "voice", "tone.md"), "Warm.\n");
    await writeSkill(join(baked.webqPluginDir, "skills"), "webq", "Web pages as markdown.");
    await writeFile(join(baked.webqPluginDir, "skills", "webq", "checklist.md"), "- tests\n");

    const opened = async (id: string) => {
        const found = await readSkill(services, id);
        return { folder: found?.folder, files: await skillFolderFiles(found?.dir) };
    };
    expect(await opened("unsloppify")).toEqual({ folder: ".agents/skills/unsloppify", files: ["references/patterns.md", "scripts/scan.sh"] });
    expect(await opened("role:studio:voice")).toEqual({ folder: relative(root, join(roleSkillsRoot(root, "studio"), "voice")), files: ["tone.md"] });
    // The owner's own is written through the routes, so its loaded folder is not offered; what sits beside it in the
    // store still lists.
    expect(await opened("notes")).toEqual({ folder: undefined, files: ["example.md"] });
    // Outside the workspace: listed, not opened.
    expect(await opened("builtin:webq:webq")).toEqual({ folder: undefined, files: ["checklist.md"] });
    // A baked tool is a string in the registry, even switched on with a copy on disk.
    expect(await opened("lsp")).toEqual({ folder: undefined, files: [] });
});

test("a skill folder lists at most fifty other files", async () => {
    const root = temp();
    const dir = join(root, "big");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, SKILL_FILE), "---\nname: big\n---\n");
    await Promise.all(Array.from({ length: 60 }, (_, index) => writeFile(join(dir, `f${String(index).padStart(2, "0")}.md`), "")));
    const files = await skillFolderFiles(dir);
    expect(files).toHaveLength(50);
    expect(files[0]).toBe("f00.md");
    expect(files).not.toContain(SKILL_FILE);
});

// The count rides the turn's own frames to its settle; a turn is one use however often it loads the skill.
test("a turn that loads a skill counts once on its row, by a skill call or by reading its SKILL.md", async () => {
    const root = temp();
    const baked = { webqPluginDir: join(root, "webq-plugin") };
    const services = stubServices(root, [], settingsWith([]), [], baked);
    await writeSkill(join(root, ".agents", "skills"), "ux-redesign", "Use when redesigning a screen.");
    await writeSkill(join(root, ".agents", "skills"), "unsloppify", "Use when tidying prose.");
    await writeSkill(join(baked.webqPluginDir, "skills"), "webq", "Web pages as markdown.");
    const untouched = await skillInventory(services);
    expect(rowFor(untouched, "ux-redesign").uses).toEqual({ week: 0 });

    const settle = async (events: Parameters<ReturnType<typeof createTurnFrames>["note"]>[0][], at: number): Promise<void> => {
        const frames = createTurnFrames(root, undefined);
        for (const event of events) {
            frames.note(event);
        }
        await recordSkillUses(`${root}-history`, frames.skills.reading(), at);
    };
    const at = Date.now();
    await settle(
        [
            { kind: "tool_call", id: "s1", name: "Skill", category: "other", status: "in_progress", input: JSON.stringify({ skill: "ux-redesign" }) },
            { kind: "tool_call", id: "s2", name: "Skill", category: "other", status: "in_progress", input: JSON.stringify({ skill: "ux-redesign" }) },
            { kind: "tool_call", id: "s3", name: "Skill", category: "other", status: "in_progress", input: JSON.stringify({ skill: "webq:webq" }) },
        ],
        at - 60_000,
    );
    await settle(
        [
            { kind: "tool_call", id: "r1", name: "Read", category: "read", status: "in_progress", target: join(root, ".agents/skills/ux-redesign/SKILL.md") },
            { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "sed -n 1,80p .agents/skills/unsloppify/SKILL.md" },
            // Writing the file is not loading it.
            { kind: "tool_call", id: "e1", name: "Edit", category: "edit", status: "in_progress", target: ".agents/skills/webq/SKILL.md" },
        ],
        at,
    );

    const rows = await skillInventory(services);
    expect(rowFor(rows, "ux-redesign").uses).toEqual({ week: 2, last: new Date(at).toISOString() });
    expect(rowFor(rows, "unsloppify").uses).toEqual({ week: 1, last: new Date(at).toISOString() });
    // A plugin's skill is called `<plugin>:<name>` and listed by its name.
    expect(rowFor(rows, "builtin:webq:webq").uses).toEqual({ week: 1, last: new Date(at - 60_000).toISOString() });
    expect(rowFor(rows, "lsp").uses).toEqual({ week: 0 });
});
