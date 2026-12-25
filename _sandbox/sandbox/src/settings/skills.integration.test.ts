import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { stampSkill } from "../store/loaded-skills.js";
import { LSP_SKILL, reconcileBakedSkills, switchOwnSkill, writeOwnSkill } from "./skills.js";

// Minimal services stub with real on-disk IO, so assertions match what the agent's loader would actually find.
const stubServices = (root: string): Services =>
    unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", {
            read: (path) => readFile(path, "utf8").catch(() => undefined),
            write: async (path, content) => {
                await mkdir(dirname(path), { recursive: true });
                await writeFile(path, content);
            },
            remove: (path) => rm(path, { recursive: true, force: true }),
        }),
    });

const loadedPath = (root: string, name: string): string => join(root, ".agents", "skills", name, "SKILL.md");

test("reconcile writes a baked tool when named and removes it when absent from the list", async () => {
    const root = mkdtempSync(join(tmpdir(), "skills-"));
    const services = stubServices(root);
    const skillPath = join(root, ".agents", "skills", "lsp", "SKILL.md");

    // A name with no registry entry is ignored.
    await reconcileBakedSkills(services, ["lsp", "does-not-exist"]);
    await expect(stat(loadedPath(root, "does-not-exist"))).rejects.toThrow();
    // Stamped as the baked-tool writer's, so a release that drops the tool can retire it (settings/skill-retirement.ts).
    expect(await readFile(skillPath, "utf8")).toBe(stampSkill(LSP_SKILL, "baked-tool"));

    await reconcileBakedSkills(services, []);
    await expect(stat(skillPath)).rejects.toThrow();
});

// The settings list names baked tools only: whatever it says, a reconcile neither creates, deletes nor rewrites an
// own skill. The loaded copy is the owner's file too, agent edits included.
test("a reconcile of the baked tools never touches an own skill, on or off", async () => {
    const root = mkdtempSync(join(tmpdir(), "skills-"));
    const services = stubServices(root);
    const notes = { name: "notes", description: "Use it.", body: "Body." };
    await writeOwnSkill(services, notes);
    await switchOwnSkill(services, notes, true);
    await writeOwnSkill(services, { name: "paused", description: "Later.", body: "Body." });
    await writeFile(loadedPath(root, "notes"), "---\nname: notes\ndescription: Edited in place.\n---\n\nBody two.\n");

    await reconcileBakedSkills(services, []);
    await reconcileBakedSkills(services, ["lsp", "notes", "paused"]);
    expect(await readFile(loadedPath(root, "notes"), "utf8")).toContain("Body two.");
    await expect(stat(loadedPath(root, "paused"))).rejects.toThrow();
});
