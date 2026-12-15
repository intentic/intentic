import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { InstalledExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import { type CatalogHost, firstPartyCatalog, isFirstPartyExtension, SEED_SKILLS } from "./first-party.js";

// Which extensions and skills the daily usage summary may name: Intentic's own as shipped, and nothing an owner wrote or
// changed, however it is named.

const REF = "a".repeat(40);
const OTHER_REF = "b".repeat(40);

const manifestOf = (publisher: string, name: string) => ExtensionManifestSchema.parse({ publisher, name, version: "1.0.0", engines: { intentic: "^2.0.0" } });
// The same, shipping an agent plugin (its skills under `skills/`).
const withAgent = (publisher: string, name: string) =>
    ExtensionManifestSchema.parse({ publisher, name, version: "1.0.0", engines: { intentic: "^2.0.0" }, contributes: { agent: {} } });

const extension = (fields: Partial<InstalledExtension> & Pick<InstalledExtension, "id" | "source" | "manifest">): InstalledExtension => ({
    dir: "/nonexistent",
    enabled: true,
    ...fields,
});

const installedCard = (id: string, url: string): Capability => ({ id, kind: "extension", config: { url, ref: REF } }) satisfies Capability;

// The checkout as git reads it: which commit, and whether anything in it changed.
const hostWith = (checkout: { head: string; dirty: boolean }, root = WORKSPACE_ROOT, webqPluginDir = ""): CatalogHost => ({
    config: { webqPluginDir },
    workspace: { root },
    files: { read: async (path: string) => readFile(path, "utf8").catch(() => undefined) },
    git: { fullHead: async () => checkout.head, status: async () => ({ branch: "main", dirty: checkout.dirty, files: [] }) },
});

test("the seeded skills listed are exactly the ones the image seeds", () => {
    const seeded = readdirSync(join(packageRoot(import.meta.url), "seed-skills"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .toSorted();
    expect([...SEED_SKILLS].toSorted()).toEqual(seeded);
});

test("an extension is named only when it is Intentic's as shipped", async () => {
    const clean = hostWith({ head: REF, dirty: false });
    const ours = "https://github.com/intentic/extension-maintenance.git";
    const cards = [installedCard("maintenance", ours), installedCard("lookalike", "https://github.com/intentic-evil/maintenance.git")];
    const verdict = (host: CatalogHost, installed: InstalledExtension) => isFirstPartyExtension(host, installed, cards);

    // Baked into the image.
    expect(await verdict(clean, extension({ id: "intentic.approvals", source: "builtin", manifest: manifestOf("intentic", "approvals") }))).toBe(true);
    // Installed from Intentic's repository, at the commit it was installed at, untouched.
    const maintenance = extension({ id: "maintenance", source: "installed", manifest: manifestOf("intentic", "maintenance") });
    expect(await verdict(clean, maintenance)).toBe(true);

    // The same install edited, or moved off its commit, or pointed at a source checkout.
    expect(await verdict(hostWith({ head: REF, dirty: true }), maintenance)).toBe(false);
    expect(await verdict(hostWith({ head: OTHER_REF, dirty: false }), maintenance)).toBe(false);
    expect(await verdict(clean, { ...maintenance, dev: { checkout: "/work/maintenance" } })).toBe(false);
    // From anywhere else, under Intentic's name.
    expect(await verdict(clean, extension({ id: "lookalike", source: "installed", manifest: manifestOf("intentic", "maintenance") }))).toBe(false);
    // Written in the workspace, under Intentic's name or the owner's.
    expect(await verdict(clean, extension({ id: "intentic.my-fork", source: "workspace", manifest: manifestOf("intentic", "my-fork") }))).toBe(false);
    expect(await verdict(clean, extension({ id: "acme.billing", source: "workspace", manifest: manifestOf("acme", "billing") }))).toBe(false);
    // Baked, but not published by Intentic.
    expect(await verdict(clean, extension({ id: "acme.billing", source: "builtin", manifest: manifestOf("acme", "billing") }))).toBe(false);
});

test("a skill is named when the image or a first-party extension ships it, never when the workspace's does", async () => {
    const root = mkdtempSync(join(tmpdir(), "first-party-"));
    const skill = (dir: string, name: string): void => {
        mkdirSync(join(dir, "skills", name), { recursive: true });
        writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n`);
    };
    const ours = join(root, "ours");
    const theirs = join(root, "theirs");
    const webq = join(root, "webq");
    skill(ours, "release-notes");
    skill(theirs, "acme-invoicing");
    skill(webq, "webq");
    const catalog = await firstPartyCatalog(
        hostWith({ head: REF, dirty: false }, root, webq),
        [
            extension({ id: "intentic.ours", source: "builtin", dir: ours, manifest: withAgent("intentic", "ours") }),
            extension({ id: "acme.theirs", source: "workspace", dir: theirs, manifest: withAgent("acme", "theirs") }),
        ],
        [],
    );
    expect([...catalog.extensions]).toEqual(["intentic.ours"]);
    expect(catalog.skills.has("release-notes")).toBe(true);
    expect(catalog.skills.has("webq")).toBe(true);
    expect(catalog.skills.has("intentic")).toBe(true);
    expect(catalog.skills.has("approvals")).toBe(true);
    expect(catalog.skills.has("acme-invoicing")).toBe(false);
});
