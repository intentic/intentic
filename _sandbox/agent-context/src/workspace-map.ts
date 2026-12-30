import { constants, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { parseJsonOr } from "@intentic/base/json";
import { isRecord } from "@intentic/base/escape";
import { createIgnoreScope, type IgnoreScope, isPublicPath, walkMatchers } from "@intentic/workspace-ignore";

// Which areas a project has, what each is for, and where the run stands; recomputed from the filesystem every
// conversation instead of stored, so it can't drift the way a written paragraph would. Areas, not files, since sessions
// share almost no files but nearly all work lands in a handful of top-level areas. Rides the user message, not the
// system prefix, since it's computed per conversation.

export const WORKSPACE_MAP_NOTE_HEADER = "## Map of this project";
// The chat-row title paired with WORKSPACE_MAP_NOTE_HEADER (turn-preamble.ts): the setting's name on screen, while the
// note's text still reaches the model under its header.
export const WORKSPACE_MAP_NOTE_TITLE = "Project outline";

// Hard ceiling in characters (~4/token); detail sheds to hold it — purpose lines first, then whole areas, never a
// mid-structure truncation. Half what it was until 2026-11-10: against no map at all, the 2,800-character map's one
// measured effect was fewer opening listings (0.19 a conversation against 0.37, 658 conversations), and a
// 1,100-character form measured against it in October moved that no differently (0.20 against 0.26).
const MAX_NOTE_CHARS = 1_400;

// A purpose line longer than this is a paragraph, not a label. Cut at a word boundary.
const MAX_PURPOSE_CHARS = 100;

// Walk bounds matching modules.ts/repo-discovery.ts: a pathological tree stops the scan rather than stalling the turn.
// Depth 4 is enough for a meaningful file count without descending into a vendored checkout.
const MAX_AREA_DEPTH = 4;
const MAX_AREA_ENTRIES = 4_000;
// Past this many areas a listing stops being a map. The biggest by file count win; the rest are counted.
const MAX_AREAS = 24;
// How many child directories with manifests make a directory a CONTAINER of areas rather than an area itself.
const CONTAINER_MIN_CHILDREN = 3;
// Share of a project's files an area needs to be opened up for a run standing nowhere in particular: a majority, since
// picking the largest of several peers would be picking a favourite.
const DOMINANT_SHARE = 0.5;
// Children one opened area may list; capped since the note has a whole-note budget and a huge area could otherwise push
// its own opening past it, dropping it entirely. Extras past this are counted, not dropped.
const MAX_EXPANDED = 12;

// Room for the names beside the project: a dozen or so, a tenth of the note.
const MAX_SIBLING_CHARS = 160;

// Manifests in the order they're believed; a directory carrying more than one is described by the first that actually
// says something.
const MANIFESTS = ["package.json", "pyproject.toml", "Cargo.toml", "composer.json", "go.mod", "build.gradle", "pom.xml"] as const;

export interface MapArea {
    // The area's path relative to the project root, a real path, so it can be used rather than only read.
    readonly name: string;
    readonly files: number;
    readonly partial?: boolean;
    // The two commonest file extensions, without dots, a language hint that needs no language table.
    readonly kinds: readonly string[];
    // What the directory is for: the line written about it here, else what its own files say. Empty when neither says
    // anything; never invented.
    readonly purpose: string;
    // That line was written about it here (FOLDER_LINES_FILE), so it is the last to be left out.
    readonly said: boolean;
    // The run starts inside this area.
    readonly here: boolean;
    // Packages this area holds if it's a shelf; always known (falls out of deciding shelf-or-not) and always shown,
    // even when not worth expanding.
    readonly packages: number;
    // Filled for at most one area: the one the run stands in, or (standing nowhere) the one holding most of the
    // project. Expanding every container at once buries the areas that matter under the packages nobody asked about.
    readonly children: readonly MapArea[];
    // Children this area has but doesn't list; said out loud (areaBlock), since a list that silently stops reads as
    // complete.
    readonly childrenOmitted: number;
}

export interface WorkspaceMap {
    // Root-relative path of the project the map describes ("" when the workspace root IS the project).
    readonly project: string;
    // Root-relative path of the folder the run starts in.
    readonly cwd: string;
    readonly areas: readonly MapArea[];
    // Areas that existed but did not fit the budget.
    readonly omitted: number;
    // Other top-level entries of the workspace, named only. Empty for a single-project workspace.
    readonly siblings: readonly string[];
}

const posix = (path: string): string => path.split(sep).join("/");

// Opened without waiting (which changes nothing about how a regular file reads): this runs on the daemon's one thread, and
// a named pipe left at one of these names would otherwise hold it until something wrote to it. Read so, it is empty.
const readIfPresent = (path: string): string | undefined => {
    try {
        return readFileSync(path, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NONBLOCK });
    } catch {
        return undefined;
    }
};

// The workspace one map is drawn from: its root, and the ignore rules in force inside any directory of it, which are the
// workspace's own (IGNORED_DIRS, refs/) plus every .gitignore from the root down. Without the .gitignore files a Rust
// project's `target/` (3,807 build files in shinobi-society's) ranked as its second-biggest area, and a log folder
// above it. Held for one map only, so a .gitignore edited a minute ago is read again.
interface Tree {
    readonly root: string;
    // What was written about folders of this workspace, by their path from its root.
    readonly said: ReadonlyMap<string, string>;
    readonly scopeOf: (dir: string) => IgnoreScope;
}

// Where a workspace keeps what each of its folders is for (the sandbox daemon's filing/filing-store.ts): written by the
// person, or by a model they asked and read. Any other checkout has none.
const FOLDER_LINES_FILE = ".intentic/config/filing.json";
// Folders inside an area that are shown for their line alone, with the area itself closed.
const MAX_SAID = 8;

const folderLines = (root: string): ReadonlyMap<string, string> => {
    const held = parseJsonOr(readIfPresent(join(root, FOLDER_LINES_FILE)) ?? "", undefined);
    const folders = isRecord(held) && isRecord(held["folders"]) ? held["folders"] : {};
    return new Map(
        Object.entries(folders).flatMap(([path, said]) => {
            const line = isRecord(said) ? said["line"] : undefined;
            return typeof line === "string" && line.trim() !== "" ? [[path, clip(line, MAX_PURPOSE_CHARS)] as const] : [];
        }),
    );
};

const treeOf = (root: string): Tree => {
    const scopes = new Map<string, IgnoreScope>();
    const matchers = walkMatchers();
    const scopeOf = (dir: string): IgnoreScope => {
        const held = scopes.get(dir);
        if (held !== undefined) {
            return held;
        }
        // The root, or a path outside it (never walked: projectRootOf floors every walk at the root), starts the layers.
        const rel = insideRel(root, dir) ?? "";
        const scope = (rel === "" ? createIgnoreScope(matchers) : scopeOf(dirname(dir))).layer(rel, readIfPresent(join(dir, ".gitignore")));
        scopes.set(dir, scope);
        return scope;
    };
    return { root, scopeOf, said: folderLines(root) };
};

// An entry the map counts: not a dot-entry, not grayed out by the workspace's conventions, not ignored by git. The path
// is root-relative so refs/ and public/ are recognised only at the top level; a project's own `public/` stays ordinary
// content.
const isWalked = (tree: Tree, dir: string, name: string, isDir: boolean): boolean => {
    const relPath = posix(relative(tree.root, join(dir, name)));
    return !name.startsWith(".") && !isPublicPath(relPath) && !tree.scopeOf(dir).isIgnored(name, relPath, isDir);
};

const childDirs = (dir: string, tree: Tree): string[] => {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        // Unreadable (permissions, a symlink that went nowhere). It contributes nothing; the rest still does.
        return [];
    }
    return entries
        .filter((entry) => entry.isDirectory() && isWalked(tree, dir, entry.name, true))
        .map((entry) => entry.name)
        .toSorted();
};

const hasManifest = (dir: string): boolean => MANIFESTS.some((name) => readIfPresent(join(dir, name)) !== undefined);

// From the directory's own files only. Order is believability: a manifest's description was written to describe the
// package, a README's opening line only usually does. Empty beats a guess.
const describeManifest = (dir: string, name: string): string | undefined => {
    const source = readIfPresent(join(dir, name));
    if (source === undefined) {
        return undefined;
    }
    if (name.endsWith(".json")) {
        const parsed = parseJsonOr(source, undefined);
        const description = isRecord(parsed) ? parsed["description"] : undefined;
        return typeof description === "string" && description.trim() !== "" ? description.trim() : undefined;
    }
    if (name === "go.mod") {
        // The module path's tail is the only non-boilerplate part of a go.mod's self-description.
        const module = /^\s*module\s+(\S+)/m.exec(source)?.[1];
        return module === undefined ? undefined : `Go module ${module.split("/").slice(-2).join("/")}`;
    }
    // TOML (pyproject, Cargo) and the JVM manifests: one `description = "…"` / `<description>…</description>`.
    const toml = /^\s*description\s*=\s*["'](.+?)["']\s*$/m.exec(source)?.[1];
    const xml = /<description>([^<]+)<\/description>/.exec(source)?.[1];
    const found = (toml ?? xml)?.trim();
    return found === undefined || found === "" ? undefined : found;
};

// A README's first line of actual prose: title, badges, banners, quotes, front matter and list items are stepped over
// rather than pattern-matched away one by one.
const describeReadme = (dir: string): string | undefined => {
    const source = readIfPresent(join(dir, "README.md")) ?? readIfPresent(join(dir, "readme.md"));
    if (source === undefined) {
        return undefined;
    }
    // Front matter, if any, is metadata about the document rather than the document.
    const body = source.replace(/^---[\s\S]*?\n---\s*/, "");
    for (const raw of body.split("\n")) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#") || line.startsWith("<") || line.startsWith(">") || line.startsWith("|")) {
            continue;
        }
        // A badge row is link-and-image soup with no prose left once it is stripped.
        const prose = line
            .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
            .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/[*_`]/g, "")
            .trim();
        if (prose === "" || prose.startsWith("-") || prose.startsWith("*")) {
            continue;
        }
        return prose;
    }
    return undefined;
};

// The first sentence, without markup: a README's opening line can carry HTML (`<br>`), and a purpose cut mid-way through
// its second sentence reads as broken rather than short.
const firstSentence = (text: string): string => {
    const plain = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return /^(.+?[.!?])(?:\s|$)/.exec(plain)?.[1] ?? plain;
};

const clip = (text: string, max: number): string => {
    const oneLine = firstSentence(text);
    if (oneLine.length <= max) {
        return oneLine;
    }
    const head = oneLine.slice(0, max);
    // A clause that ends inside the window reads as a whole thought; a word boundary only as a cut.
    const clause = Math.max(...[", ", "; ", ": ", " — "].map((mark) => head.lastIndexOf(mark)));
    if (clause > max / 2) {
        return head.slice(0, clause);
    }
    const lastSpace = head.lastIndexOf(" ");
    return `${(lastSpace > max / 2 ? head.slice(0, lastSpace) : head).replace(/[.,;:]$/, "")}…`;
};

/** What a folder's own README says it is for, on one short line; undefined where it has none, or says nothing. */
export const folderPurpose = (dir: string): string | undefined => {
    const readme = describeReadme(dir);
    return readme === undefined ? undefined : clip(readme, MAX_PURPOSE_CHARS);
};

const purposeOf = (dir: string): string => {
    for (const name of MANIFESTS) {
        const described = describeManifest(dir, name);
        if (described !== undefined) {
            return clip(described, MAX_PURPOSE_CHARS);
        }
    }
    return folderPurpose(dir) ?? "";
};

// File count and top extensions from one bounded walk. The count is a SIGNAL, not an inventory, good enough to tell a
// core area from a scratch folder without being exact.
const measure = (dir: string, tree: Tree): Pick<MapArea, "files" | "kinds" | "partial"> => {
    const extensions = new Map<string, number>();
    let files = 0;
    let visited = 0;
    let partial = false;
    const walk = (current: string, depth: number): void => {
        if (depth > MAX_AREA_DEPTH || visited >= MAX_AREA_ENTRIES) {
            partial = true;
            return;
        }
        let entries;
        try {
            entries = readdirSync(current, { withFileTypes: true });
        } catch {
            partial = true;
            return;
        }
        for (const entry of entries) {
            if (visited >= MAX_AREA_ENTRIES) {
                partial = true;
                return;
            }
            visited += 1;
            if (entry.isDirectory()) {
                if (isWalked(tree, current, entry.name, true)) {
                    walk(join(current, entry.name), depth + 1);
                }
                continue;
            }
            if (!entry.isFile() || !isWalked(tree, current, entry.name, false)) {
                continue;
            }
            files += 1;
            const dot = entry.name.lastIndexOf(".");
            if (dot > 0) {
                const ext = entry.name.slice(dot + 1).toLowerCase();
                // A long "extension" is a filename with dots in it, not a kind of file.
                if (ext.length <= 5) {
                    extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
                }
            }
        }
    };
    walk(dir, 0);
    const kinds = [...extensions.entries()]
        .toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, 2)
        .map(([ext]) => ext);
    return { files, kinds, partial };
};

// Nearest git boundary at or above the starting folder, floored at the workspace root: the run's actual project, not
// the workspace top. No git anywhere still gets a map — a directory of code is a project either way.
const projectRootOf = (root: string, cwd: string): string => {
    let current = cwd;
    for (;;) {
        try {
            // `.git` may be a directory or a pointer file (worktree, submodule); either counts as a boundary.
            statSync(join(current, ".git"));
            return current;
        } catch {
            // No boundary here, keep climbing.
        }
        if (current === root || current === dirname(current)) {
            return root;
        }
        const parent = dirname(current);
        // A cwd outside the root stops at the root instead of climbing out of the workspace.
        if (relative(root, parent).startsWith("..")) {
            return root;
        }
        current = parent;
    }
};

interface AreaDir {
    readonly name: string;
    readonly dir: string;
    // The packages inside it, when it is a container of packages. Empty otherwise.
    readonly packages: readonly { readonly name: string; readonly dir: string }[];
}

// Is this a shelf (packages/, apps/, crates/, …) rather than an area? Judged by shape, not name: a directory of
// manifest-bearing children that is not itself a package, in any ecosystem.
const packagesIn = (dir: string, tree: Tree): { name: string; dir: string }[] => {
    if (hasManifest(dir)) {
        return [];
    }
    const children = childDirs(dir, tree);
    const bearing = children.filter((child) => hasManifest(join(dir, child)));
    return children.length >= CONTAINER_MIN_CHILDREN && bearing.length >= CONTAINER_MIN_CHILDREN
        ? bearing.map((child) => ({ name: child, dir: join(dir, child) }))
        : [];
};

// A project's own top-level directories, except when the root itself is just a shelf (one or two entries, one of them a
// container): then its packages are promoted to areas instead. A shelf among real areas stays one line until the run is
// inside it. A lone directory is a wrapper, not an area: a repository whose whole project sits in one folder beside its
// AGENTS.md (`integra/` with `crates/`, `games/`, … inside) has that folder's own directories as its areas. Mapped as
// one area, that layout yielded no map at all, on every turn of a sandbox that had the map switched on (2026-11-05).
const areaDirsOf = (projectRoot: string, tree: Tree): AreaDir[] => {
    const names = childDirs(projectRoot, tree);
    const areas = names.map((name) => {
        const dir = join(projectRoot, name);
        return { name, dir, packages: packagesIn(dir, tree) };
    });
    const shelf = areas.length <= 2 ? areas.find((area) => area.packages.length > 0) : undefined;
    if (shelf !== undefined) {
        return shelf.packages.map((entry) => ({ name: `${shelf.name}/${entry.name}`, dir: entry.dir, packages: [] }));
    }
    // Unwrapped only when its contents split into areas: a lone `src/` of files, as in an expanded `engine/`, stays a
    // child rather than vanishing into its own empty list.
    const [lone] = areas;
    const inner = areas.length === 1 && lone !== undefined ? areaDirsOf(lone.dir, tree) : [];
    return lone !== undefined && inner.length >= 2 ? inner.map((area) => ({ ...area, name: `${lone.name}/${area.name}` })) : areas;
};

export interface WorkspaceMapInput {
    // The workspace root, for the sibling line and as the floor of the climb.
    readonly root: string;
    // Where this run actually starts, a role's start folder, an isolated worktree, or the root.
    readonly cwd: string;
    // How the reader should find an exact path, as the note names it; the sandbox has rg on every PATH, a plain Claude
    // Code install may not.
    readonly exactPaths?: string;
}

// The map, or undefined when there's nothing worth saying: a project with one area or none fits in a single listing
// already.
export const workspaceMapOf = ({ root, cwd }: WorkspaceMapInput): WorkspaceMap | undefined => {
    const projectRoot = projectRootOf(root, cwd);
    const tree = treeOf(root);
    const found = areaDirsOf(projectRoot, tree);
    if (found.length < 2) {
        return undefined;
    }
    const cwdRel = posix(relative(projectRoot, cwd));
    // "In" an area means the cwd is that area or a path under it; a cwd at the project root is in none.
    const isHere = (name: string): boolean => cwdRel === name || cwdRel.startsWith(`${name}/`);
    // A package inside a shelf is never itself expanded: one level of zoom is the point.
    const asArea = (name: string, dir: string, packages: number, children: readonly MapArea[]): MapArea => {
        const line = tree.said.get(posix(relative(root, dir)));
        return { name, ...measure(dir, tree), purpose: line ?? purposeOf(dir), said: line !== undefined, here: isHere(name), packages, children, childrenOmitted: 0 };
    };
    // The folders of a closed area somebody wrote a line about: a few people's files deep in a tree are found by that line
    // or not at all.
    const saidIn = (dir: string): { readonly name: string; readonly dir: string }[] =>
        [...tree.said.keys()]
            .map((path) => ({ name: insideRel(dir, join(root, path)) ?? "", dir: join(root, path) }))
            .filter(({ name, dir: at }) => name !== "" && statSync(at, { throwIfNoEntry: false })?.isDirectory() === true)
            .slice(0, MAX_SAID);
    // One area's children, measured and ranked like the top level. Lazy on purpose: walking every package of every
    // shelf just to print an unread number is exactly what this note argues against.
    const expand = (parent: string, entries: readonly { readonly name: string; readonly dir: string }[]): Pick<MapArea, "children" | "childrenOmitted"> => {
        const ranked = entries
            .map((entry) => asArea(`${parent}/${entry.name}`, entry.dir, packagesIn(entry.dir, tree).length, []))
            .toSorted((left, right) => right.files - left.files || left.name.localeCompare(right.name));
        const here = ranked.find((child) => child.here);
        const children = ranked.slice(0, MAX_EXPANDED);
        if (here !== undefined && !children.includes(here)) {
            children[MAX_EXPANDED - 1] = here;
        }
        return { children, childrenOmitted: ranked.length - children.length };
    };
    const base = found.map((area) => ({ ...area, measured: asArea(area.name, area.dir, area.packages.length, []) }));
    // Two ways an area gets opened: the one the run stands in, or — standing nowhere, which turned out to be nearly
    // every run — the one holding a MAJORITY of the project's files, not merely the largest, since a near-tie shouldn't
    // pick a favourite. Recurses one level via areaDirsOf, since a dominant area is routinely its own project, not a
    // shelf of packages.
    const total = base.reduce((sum, entry) => sum + entry.measured.files, 0);
    const biggest = base.toSorted((left, right) => right.measured.files - left.measured.files)[0];
    // Standing nowhere: at the project root, or in the wrapper folder the areas were promoted out of.
    const nowhere = !base.some((area) => isHere(area.name));
    const dominant = nowhere && biggest !== undefined && biggest.measured.files >= total * DOMINANT_SHARE ? biggest.name : undefined;
    const measured = base.map(({ name, dir, packages, measured: area }): MapArea => {
        if (isHere(name)) {
            return { ...area, ...expand(name, packages) };
        }
        return { ...area, ...expand(name, name === dominant ? areaDirsOf(dir, tree) : saidIn(dir)) };
    });
    // Biggest first: with a budget to hold, the areas most of the work is in are the ones worth the characters.
    const ranked = measured.toSorted((left, right) => right.files - left.files || left.name.localeCompare(right.name));
    const kept = ranked.slice(0, MAX_AREAS);
    // An area the run is standing in is never dropped for being small.
    const here = ranked.slice(MAX_AREAS).filter((area) => area.here);
    const areas = [...kept, ...here];
    return {
        project: posix(relative(root, projectRoot)),
        cwd: posix(relative(root, cwd)),
        areas,
        omitted: ranked.length - areas.length,
        // Only meaningful when the project isn't the whole workspace: names what else is there, nothing more.
        siblings: projectRoot === root ? [] : childDirs(root, tree).filter((name) => name !== basename(projectRoot)),
    };
};

const sizeOf = (area: MapArea): string =>
    `${area.files}${area.partial ? "+" : ""} file${area.files === 1 && !area.partial ? "" : "s"}${area.kinds.length > 0 ? ` · ${area.kinds.join(", ")}` : ""}${area.packages > 0 ? ` · ${area.packages} packages` : ""}`;

const areaLine = (area: MapArea, width: number, indent: string): string =>
    `${indent}${area.name.padEnd(width - indent.length)}  ${sizeOf(area)}${area.here && area.children.length === 0 ? "  ← you are here" : ""}`;

// Every line an area contributes: itself, its purpose if budget allows, and its children if expanded.
const areaBlock = (area: MapArea, width: number, silent: ReadonlySet<string>): string[] => [
    areaLine(area, width, "  "),
    ...(area.purpose === "" || silent.has(area.name) ? [] : [`  ${" ".repeat(width - 2)}  ${area.purpose}`]),
    ...area.children.flatMap((child) => [
        areaLine(child, width, "      "),
        ...(child.purpose === "" || silent.has(child.name) ? [] : [`      ${" ".repeat(width - 6)}  ${child.purpose}`]),
    ]),
    // What opening this area left out; unsaid, it reads as if that were the whole list.
    ...(area.childrenOmitted > 0 ? [`      … and ${area.childrenOmitted} more in ${area.name}`] : []),
];

// What else stands beside the project, by name while the names are few: a reader told not to list the root has them from
// nowhere else. Of a long list as many as fit the line, and the rest counted, so it cannot push the project out of its map.
const siblingsLine = (siblings: readonly string[]): string => {
    const named: string[] = [];
    let used = 0;
    for (const name of siblings) {
        used += name.length + 3;
        if (used > MAX_SIBLING_CHARS) {
            break;
        }
        named.push(`${name}/`);
    }
    const more = siblings.length - named.length;
    return `Also under the workspace root: ${[...named, ...(more > 0 ? [`… and ${more} more`] : [])].join(", ")}`;
};

// Rendered to fit: purpose lines of the smallest areas shed first (a name and size still locate one), then whole small
// areas; what's dropped is always counted, never silent.
const render = (map: WorkspaceMap, exactPaths: string): string | undefined => {
    const project = map.project === "" ? "the workspace" : `\`${map.project}\``;
    const all = map.areas.flatMap((area) => [area, ...area.children]);
    // Size column starts past the longest name at its own indent; an expanded package's extra 4-space indent counts
    // too, or its columns hang off the rest.
    const width = Math.min(
        Math.max(...map.areas.flatMap((area) => [area.name.length + 2, ...area.children.map((child) => child.name.length + 6)])) + 2,
        34,
    );
    const head = [
        WORKSPACE_MAP_NOTE_HEADER,
        "",
        `Project areas as they are on disk now, so do not \`ls\` or \`tree\` the workspace root to orient yourself; use ${exactPaths} for exact paths.`,
        "",
        map.cwd === map.project ? `You are at the top of ${project}.` : `You are here: \`${map.cwd}\``,
        "",
        `${project}, ${map.areas.length + map.omitted} areas`,
    ];
    const tail = map.siblings.length > 0 ? ["", siblingsLine(map.siblings)] : [];
    const areas = new Map(map.areas.map((area) => [area.name, area]));
    const silent = new Set<string>();
    const formatted = (): string => {
        const omitted = map.omitted + map.areas.length - areas.size;
        const lines = [...areas.values()].flatMap((area) => areaBlock(area, width, silent));
        return [...head, ...lines, ...(omitted > 0 ? [`  … and ${omitted} more`] : []), ...tail].join("\n");
    };
    let note = formatted();
    const smallest = all.toSorted((left, right) => Number(left.said) - Number(right.said) || left.files - right.files);
    for (const area of smallest) {
        if (note.length <= MAX_NOTE_CHARS) {
            return note;
        }
        if (area.purpose !== "") {
            silent.add(area.name);
            note = formatted();
        }
    }
    // Trim an expansion one package at a time. Never drop the run's own area or package.
    for (const area of smallest) {
        if (note.length <= MAX_NOTE_CHARS) {
            return note;
        }
        if (area.here) {
            continue;
        }
        if (!areas.delete(area.name)) {
            const parent = [...areas.values()].find((entry) => entry.children.includes(area));
            if (parent !== undefined) {
                const children = parent.children.filter((child) => child !== area);
                areas.set(parent.name, { ...parent, children, childrenOmitted: parent.childrenOmitted + 1 });
            }
        }
        note = formatted();
    }
    return areas.size > 0 && note.length <= MAX_NOTE_CHARS ? note : undefined;
};

// Cached per project directory to collapse a burst of conversations opening together. Short TTL, not
// watcher-invalidated, on purpose: the whole value of this note is that it can't go stale, and a minute is well inside
// that window.
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; note: string | undefined }>();

// Swallows its own failures: this is unsolicited help, so an unreadable directory or a filesystem that moved mid-walk
// should cost the note, never the turn.
export const workspaceMapNote = (input: WorkspaceMapInput): string | undefined => {
    const exactPaths = input.exactPaths ?? "`rg --files` or Read";
    const key = `${input.root}\u0000${input.cwd}\u0000${exactPaths}`;
    const hit = cache.get(key);
    if (hit !== undefined && Date.now() - hit.at < TTL_MS) {
        return hit.note;
    }
    let note: string | undefined;
    try {
        const map = workspaceMapOf(input);
        note = map === undefined ? undefined : render(map, exactPaths);
    } catch {
        note = undefined;
    }
    cache.set(key, { at: Date.now(), note });
    return note;
};
