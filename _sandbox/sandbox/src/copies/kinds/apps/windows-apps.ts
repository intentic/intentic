import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import type { AppStateRootSpec } from "../../../app-state/app-state-roots.js";
import { skippedAnywhere } from "../../../app-state/state-leavings.js";
import { steadyCopy } from "../../../app-state/steady-copy.js";
import { opt } from "../../../opt.js";
import type { ListedItem, PackedTree, Placed } from "../../kind.js";
import { exists, putFolder, putFolderBack } from "../folders.js";
import type { Kept } from "../kept.js";
import type { AppFamily } from "./family.js";
import { refuseUnasked } from "./parts.js";
import { inUse, leftBehind, measured } from "./travelling.js";

/* THE WINDOWS PROGRAMS OF THE WINDOWS APPS EXTENSION, each in a Wine folder of its own under the workspace's machine-local
 * state (`prefixes/<name>`, its launcher entries under `share/`). Program, settings and sign-ins are one tree there, so it
 * goes whole and only with its sign-ins. Wine keeps what a program encrypts (DPAPI) with a key made of the user's name,
 * which is the same in every sandbox. The program runs once the extension and its image layer are here too. */

const PREFIX_ID = "app:windows/";
const SOURCE = "intentic.windows-apps";
// As the extension names them (its apps-map.ts).
const PREFIX_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export interface WindowsAppsDeps {
    readonly workspaceRoot: string;
    // Whether the extension is here and Wine is in the image, which opening one takes.
    readonly runs: () => Promise<boolean>;
    readonly iconUrl: (path: string) => Promise<string | null>;
    readonly kept: Kept<WindowsBefore>;
}

const EntrySchema = z.object({ id: z.string(), name: z.string(), kind: z.string().optional(), icon: z.string().optional() });
const PrefixSchema = z.object({ name: z.string(), created: z.string().optional(), entries: z.array(EntrySchema).default([]) });

const MENU_FILE = z.string().regex(/^winapp-[a-z0-9._-]{1,120}\.(?:desktop|png)$/u);
const MenuSchema = z.array(z.object({ file: MENU_FILE, text: z.string().max(20_000) })).max(200);
const DocumentSchema = z.object({
    windows: z.literal(1),
    name: z.string().regex(PREFIX_NAME),
    label: z.string().min(1).max(200),
    // Its launcher entries, and its icons as they lie under `share/icons/hicolor`.
    entries: MenuSchema,
    icons: z.array(z.object({ size: z.string().regex(/^\d{1,4}x\d{1,4}$/u), file: MENU_FILE })).max(200),
});

export const WindowsBeforeSchema = z.object({ had: z.boolean(), entries: MenuSchema });
export type WindowsBefore = z.infer<typeof WindowsBeforeSchema>;

const WINE_MARK: AppMark = { color: "#0078D4" };

// The extension's own Steam, with the Windows games it installed. No prefix has a name with a colon.
const STEAM = {
    id: `${PREFIX_ID}steam:client`,
    label: "Steam",
    detail: "With its Windows games",
    mark: { color: "#171A21", slug: "steam" },
    credentials: true,
    recommended: false,
    blocked: "Steam signs in one computer at a time and downloads its games again. Install it here from Apps, then sign in.",
} satisfies ListedItem;

// What a running program and Wine itself write while the folder is copied: the registry, and the users' settings.
const LIVE = ["drive_c/users", "system.reg", "user.reg", "userdef.reg"] as const;
// In a user's folder: scratch, and the programs that install themselves there, which are read where they are.
const isScratch = (parts: readonly string[]): boolean =>
    parts[0] === "drive_c" && parts[1] === "users" && (parts.at(-1) === "Temp" || parts.at(-1) === "INetCache");
const isLocal = (parts: readonly string[]): boolean =>
    parts[0] === "drive_c" && parts[1] === "users" && parts[3] === "AppData" && parts[4] === "Local";

// Whether a file of the launcher's is this program's, as the extension tells: `foo` and `foo.bar` are two programs.
const isMenuOf = (name: string, file: string): boolean =>
    file.startsWith(`winapp-${name}.`) && /^[a-z0-9-]+\.(?:desktop|png)$/u.test(file.slice(`winapp-${name}.`.length));

const staysBehind = (path: string, isDirectory: boolean): boolean => {
    const parts = path.split("/");
    return leftBehind("wine", path, isDirectory) || skippedAnywhere(parts.at(-1) ?? "", isDirectory) || (isDirectory && isScratch(parts));
};

export const windowsApps = (deps: WindowsAppsDeps): AppFamily => {
    const root = join(deps.workspaceRoot, ".intentic/local/windows-apps");
    const prefixes = join(root, "prefixes");
    const applications = join(root, "share/applications");
    const icons = join(root, "share/icons/hicolor");

    const nameOf = (id: string): string => {
        const name = id.slice(PREFIX_ID.length);
        if (!PREFIX_NAME.test(name)) {
            throw new Error("There is no such Windows program.");
        }
        return name;
    };

    const rootOf = (name: string): AppStateRootSpec => ({ id: "wine", path: join(prefixes, name), about: name, skip: staysBehind });

    const readPrefix = async (name: string): Promise<z.infer<typeof PrefixSchema> | undefined> => {
        const text = await readFile(join(prefixes, name, "winapp.json"), "utf8").catch(undefinedIfMissing);
        return text === undefined ? undefined : parseJsonWith(text, PrefixSchema);
    };

    const filesOf = async (name: string, dir: string): Promise<readonly string[]> =>
        ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((file) => isMenuOf(name, file));
    const entriesOf = async (name: string): Promise<z.infer<typeof MenuSchema>> =>
        await Promise.all(
            (await filesOf(name, applications)).map(async (file) => ({ file, text: await readFile(join(applications, file), "utf8") })),
        );
    const iconsOf = async (name: string): Promise<{ readonly size: string; readonly file: string }[]> => {
        const sizes = (await readdir(icons).catch(undefinedIfMissing)) ?? [];
        return (
            await Promise.all(sizes.map(async (size) => (await filesOf(name, join(icons, size, "apps"))).map((file) => ({ size, file }))))
        ).flat();
    };

    // The launcher's entries of a program, made these and no others.
    const writeEntries = async (name: string, entries: z.infer<typeof MenuSchema>): Promise<void> => {
        await mkdir(applications, { recursive: true });
        for (const file of await filesOf(name, applications)) {
            await rm(join(applications, file), { force: true });
        }
        for (const { file, text } of entries.filter((entry) => isMenuOf(name, entry.file))) {
            await writeFile(join(applications, file), text);
        }
    };

    const listed = async (name: string, runs: boolean): Promise<ListedItem | undefined> => {
        const prefix = await readPrefix(name);
        if (prefix === undefined) {
            return undefined;
        }
        const main = prefix.entries.find(({ kind }) => kind === "start") ?? prefix.entries[0];
        const image = main?.icon === undefined ? null : await deps.iconUrl(main.icon);
        return {
            id: `${PREFIX_ID}${name}`,
            label: main?.name ?? name,
            detail: "Windows program",
            mark: { ...WINE_MARK, ...opt("image", image ?? undefined) },
            credentials: true,
            ...(runs ? {} : { recommended: false }),
        };
    };

    // The moving part of a program that runs, held still in a copy beside the rest; Wine's own folder is far too large for that.
    const packTrees = async (name: string, scratch: string, signal: AbortSignal): Promise<readonly PackedTree[]> => {
        const from = join(prefixes, name);
        const whole: PackedTree = { name: "prefix", from, onto: "workspace", skip: staysBehind };
        if (!(await inUse([from]))) {
            return [whole];
        }
        const live = (path: string): boolean => LIVE.some((part) => path === part || path.startsWith(`${part}/`)) && !isLocal(path.split("/"));
        const above = (path: string): boolean => LIVE.some((part) => part.startsWith(`${path}/`));
        const still = join(scratch, "still");
        await mkdir(still, { recursive: true });
        await steadyCopy(
            { ...rootOf(name), skip: (path, isDirectory) => (!live(path) && !(isDirectory && above(path))) || staysBehind(path, isDirectory) },
            still,
            signal,
        );
        const isUsers = (path: string): boolean => /^drive_c\/users(?:\/[^/]+(?:\/AppData)?)?$/u.test(path);
        return [
            // Its folders down to `AppData/Local` stay in the index: that is where the programs in it land.
            { ...whole, skip: (path, isDirectory) => staysBehind(path, isDirectory) || (live(path) && !(isDirectory && isUsers(path))) },
            { name: "still", from: still, onto: "workspace" },
        ];
    };

    // Lays what was held still over the rest, where both were staged. Run again after a crash, what is left of it is laid.
    const joined = async (staged: string | undefined, still: string | undefined): Promise<void> => {
        if (staged === undefined || still === undefined) {
            return;
        }
        const lay = async (from: string, to: string): Promise<void> => {
            for (const entry of await readdir(from, { withFileTypes: true })) {
                const [source, target] = [join(from, entry.name), join(to, entry.name)];
                if (entry.isDirectory() && (await exists(target))) {
                    await lay(source, target);
                } else {
                    await rm(target, { recursive: true, force: true });
                    await rename(source, target);
                }
            }
        };
        await lay(still, staged);
    };

    const refuseOpen = async (name: string, label: string): Promise<void> => {
        if (await inUse([join(prefixes, name)])) {
            throw new Error(`${label} is open here. Close it, then copy it again.`);
        }
    };

    return {
        owns: (id) => id.startsWith(PREFIX_ID),
        list: async ({ fingerprint }) => {
            const names = ((await readdir(prefixes).catch(undefinedIfMissing)) ?? []).filter((name) => PREFIX_NAME.test(name));
            const runs = names.length > 0 && (await deps.runs());
            const programs = (await Promise.all(names.map(async (name) => await listed(name, runs)))).filter((item) => item !== undefined);
            return (await exists(join(root, "steam"))) ? [...programs, { ...STEAM, fingerprint: fingerprint(STEAM.id) }] : programs;
        },
        measure: async (id, { fingerprint }) => await measured([rootOf(nameOf(id))], fingerprint, id),
        pack: async (id, { credentials, scratch, signal }) => {
            const name = nameOf(id);
            const prefix = await readPrefix(name);
            if (prefix === undefined) {
                throw new Error("This program is no longer installed there.");
            }
            if (!credentials) {
                throw new Error("A Windows program and its sign-ins are one folder, so it goes only when sign-ins may.");
            }
            const pictures = await iconsOf(name);
            const from = join(scratch, "icons");
            await mkdir(from, { recursive: true });
            for (const { size, file } of pictures) {
                await copyFile(join(icons, size, "apps", file), join(from, `${size}.${file}`));
            }
            const document = {
                windows: 1,
                name,
                label: (await listed(name, true))?.label ?? name,
                entries: await entriesOf(name),
                icons: pictures,
            } satisfies z.infer<typeof DocumentSchema>;
            return { document, trees: [...(await packTrees(name, scratch, signal)), { name: "icons", from, onto: "workspace" }] };
        },
        place: async (placing): Promise<Placed> => {
            const document = DocumentSchema.parse(placing.document);
            const { label } = document;
            const name = nameOf(placing.id);
            const to = join(prefixes, name);
            const { was, undo } = await deps.kept.before(placing, async () => ({ had: await exists(to), entries: await entriesOf(name) }));
            refuseUnasked(label, was.had, placing.replaces);
            await refuseOpen(name, label);
            placing.say({ detail: `Putting ${label} in place` });
            const staged = placing.tree("prefix");
            await joined(staged, placing.tree("still"));
            await putFolder({ staged, to, aside: join(await placing.keep("workspace"), "prefix"), had: was.had });
            if (!(await exists(join(to, "winapp.json")))) {
                throw new Error(`${label} did not arrive whole. Copy it again.`);
            }
            await writeEntries(name, document.entries);
            const pictures = placing.tree("icons");
            for (const { size, file } of pictures === undefined ? [] : document.icons.filter((icon) => isMenuOf(name, icon.file))) {
                await mkdir(join(icons, size, "apps"), { recursive: true });
                // moved nothing: a run after a crash finds them again, or finds them written.
                await copyFile(join(pictures ?? "", `${size}.${file}`), join(icons, size, "apps", file)).catch(undefinedIfMissing);
            }
            const runs = await deps.runs();
            return {
                undo: { ...undo, aside: join(await placing.keep("workspace"), "prefix") },
                ...(runs
                    ? { app: `${SOURCE}:app:${name}` }
                    : {
                          next: {
                              kind: "rebuild" as const,
                              note: "It opens once this sandbox has the Windows apps extension and was rebuilt with it.",
                          },
                      }),
            };
        },
        undo: async (id, payload) => {
            const name = nameOf(id);
            const { aside } = z.object({ aside: z.string() }).parse(payload);
            const was = await deps.kept.open(id, payload);
            await refuseOpen(name, name);
            await writeEntries(name, was.entries);
            await putFolderBack({ to: join(prefixes, name), aside, had: was.had });
        },
    };
};
