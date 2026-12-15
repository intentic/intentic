import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { SETUP_NOTICE_HEADER, STALE_NOTICE_HEADER } from "@intentic/constants";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { isManifest, managerFromPackageJson, recipeFor, type SetupRecipe } from "@intentic/workspace-setup";
import { onPath } from "../../image/on-path.js";
import { opt } from "../../opt.js";
import type { ManagedProcesses } from "../../processes/managed-processes.js";
import {
    type OutdatedDependency,
    outdatedDependencies,
    outdatedSummary,
    unresolvedDependencies,
    unresolvedSummary,
    type UnresolvedPackage,
} from "../deps/dependency-drift.js";
import { walkDirs } from "./dir-walk.js";

// Workspace readiness: whether a project's dependencies are actually installed, and the one-shot install that fixes it.
// A dropped project arrives without node_modules (wrong platform, slow to upload); present files aren't a working
// workspace.
// Read by the import UI, the post-edit type-check, a failed pnpm test's explanation, and the agent's own tools.

// Levels below root the scan lists, shallower than repo-discovery: a manifest deeper belongs to its own workspace member.
const MAX_DEPTH = 2;
const MAX_DIRS = 5_000;

export interface WorkspaceProject {
    // Root-relative POSIX dir; "" is the workspace root itself.
    readonly dir: string;
    readonly recipe: SetupRecipe;
}

// One of:
// - ready: marker present (node also walks declared deps; python is marker-only)
// - installing: this project's install panel is running
// - needs-setup: no marker, manager available
// - unsupported: no marker, manager not in this sandbox (UI names it via `manager`)
// - stale: marker present but the tree behind it is behind (dependency-drift.ts)
export type SetupState = "ready" | "installing" | "needs-setup" | "unsupported" | "stale";

// States an install would change; named once so the install route, import flow, and reconciler agree.
export const INSTALLABLE: ReadonlySet<SetupState> = new Set<SetupState>(["needs-setup", "stale"]);

export interface ProjectSetupStatus extends WorkspaceProject {
    readonly state: SetupState;
    // What failed to resolve, and what is installed at another version than the lockfile resolves: present only when
    // stale, each only when non-empty; carried rather than recomputed by each reader.
    readonly unresolved?: readonly UnresolvedPackage[];
    readonly outdated?: readonly OutdatedDependency[];
}

// Collapses a dir path to a tmux-safe key; `--install` can't collide with an app's `--<app>` panel key.
export const installPanelKey = (dir: string): string => `${dir === "" ? "root" : dir.replace(/[^a-zA-Z0-9_-]/g, "_")}--install`;

// Reads the packageManager field from this dir's package.json; unreadable or malformed falls back to the lockfile.
const packageManagerField = async (dir: string, names: readonly string[]): Promise<string | undefined> => {
    if (!names.includes("package.json")) {
        return undefined;
    }
    const text = await readFile(join(dir, "package.json"), "utf8").catch(() => undefined);
    return text === undefined ? undefined : managerFromPackageJson(text);
};

// Every project under root; the walk stops at the first manifest on a branch, so a monorepo counts as one project.
// The reference shelf is never descended either.
export const discoverProjects = async (root: string): Promise<WorkspaceProject[]> => {
    const projects: WorkspaceProject[] = [];
    await walkDirs(root, { maxDepth: MAX_DEPTH, maxDirs: MAX_DIRS }, async (dir, entries, subdirs) => {
        const names = entries.map((entry) => entry.name);
        const recipe = names.some(isManifest) ? recipeFor(names, await packageManagerField(dir.path, names)) : undefined;
        if (recipe !== undefined) {
            projects.push({ dir: dir.rel, recipe });
            return [];
        }
        return subdirs.filter((subdir) => subdir.rel !== REFERENCE_DIR);
    });
    return projects.toSorted((left, right) => left.dir.localeCompare(right.dir));
};

// Checks `installing` first: a running install has often already created an empty marker.
// Runs on the main tree but is read from a worktree; sound only because the marker is mirrored into every isolated
// turn.
export const setupStateOf = async (
    root: string,
    project: WorkspaceProject,
    processes: ManagedProcesses,
    available: (binary: string) => Promise<boolean> = onPath,
): Promise<Pick<ProjectSetupStatus, "state" | "unresolved" | "outdated">> => {
    if (processes.running(installPanelKey(project.dir))) {
        return { state: "installing" };
    }
    if (await pathExists(join(root, project.dir, project.recipe.marker))) {
        if (project.recipe.ecosystem !== "node") {
            return { state: "ready" };
        }
        const [unresolved, outdated] = await Promise.all([
            unresolvedDependencies(join(root, project.dir)),
            outdatedDependencies(join(root, project.dir)),
        ]);
        if (unresolved.length === 0 && outdated.length === 0) {
            return { state: "ready" };
        }
        return { state: "stale", ...(unresolved.length === 0 ? {} : { unresolved }), ...(outdated.length === 0 ? {} : { outdated }) };
    }
    return { state: (await available(project.recipe.manager)) ? "needs-setup" : "unsupported" };
};

export const workspaceSetup = async (root: string, processes: ManagedProcesses): Promise<ProjectSetupStatus[]> => {
    const projects = await discoverProjects(root);
    return Promise.all(
        projects.map(async (project) => Object.assign({ dir: project.dir, recipe: project.recipe }, await setupStateOf(root, project, processes))),
    );
};

// How far one project is behind: names that fail to resolve plus direct dependencies at the wrong version. A
// mid-migration project can be missing hundreds.
export const behindCount = (status: ProjectSetupStatus): number =>
    (status.unresolved ?? []).reduce((total, entry) => total + entry.names.length, 0) + (status.outdated ?? []).length;

// Both halves of a stale project in one clause, for embedding: no leading capital, no trailing period.
export const behindSummary = (status: ProjectSetupStatus): string => {
    const missing = (status.unresolved ?? []).reduce((total, entry) => total + entry.names.length, 0);
    const outdated = status.outdated ?? [];
    return [
        ...(missing === 0 ? [] : [`${missing} declared dependencies are not installed (${unresolvedSummary(status.unresolved ?? [])})`]),
        ...(outdated.length === 0
            ? []
            : [`${outdated.length} are installed at another version than the lockfile resolves (${outdatedSummary(outdated)})`]),
    ].join("; ");
};

// Starts the install as a one-shot panel process (attachable tmux): survives a reload, output stays in history.
// `start` no-ops while the session lives, so a re-drop mid-install can't spawn a second one.
// `command` is the recipe's own unless the caller routes it (the coordinator runs it in the heavy table's install lane).
// `env` names whose work it is (reconcile-deps.ts installOwnerOf), laid over the pane's environment.
export const startInstall = async (
    root: string,
    project: WorkspaceProject,
    processes: ManagedProcesses,
    command: string = project.recipe.command,
    env?: Record<string, string>,
): Promise<void> => {
    await processes.start(installPanelKey(project.dir), {
        command,
        cwd: join(root, project.dir),
        oneShot: true,
        workload: "install",
        ...opt("env", env),
    });
};

// The one paragraph a turn is told when /work isn't installed; native runtimes have no other seam for it.
// A stale project is never told to install: the daemon is already repairing it in the install lane. A never-installed
// one is told what its own install would do, which depends on where the turn stands (`InstallReach`).
// Schedule the note for the next turn, not merely the next idle period.

// Where an install the turn ran itself would write. `own-copy`: an isolated turn in a namespace, whose dependency
// folders are overlays of its own. `main-tree`: a turn in the main tree. `ask-owner`: a turn that must not install,
// because its role cannot or because its dependency folders are links into the main tree (a cwd-only runtime).
export type InstallReach = "own-copy" | "main-tree" | "ask-owner";

// Fixed openings stripTurnPreamble anchors on to recognize an injected note in a stored message. The stale notice has its
// own: without one, a stale-only notice isn't recognized and re-appends on every restore. Defined in constants since
// session recall, outside the sandbox, recognises them too.
export { SETUP_NOTICE_HEADER, STALE_NOTICE_HEADER };

// Titles beside each header (sessions/vocabulary/prompt-envelope.ts pairs them); picked from the built notice's own opening.
export const SETUP_NOTICE_TITLE = "Dependencies aren't installed yet";
export const STALE_NOTICE_TITLE = "Dependencies are behind";
export const setupNoticeTitle = (notice: string): string => (notice.startsWith(SETUP_NOTICE_HEADER) ? SETUP_NOTICE_TITLE : STALE_NOTICE_TITLE);

// A project's dir names it; the root's own manifest is "the workspace root", not an empty string.
const where = (status: ProjectSetupStatus): string => (status.dir === "" ? "the workspace root" : status.dir);

const setupLine = (status: ProjectSetupStatus, reach: InstallReach): string => {
    const needs = `- ${where(status)}: has never been set up and needs \`${status.recipe.command}\`.`;
    switch (reach) {
        case "own-copy":
            return `${needs} Run it there if the task needs it: it installs into this conversation's own copy of the tree, which no other conversation reads.`;
        case "main-tree":
            return `${needs} Run it there if the task needs it: this turn works in the main tree, so the install serves every conversation.`;
        case "ask-owner":
            return `${needs} Do not run it inside this turn; ask the owner to install it, or add what the task needs to the manifest: it installs when the work lands.`;
    }
};

export const setupNoticeFor = (statuses: readonly ProjectSetupStatus[], reach: InstallReach = "ask-owner"): string | undefined => {
    const pending = statuses.filter((status) => status.state === "needs-setup" || status.state === "unsupported");
    const stale = statuses.filter((status) => status.state === "stale");
    if (pending.length === 0 && stale.length === 0) {
        return undefined;
    }
    const lines = pending.map((status) =>
        status.state === "unsupported"
            ? `- ${where(status)}: needs \`${status.recipe.manager}\`, which is not installed in this sandbox. Do not attempt the install; say so if it blocks the task.`
            : setupLine(status, reach),
    );
    const staleLines = stale.map((status) => `- ${where(status)}: ${behindSummary(status)}.`);
    return [
        ...(lines.length === 0 ? [] : [SETUP_NOTICE_HEADER, "(a dropped project arrives without them on purpose):", ...lines]),
        ...(staleLines.length === 0
            ? []
            : [
                  `${STALE_NOTICE_HEADER}, so an unresolved import there, or a failure tracing to a package at the wrong ` +
                      "version below, is the install being behind rather than a mistake in the code. Do not edit working " +
                      "source to satisfy one, and do not run a repair install yourself: the daemon is already installing it " +
                      "in the main tree, one install at a time, and this project's checks mean what they say once it " +
                      "finishes. Nothing else is blocked: every already-installed project type-checks and tests normally. " +
                      "If this one's own checks are what the task needs and it has not finished by the end, say the " +
                      "verification is pending:",
                  ...staleLines,
              ]),
    ].join("\n");
};
