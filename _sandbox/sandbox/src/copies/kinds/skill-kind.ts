import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { loadedOrigin } from "../../settings/skill-inventory.js";
import { isBakedSkill, listOwnSkills, ownSkillDir, ownSkillOn, readOwnSkill, switchOwnSkill } from "../../settings/skills.js";
import { scanSkillFolders } from "../../skill-file.js";
import { loadedSkillDir, loadedSkillFile, loadedSkillsRoot, removeLoadedSkill, writeLoadedSkill } from "../../store/loaded-skills.js";
import type { CopyKind, CopyListing, ListedItem, Placing } from "../kind.js";
import { exists, type FolderReading, LISTED_AT_ONCE, putFolder, putFolderBack, readFolder } from "./folders.js";
import { type KeptDeps, keptAs } from "./kept.js";

// SKILLS A PERSON WROTE OR DROPPED IN, each its whole folder. Left out: the built-in tools, whose switches are a setting; a
// skill a connection, an extension or a plugin brings, which comes with it; a role's own, which go with the role; a link to
// a folder elsewhere, which comes with the repository it is in; how often each was used.

export type SkillKindDeps = KeptDeps & Pick<Services, "workspace" | "files" | "capabilities">;

// `own`: written on the Skills page, kept in the sandbox's settings and switched on or off. `loose`: a folder somebody put
// beside the ones agents read.
const StoreSchema = z.enum(["own", "loose"]);
type Store = z.infer<typeof StoreSchema>;

const DocumentSchema = z.object({ store: StoreSchema, on: z.boolean() });
const BeforeSchema = z.object({ own: z.boolean(), loaded: z.boolean() });

interface Found {
    readonly name: string;
    readonly description: string;
    readonly store: Store;
    readonly on: boolean;
    readonly dir: string;
}

const nameOf = (id: string): string =>
    z
        .string()
        .regex(/^[A-Za-z0-9][\w.-]*$/)
        .parse(id.slice("skill:".length));

export const skillKind = (deps: SkillKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    const { root } = deps.workspace;
    const isFolder = async (dir: string): Promise<boolean> => (await lstat(dir).catch(undefinedIfMissing))?.isDirectory() === true;

    const found = async (): Promise<Found[]> => {
        const [own, loaded, capabilities] = await Promise.all([
            listOwnSkills(deps),
            scanSkillFolders(loadedSkillsRoot(root), async (path) => await deps.files.read(path)),
            deps.capabilities.list(),
        ]);
        const written = own.map(async ({ name, description }): Promise<Found> => ({
            name,
            description,
            store: "own",
            on: await ownSkillOn(deps, name),
            dir: ownSkillDir(root, name),
        }));
        const taken = new Set(own.map((skill) => skill.name));
        const loose = loaded.map(async ({ name, description }): Promise<Found | undefined> => {
            const dir = loadedSkillDir(root, name);
            const theirs =
                !taken.has(name) &&
                !isBakedSkill(name) &&
                loadedOrigin(name, await deps.files.read(loadedSkillFile(root, name)), capabilities).origin === "dropped";
            return theirs && (await isFolder(dir)) ? { name, description, store: "loose", on: true, dir } : undefined;
        });
        return (await Promise.all([...written, ...loose])).filter((skill) => skill !== undefined);
    };

    const itemOf = ({ name, description, store, on }: Found, folder: FolderReading | undefined, { fingerprint }: CopyListing): ListedItem => ({
        id: `skill:${name}`,
        label: name,
        ...opt(
            "detail",
            [on ? undefined : "Switched off", description || undefined]
                .filter((part) => part !== undefined)
                .join(" · ")
                .slice(0, 300) || undefined,
        ),
        credentials: false,
        ...opt("bytes", folder?.bytes),
        ...opt("changedAt", folder?.changedAt),
        ...opt("fingerprint", folder?.digest === undefined ? undefined : fingerprint(store, String(on), folder.digest)),
    });

    const findOne = async (id: string): Promise<Found> => {
        const skill = (await found()).find((entry) => entry.name === nameOf(id));
        if (skill === undefined) {
            throw new Error("This skill is no longer there.");
        }
        return skill;
    };

    // A name the sandbox writes itself would be written over again by whatever owns it.
    const refuseTaken = async (name: string): Promise<void> => {
        if (isBakedSkill(name)) {
            throw new Error("A built-in tool here has this name. Rename the skill, then copy it again.");
        }
        const [text, capabilities, own] = await Promise.all([
            deps.files.read(loadedSkillFile(root, name)),
            deps.capabilities.list(),
            readOwnSkill(deps, name),
        ]);
        if (own === undefined && text !== undefined && loadedOrigin(name, text, capabilities).origin !== "dropped") {
            throw new Error("A connection here teaches agents under this name. Rename the skill, then copy it again.");
        }
    };

    const asides = async ({ keep }: Pick<Placing, "keep">): Promise<{ own: string; loaded: string }> => {
        const folder = await keep("workspace");
        return { own: join(folder, "own"), loaded: join(folder, "loaded") };
    };

    // What agents read follows the folder now in place: rewritten as it stands, so its links and git excludes follow too.
    const bringInStep = async (name: string, store: Store | undefined, on: boolean): Promise<void> => {
        const own = store === "own" ? await readOwnSkill(deps, name) : undefined;
        if (own !== undefined) {
            await switchOwnSkill(deps, own, on);
            return;
        }
        const text = await readFile(loadedSkillFile(root, name), "utf8").catch(undefinedIfMissing);
        await (text === undefined ? removeLoadedSkill(deps.files, root, name) : writeLoadedSkill(deps.files, root, name, text, "owner"));
    };

    const UndoSchema = z.object({ kept: z.string(), own: z.string(), loaded: z.string() });

    return {
        kind: "skill",
        list: async (listing) =>
            await Promise.all((await found()).map(async (skill) => itemOf(skill, await readFolder(skill.dir, { limit: LISTED_AT_ONCE }), listing))),
        measure: async (id, listing) => {
            const skill = await findOne(id);
            const { bytes, changedAt, fingerprint } = itemOf(skill, await readFolder(skill.dir), listing);
            return { ...opt("bytes", bytes), ...opt("changedAt", changedAt), ...opt("fingerprint", fingerprint) };
        },
        pack: async (id) => {
            const { store, on, dir } = await findOne(id);
            return { document: { store, on }, trees: [{ name: "skill", from: dir, onto: "workspace" }] };
        },
        place: async (placing) => {
            const name = nameOf(placing.id);
            const { store, on } = DocumentSchema.parse(placing.document);
            const [own, loaded] = [ownSkillDir(root, name), loadedSkillDir(root, name)];
            const { was, undo } = await kept.before(placing, async () => {
                await refuseTaken(name);
                return { own: await exists(own), loaded: await exists(loaded) };
            });
            const aside = await asides(placing);
            const staged = placing.tree("skill");
            await putFolder({ staged: store === "own" ? staged : undefined, to: own, aside: aside.own, had: was.own });
            await putFolder({ staged: store === "loose" ? staged : undefined, to: loaded, aside: aside.loaded, had: was.loaded });
            await bringInStep(name, store, on);
            return { undo: { ...undo, ...aside } };
        },
        undo: async (id, undo) => {
            const name = nameOf(id);
            const aside = UndoSchema.parse(undo);
            const was = await kept.open(id, undo);
            await putFolderBack({ to: ownSkillDir(root, name), aside: aside.own, had: was.own });
            await putFolderBack({ to: loadedSkillDir(root, name), aside: aside.loaded, had: was.loaded });
            // Its loaded copy came back with the folder: only the links are brought in step.
            await bringInStep(name, undefined, was.loaded);
        },
    };
};
