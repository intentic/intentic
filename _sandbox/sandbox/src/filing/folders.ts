import type { Dirent } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { folderPurpose } from "@intentic/agent-context/workspace-map";
import { type GitRunner, politeGit } from "@intentic/base/git";
import { oneLine } from "@intentic/base/one-line";
import type { FilingFolder } from "@intentic/sandbox-contract/schemas/filing";
import { createIgnoreScope, type IgnoreScope, REFERENCE_DIR } from "@intentic/workspace-ignore";
import { remoteUrlsOf } from "../git/remote/remote-urls.js";
import { opt } from "../opt.js";
import { DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { type ListedDir, walkDirs } from "../workspace/layout/dir-walk.js";
import { extOf, familyOf, isCode } from "./file-kinds.js";
import type { StoredFiling } from "./filing-store.js";

// THE FOLDERS A FILE CAN GO TO: every one somebody said a line about, and besides those the ones that hold somebody's
// files rather than a project's code. Read off the disk each time, so a folder made a minute ago is among them, and none is
// ever made for them.

/** A folder as filing weighs it: what is said of it, and the extensions already in it. */
export interface PlaceFolder extends FilingFolder {
    readonly exts: ReadonlySet<string>;
}

const MAX_DEPTH = 5;
const MAX_DIRS = 4_000;
// An empty folder somebody just made for something is one too, near the top; deeper, it is a tool's.
const EMPTY_DEPTH = 3;
const LISTED = 60;
// A project's own few: its pictures, its papers. The rest of what a repository holds is its code's.
const PER_PROJECT = 8;
const SAMPLES = 3;
const SAMPLE_CHARS = 60;
// Of a folder of thousands, the first few hundred names say what it is.
const DATED = 200;

// Folders that hold files no person files: a test's, a tool's, a copy of somebody else's.
const NOT_KEPT: ReadonlySet<string> = new Set(
    "test tests __tests__ spec specs e2e fixtures fixture __fixtures__ snapshots __snapshots__ testdata mocks __mocks__ golden vendor vendored third_party third-party external node_modules target dist build out output coverage tmp temp cache caches logs log bin obj icons".split(
        " ",
    ),
);
const PROJECT_MARKS: ReadonlySet<string> = new Set([".git", "package.json", "pyproject.toml", "Cargo.toml", "go.mod", "composer.json", "pom.xml", "build.gradle"]);
// What a site serves as it stands: a file put there is on the internet at the next release.
const PUBLISHED: ReadonlySet<string> = new Set(["public", "static", "www", "htdocs", "public_html"]);

export const isPublished = (folder: string): boolean => folder.split("/").some((segment) => PUBLISHED.has(segment));

// The project a folder is in, and what that project ignores; the workspace's own top holds no project unless it is one.
interface Within {
    readonly project: string | undefined;
    readonly ignored: IgnoreScope | undefined;
}

interface Found {
    readonly path: string;
    readonly project: string | undefined;
    readonly content: readonly string[];
    readonly exts: ReadonlySet<string>;
    readonly hasReadme: boolean;
}

const filesOf = (entries: readonly Dirent[]): string[] => entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".")).map(({ name }) => name);
const isReadme = (name: string): boolean => /^readme\.md$/iu.test(name);

// Whether a folder is somebody's place for files: more of them than of code. Inside a project a note among the code is part
// of it, and one picture is not yet a folder of pictures.
const contentOf = (names: readonly string[], inProject: boolean): readonly string[] | undefined => {
    const kept = names.filter((name) => {
        const family = familyOf(extOf(name));
        return family !== undefined && !isReadme(name) && !(inProject && family === "text");
    });
    const code = names.filter((name) => isCode(extOf(name))).length;
    return kept.length >= (inProject ? 2 : 1) && kept.length >= code ? kept : undefined;
};

const walked = async (root: string, said: StoredFiling["folders"]): Promise<readonly Found[]> => {
    const within = new Map<string, Within>();
    const found: Found[] = [];
    await walkDirs(root, { maxDepth: MAX_DEPTH, maxDirs: MAX_DIRS }, async (dir, entries, subdirs) => {
        const above = within.get(dir.rel.split("/").slice(0, -1).join("/")) ?? { project: undefined, ignored: undefined };
        // the workspace's own top is a repository whatever is in it, so there only a manifest makes it a project.
        const isProject = entries.some(({ name }) => PROJECT_MARKS.has(name) && !(dir.rel === "" && name === ".git"));
        const project = isProject && above.project === undefined ? dir.rel : above.project;
        const scope = project === undefined ? undefined : project === dir.rel ? createIgnoreScope() : above.ignored;
        const ignored = await scope?.descend(dir.path, dir.rel);
        within.set(dir.rel, { project, ignored });
        const names = filesOf(entries);
        const content = contentOf(names, project !== undefined);
        const isEmpty = project === undefined && names.length === 0 && subdirs.length === 0 && dir.rel.split("/").length <= EMPTY_DEPTH;
        if (dir.rel !== "" && (said[dir.rel]?.line !== undefined || (dir.rel !== project && (content !== undefined || isEmpty)))) {
            found.push({ path: dir.rel, project, content: content ?? names, exts: new Set((content ?? names).map(extOf)), hasReadme: names.some(isReadme) });
        }
        return subdirs.filter((subdir) => isEntered(subdir) && ignored?.isIgnored(subdir.name, subdir.rel, true) !== true);
    });
    return found;
};

const isEntered = ({ name, rel }: ListedDir): boolean => !NOT_KEPT.has(name.toLowerCase()) && ![DOWNLOADS_FOLDER, REFERENCE_DIR, "public"].includes(rel);

// The newest few of its files, which say best what it is used for now.
const samplesOf = async (root: string, { path, content }: Found): Promise<string[]> => {
    const dated = await Promise.all(
        content.slice(0, DATED).map(async (name) => ({ name, at: (await stat(join(root, path, name)).catch(() => undefined))?.mtimeMs ?? 0 })),
    );
    return dated
        .toSorted((a, b) => b.at - a.at)
        .slice(0, SAMPLES)
        .map(({ name }) => oneLine(name, SAMPLE_CHARS));
};

// Those said something about, then those with the most files; and of one project no more than its few.
const chosen = (found: readonly Found[], said: StoredFiling["folders"]): readonly Found[] => {
    const isSaid = ({ path }: Found): boolean => said[path]?.line !== undefined;
    const perProject = new Map<string, number>();
    return found
        .toSorted((a, b) => Number(isSaid(b)) - Number(isSaid(a)) || b.content.length - a.content.length || a.path.localeCompare(b.path))
        .filter((one) => {
            if (one.project === undefined || isSaid(one)) {
                return true;
            }
            const taken = (perProject.get(one.project) ?? 0) + 1;
            perProject.set(one.project, taken);
            return taken <= PER_PROJECT;
        })
        .slice(0, LISTED);
};

const repoAbove = async (root: string, folder: string): Promise<string> => {
    const segments = folder.split("/");
    for (let depth = segments.length; depth > 0; depth -= 1) {
        const at = segments.slice(0, depth).join("/");
        if (await stat(join(root, at, ".git")).catch(() => undefined)) {
            return at;
        }
    }
    return "";
};

const within = (folder: string, repo: string): string => (repo === "" ? folder : folder.slice(repo.length + 1));

// Which of these folders git leaves out of a repository's history, asked in one call.
const ignoredIn = async (root: string, repo: string, folders: readonly string[], git: GitRunner): Promise<ReadonlySet<string>> => {
    const probe = (folder: string): string => `${within(folder, repo)}/file.pdf`.replace(/^\//u, "");
    // exit 1 is git's "none of them".
    const answered = await git(join(root, repo), ["-c", "core.quotePath=false", "check-ignore", "--", ...folders.map(probe)]).catch(() => ({ stdout: "" }));
    const ignored = new Set(answered.stdout.split("\n"));
    return new Set(folders.filter((folder) => ignored.has(probe(folder))));
};

/** Why a file is only suggested for each of these folders, for those where it is: it would be published, or go to a repository's remote. */
export const askedOf = async (root: string, folders: readonly string[], git: GitRunner = politeGit): Promise<ReadonlyMap<string, NonNullable<FilingFolder["asks"]>>> => {
    const asks = new Map<string, NonNullable<FilingFolder["asks"]>>(folders.filter(isPublished).map((folder) => [folder, "published"]));
    const byRepo = Map.groupBy(await Promise.all(folders.filter((folder) => !asks.has(folder)).map(async (folder) => ({ folder, repo: await repoAbove(root, folder) }))), ({ repo }) => repo);
    for (const [repo, held] of byRepo) {
        const paths = held.map(({ folder }) => folder);
        if ((await remoteUrlsOf(join(root, repo), git)).length > 0) {
            const ignored = await ignoredIn(root, repo, paths, git);
            for (const path of paths) {
                if (!ignored.has(path)) {
                    asks.set(path, "backed-up");
                }
            }
        }
    }
    return asks;
};

/** Every folder a file can go to, those with a line first. */
export const placesIn = async (root: string, said: StoredFiling["folders"], git: GitRunner = politeGit): Promise<readonly PlaceFolder[]> => {
    const found = chosen(await walked(root, said), said);
    const asks = await askedOf(root, found.map(({ path }) => path), git);
    const places = await Promise.all(
        found.map(async (one): Promise<PlaceFolder> => {
            const { line: own, auto } = said[one.path] ?? {};
            const line = own ?? (one.hasReadme ? folderPurpose(join(root, one.path)) : undefined);
            return {
                path: one.path,
                ...opt("line", line),
                ...opt("from", line === undefined ? undefined : own === undefined ? ("readme" as const) : ("here" as const)),
                holds: await samplesOf(root, one),
                ...opt("asks", asks.get(one.path)),
                ...opt("auto", auto),
                exts: one.exts,
            };
        }),
    );
    return places.toSorted((a, b) => Number(b.line !== undefined) - Number(a.line !== undefined) || a.path.localeCompare(b.path));
};
