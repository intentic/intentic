import { join } from "node:path";
import { FirstPartyExtensionIdSchema } from "@intentic/api-contract/ingress";
import { extensionIdOf } from "@intentic/extension-manifest";
import { isInternalSource } from "@intentic/registry";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { InstalledExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import { extensionDir } from "../capabilities/extension-dirs.js";
import type { Services } from "../composition.js";
import { featureSkillNames } from "../settings/skill-inventory.js";
import { bakedSkillNames } from "../settings/skills.js";
import { scanSkillFolders } from "../skill-file.js";

/* WHAT THE DAILY USAGE SUMMARY MAY NAME (usage-summary.ts). An extension or a skill is named only when Intentic itself
   named it and nobody here could have: anything else is counted, never named.

   An extension is first-party when its id is `intentic.<name>` and its code is Intentic's as shipped: baked into the
   image, or installed from one of Intentic's own repositories (`github.com/intentic/<repo>`, the registry's own test of
   an internal source) and still exactly the commit it was installed at, with no source checkout pointed at it. A
   checkout someone edited could declare any route, or ship any skill, under that id, so it counts as anyone else's
   extension until it is put back.

   A skill is first-party when the image ships it (the seeded skills, the baked tools, the skills core features write,
   the image's own plugins) or a first-party extension does. Skill uses are kept by name alone (skill-uses.ts), so a
   workspace skill that took one of these names is counted under it: the name is still Intentic's. */

// The product's own skills the image seeds into ~/.claude/skills (Dockerfile, `seed-skills`), listed here rather than
// read off that folder, which also holds a link to every workspace skill. first-party.test.ts holds it to the folder.
export const SEED_SKILLS: readonly string[] = ["capabilities", "contacts", "environment", "fleet", "intentic", "panels", "wallet"];

// What the catalog reads of the daemon: the image's plugin dir, the workspace, files, and git on an install's checkout.
export interface CatalogHost {
    readonly config: Pick<Services["config"], "webqPluginDir">;
    readonly workspace: Pick<Services["workspace"], "root">;
    readonly files: Pick<Services["files"], "read">;
    readonly git: Pick<Services["git"], "fullHead" | "status">;
}

export interface FirstParty {
    // First-party extensions, by identity (publisher.name), the key their counts are kept under.
    readonly extensions: ReadonlySet<string>;
    readonly skills: ReadonlySet<string>;
}

// Whether an installed extension's checkout is exactly the commit it was installed at, with nothing changed in it.
const untouched = async (host: CatalogHost, extension: InstalledExtension, capabilities: readonly Capability[]): Promise<boolean> => {
    const capability = capabilities.find((entry) => entry.kind === "extension" && entry.id === extension.id);
    if (capability?.kind !== "extension" || !isInternalSource(capability.config.url) || extension.dev !== undefined) {
        return false;
    }
    const checkout = extensionDir(host.workspace.root, capability.id);
    try {
        const [head, status] = await Promise.all([host.git.fullHead(checkout), host.git.status(checkout)]);
        return head === capability.config.ref && !status.dirty;
    } catch {
        // allow(silent-catch): a checkout git cannot read is not one this can vouch for, which is all the answer needs.
        return false;
    }
};

/** Whether the summary may name this extension. */
export const isFirstPartyExtension = async (host: CatalogHost, extension: InstalledExtension, capabilities: readonly Capability[]): Promise<boolean> => {
    if (extension.manifest.publisher !== "intentic" || !FirstPartyExtensionIdSchema.safeParse(extensionIdOf(extension.manifest)).success) {
        return false;
    }
    if (extension.source === "builtin") {
        return true;
    }
    return extension.source === "installed" && (await untouched(host, extension, capabilities));
};

// The skill folders an extension's agent plugin ships (its manifest's `contributes.agent`), as the loader mounts them.
const extensionSkills = async (host: CatalogHost, extension: InstalledExtension): Promise<string[]> => {
    const agent = extension.manifest.contributes?.agent;
    if (agent === undefined) {
        return [];
    }
    const pluginDir = agent.path === undefined ? extension.dir : join(extension.dir, agent.path);
    return (await scanSkillFolders(join(pluginDir, "skills"), (path) => host.files.read(path))).map((skill) => skill.name);
};

/** The extensions and skills the summary may name, from what is installed now. */
export const firstPartyCatalog = async (host: CatalogHost, extensions: readonly InstalledExtension[], capabilities: readonly Capability[]): Promise<FirstParty> => {
    const firstParty: InstalledExtension[] = [];
    for (const extension of extensions) {
        if (await isFirstPartyExtension(host, extension, capabilities)) {
            firstParty.push(extension);
        }
    }
    const shipped = [
        ...SEED_SKILLS,
        ...bakedSkillNames(),
        ...featureSkillNames(),
        ...(host.config.webqPluginDir === "" ? [] : (await scanSkillFolders(join(host.config.webqPluginDir, "skills"), (path) => host.files.read(path))).map((skill) => skill.name)),
    ];
    const fromExtensions = (await Promise.all(firstParty.map((extension) => extensionSkills(host, extension)))).flat();
    return { extensions: new Set(firstParty.map((extension) => extensionIdOf(extension.manifest))), skills: new Set([...shipped, ...fromExtensions]) };
};
