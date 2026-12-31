import { readdir, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { HISTORY_ROOT } from "@intentic/constants";
import { type Fence, fenceAllows, fenceReaches, isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { z } from "zod";
import { EDIT_TOOL_NAMES, editedPath } from "../rules/edit-tools.js";
import { DEPENDENCY_DIRS, inWorktree, MAIN_MOUNT, type WorktreeMapping } from "../workload/worktree-paths.js";
import type { TurnRole } from "./roles.js";
import { type CopyLook, type CopyPlaces, copyAt } from "./workspace-copies.js";

// Enforces a turn's fence and its `sandbox` scope as a PreToolUse hook, the point a path is a fact, not an
// intention; it doesn't stop a shell, which computes its own paths (that's what `shell` gates). Hooks fire under
// bypassPermissions, the only layer left for an unattended turn. Outside the workspace only the places that hold it again
// are judged (workspace-copies.ts), and those only for a role with folders.
//
// 2026-12-29: until then a path was judged by its text, read from the workspace's root, and a search with no path not at
// all, so a role kept to one folder read the others: by `../finance` from the folder it started in, through a link, with
// one Grep that named no path, and in another conversation's checkout on the history volume.

// Tools that search or list a folder, and cover the one they run in when they name none.
const SEARCH_TOOL_NAMES = ["Glob", "Grep", "LS"] as const;
const SEARCH_TOOLS: ReadonlySet<string> = new Set(SEARCH_TOOL_NAMES);

// Tools that change a file; the `sandbox` switch gates editing config, not reading it. One list with every other hook
// that listens for an edit (rules/edit-tools.ts), so a tool added there is fenced here without a second edit.
const WRITE_TOOLS: ReadonlySet<string> = new Set(EDIT_TOOL_NAMES);

const FENCED_TOOLS: readonly string[] = ["Read", ...SEARCH_TOOL_NAMES, ...EDIT_TOOL_NAMES];

export interface RoleScope {
    // Turn's own root (worktree if isolated, else the workspace); fence folders resolve against this.
    readonly cwd: string;
    // The folder the turn starts in, where a call that names none runs; absent, the root.
    readonly start?: string;
    // The workspace's root on the shared tree, which a turn kept in its worktree only by its cwd can still name in full.
    readonly root?: string;
    // The turn's own checkout, for one that has it: the root above is this on the daemon's disk, where links are read.
    readonly checkout?: WorktreeMapping;
    // Where else the machine holds the workspace, and what of it this turn was handed; absent, the history volume alone.
    readonly copies?: CopyPlaces;
    // The turn's resolved fence: the role's own folders already narrowed by the one its starter holds. Undefined is the
    // whole workspace; an EMPTY list is a real fence that admits nothing, which is why this is not a plain array.
    readonly fence: Fence;
    // Whether this role may change the sandbox's own configuration and its public outbox.
    readonly sandbox: boolean;
    // (2026-12-31) A stranger's words drive this turn (a website's visitor): it reads the workspace's ordinary files and
    // nothing else of the machine. Until then the Visitor chat's role, which names no folder, was asked about writes alone,
    // and its Read opened `.intentic`, another conversation's transcript or any file of the container by its path.
    readonly visitors?: true;
}

// Scope a role asks for; undefined when it asks for nothing, so an unconfigured workspace pays for no hook.
// A conversation a fenced person opened is bounded here even when its role names no folder at all.
export const roleScopeOf = (
    role: TurnRole,
    cwd: string,
    place: Pick<RoleScope, "start" | "root" | "checkout" | "copies" | "visitors"> = {},
): RoleScope | undefined => {
    if (role.fence === undefined && role.powers.sandbox && place.visitors !== true) {
        return undefined;
    }
    return { cwd, ...place, fence: role.fence, sandbox: role.powers.sandbox };
};

// One call of a file tool, whatever runtime made it.
export interface FileCall {
    // In Claude Code's names, which every runtime's translator maps onto (rules/tool-vocabulary.ts).
    readonly tool: string;
    readonly input: unknown;
    // The folder it runs in, when the runtime says; else the one the turn starts in.
    readonly cwd?: string | undefined;
    // What it touches, when the runtime reads that better than the input's own fields say it.
    readonly paths?: readonly string[] | undefined;
    // The runtime's session it was made in, whose own saved outputs it may read; as its terminal's session is named from.
    readonly session?: string | undefined;
}

// A glob's first segment with one of these names no folder; `(group)` and `@scope` alone are ordinary folder names.
const WILDCARD = /[*?[{|\\]|[!+@]\(/u;
// A `..` past the first wildcard, alone or as one of a group's choices.
const CLIMBS = /(?:^|[/{(,|])\.\.(?:[/}),|]|$)/u;

/**
 * The folder a glob covers: the one it is pointed at (`path`), narrowed to the folders its pattern spells out before its
 * first wildcard. A pattern of one segment matches at any depth, so it narrows nothing; one that climbs back up past a
 * wildcard could name any folder, so it covers them all.
 */
export const globFolder = (path: string | undefined, pattern: string): string => {
    const segments = pattern.replace(/\/+$/u, "").split("/");
    const wild = segments.findIndex((segment) => WILDCARD.test(segment));
    if (wild >= 0 && CLIMBS.test(segments.slice(wild).join("/"))) {
        return "/";
    }
    const named = (wild < 0 ? segments : segments.slice(0, wild)).join("/");
    if (pattern.startsWith("/")) {
        return named === "" ? "/" : named;
    }
    const base = path ?? ".";
    return segments.length === 1 || named === "" ? base : `${base}/${named}`;
};

const PatternSchema = z.object({ pattern: z.string() });

// The paths a call names. A search that names none covers the folder it runs in.
const pathsOf = ({ tool, input, paths }: FileCall): readonly string[] => {
    if (paths !== undefined) {
        return paths;
    }
    const path = editedPath(input);
    if (tool === "Glob") {
        return [globFolder(path, PatternSchema.safeParse(input).data?.pattern ?? "")];
    }
    return path !== undefined ? [path] : SEARCH_TOOLS.has(tool) ? ["."] : [];
};

// The absolute paths a tool may read this one as, run from `from`. The CLIs trim it and read `~` as the home folder, a
// patch does neither; and some fold `..` before they open the path while others leave it to the kernel, which follows a
// link before it climbs. Each is judged, so none has to be guessed per runtime.
const readingsOf = (path: string, from: string): ReadonlySet<string> => {
    const bare = path.trim();
    const spelled = [path, bare, ...(bare === "~" || bare.startsWith("~/") ? [`${homedir()}${bare.slice(1)}`] : [])];
    return new Set(spelled.map((each) => (isAbsolute(each) ? each : `${from}/${each}`)).flatMap((each) => [resolve(each), each]));
};

// Every name the workspace goes by where the turn runs: its root there, the shared tree, its own checkout on the history
// volume, and the shared tree as its namespace mounts it aside.
const namesOf = (scope: RoleScope): string[] =>
    [scope.cwd, scope.root, scope.checkout?.root, scope.checkout?.worktree, MAIN_MOUNT].filter((name) => name !== undefined);

// By the text alone: `..` is left for whoever follows the path (landing below).
const isInside = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

// The path from a root to a target, or undefined when it lies outside it. Judged by segment: a first segment of `..`
// climbs out, while `..stash` is an ordinary folder inside, which a string prefix would misread.
const relativeTo = (root: string, target: string): string | undefined => {
    const rel = relative(root, target);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return undefined;
    }
    return rel.split(sep).join("/");
};

// The workspace-relative spelling of a target, or undefined when it lies outside the workspace under every name.
const workspaceRelative = (scope: RoleScope, target: string): string | undefined =>
    namesOf(scope)
        .map((name) => relativeTo(name, target))
        .find((rel) => rel !== undefined);

// Where the daemon finds what the turn calls `path`: its links are read here, in the turn's own checkout, whose links are
// not always the main tree's.
const onDisk = (scope: RoleScope, path: string): string =>
    isInside(MAIN_MOUNT, path)
        ? join(scope.root ?? scope.checkout?.root ?? scope.cwd, path.slice(MAIN_MOUNT.length))
        : inWorktree(path, scope.checkout);

const copiesOf = (scope: RoleScope): CopyPlaces => scope.copies ?? { history: HISTORY_ROOT };

// The roots that are themselves links, and where each leads: a hosted machine keeps /work and /history on its one volume
// (docker-entrypoint.sh), where every file of theirs has a second full path.
const linkedRoots = async (scope: RoleScope): Promise<readonly { readonly root: string; readonly real: string }[]> => {
    const { history, auth } = copiesOf(scope);
    const roots = [...namesOf(scope), history, ...(auth === undefined ? [] : [auth])].filter((root) => root !== "");
    // a root that is not there is only its own name
    const found = await Promise.all(roots.map(async (root) => ({ root, real: await realpath(root).catch(() => root) })));
    return found.filter(({ root, real }) => real !== root);
};

// A path under where a root leads, by the root's own name.
const byRoot = async (scope: RoleScope, path: string): Promise<string> => {
    const under = (await linkedRoots(scope)).find(({ real }) => isInside(real, path));
    return under === undefined ? path : `${under.root}${path.slice(under.real.length)}`;
};

// As many as Linux follows before it gives up on a path (ELOOP).
const MAX_LINKS = 40;

/**
 * Where a path lands once every link on it is followed, the last one included, in the turn's own names; undefined for links
 * that never end. A piece that does not exist stays as named, so a new file lands under its nearest existing parent, and a
 * link to a file nobody made yet lands on that file, which writing through it would make. The workspace's own root is taken
 * as given: a link above it is the machine's.
 */
const landing = async (scope: RoleScope, path: string, followed = 0): Promise<string | undefined> => {
    const root = namesOf(scope).find((name) => isInside(name, path)) ?? "/";
    const pieces = path.slice(root.length).split("/");
    let at = root;
    for (const [index, piece] of pieces.entries()) {
        if (piece === "" || piece === ".") {
            continue;
        }
        if (piece === "..") {
            at = dirname(at);
            continue;
        }
        const next = join(at, piece);
        // not a link, or nothing there yet: the piece is itself
        const target = await readlink(onDisk(scope, next)).catch(() => undefined);
        if (target === undefined) {
            at = next;
            continue;
        }
        if (followed === MAX_LINKS) {
            return undefined;
        }
        return landing(scope, [isAbsolute(target) ? target : `${at}/${target}`, ...pieces.slice(index + 1)].join("/"), followed + 1);
    }
    return at;
};

// Another name for any file of the machine, by a process's own root, working folder or open files: no folder of the role's
// needs it.
const PROCESS_FOLDER = /^\/proc\/.+\/(?:root|cwd|fd)(?:\/|$)/u;

// What one reading of a path comes to: `spelled` and `landed` are workspace-relative, "" being the whole workspace.
interface Place {
    readonly spelled: string;
    readonly landed: string;
}

// A path outside the workspace that shows it again, as the refusal names it.
interface Copy {
    readonly copy: string;
}

const WHOLE: Place = { spelled: "", landed: "" };

// Where the daemon links a runtime's skills in its home folder to (store/skills/claude-skills.ts).
const SKILL_FOLDERS = [".agents", ".claude"];

// The place a path spelled outside the workspace names: the workspace or a place that holds it again, where it is one or
// its links lead to one. A skill is neither: what it shows is not this setting's question, any more than the rest of the
// machine is.
const outsidePlace = async (scope: RoleScope, look: CopyLook, path: string): Promise<Place | Copy | "unjudged"> => {
    const folded = resolve(path);
    const linked = await linkedRoots(scope);
    // A search from above the workspace covers it.
    const covers = (end: string): boolean =>
        look.search && [...namesOf(scope), ...linked.map(({ real }) => real)].some((name) => isInside(end, name));
    if (covers(folded)) {
        return WHOLE;
    }
    const at = copyAt(copiesOf(scope), folded, look);
    if (at !== undefined) {
        return at === "own" ? "unjudged" : { copy: folded };
    }
    const end = await byRoot(scope, (await landing(scope, path)) ?? folded);
    if (covers(end)) {
        return WHOLE;
    }
    const landed = workspaceRelative(scope, end);
    if (landed !== undefined) {
        return fenceAllows(SKILL_FOLDERS, landed) ? "unjudged" : { spelled: landed, landed };
    }
    return copyAt(copiesOf(scope), end, look) === "other" ? { copy: `${folded} (a link to ${end})` } : "unjudged";
};

// The place a path names, "unjudged" where the setting has nothing to say.
const placeOf = async (scope: RoleScope, look: CopyLook, named: string): Promise<Place | Copy | "unjudged"> => {
    const path = await byRoot(scope, named);
    const folded = resolve(path);
    if (PROCESS_FOLDER.test(folded)) {
        return WHOLE;
    }
    const spelled = workspaceRelative(scope, folded);
    if (spelled === undefined) {
        return outsidePlace(scope, look, path);
    }
    const leads = await landing(scope, path);
    if (leads === undefined) {
        return WHOLE;
    }
    const end = await byRoot(scope, leads);
    const landed = workspaceRelative(scope, end);
    if (landed !== undefined) {
        return { spelled, landed };
    }
    const outside = await outsidePlace(scope, look, end);
    return typeof outside === "object" && "copy" in outside ? { copy: `${spelled} (a link to ${outside.copy})` } : outside;
};

// Whether a path is inside a dependency tree the fence's folders resolve through from above.
const inDependencies = (fence: Fence, path: string): boolean => {
    const segments = path.split("/");
    const at = segments.findIndex((segment) => DEPENDENCY_DIRS.has(segment));
    return at === 0 || (at > 0 && fenceReaches(fence, segments.slice(0, at).join("/")));
};

// Whether the fence admits a place, by where it lands: inside a folder, inside what a folder that is itself a link leads to
// (never the whole workspace), or, for a read, inside an installed dependency a link of the folder's own leads to.
const admits = async (scope: RoleScope, tool: string, { spelled, landed }: Place): Promise<boolean> => {
    if (fenceAllows(scope.fence, landed)) {
        return true;
    }
    if (!WRITE_TOOLS.has(tool) && fenceAllows(scope.fence, spelled) && inDependencies(scope.fence, landed)) {
        return true;
    }
    const ends = await Promise.all((scope.fence ?? []).map((folder) => landing(scope, `${scope.cwd}/${folder}`)));
    const folders = ends.flatMap((end) => (end === undefined ? [] : (workspaceRelative(scope, end) ?? [])));
    return fenceAllows(
        folders.filter((folder) => folder !== ""),
        landed,
    );
};

const SANDBOX_REFUSAL = `This role may not change the sandbox's own configuration or its public outbox.`;

// Refusal reason worded for the agent to act on: naming the allowed folders turns a blind retry loop into either the
// right path or an honest "this needs more than I have". A fence admitting nothing says so rather than naming an
// empty list, which would read as a bug in the message. A search is told the folders in full, since it may have named none
// and runs from a folder the short form would not resolve in.
const folderRefusal = (scope: RoleScope, tool: string): string => {
    const folders = scope.fence ?? [];
    if (folders.length === 0) {
        return `This role works no folder of this workspace, that path is outside it.`;
    }
    const search = SEARCH_TOOLS.has(tool)
        ? ` Search one of its folders by path: ${folders.map((folder) => `${scope.cwd}/${folder}`).join(", ")}.`
        : ``;
    return `This role works inside ${folders.join(", ")}, that path is outside it.${search}`;
};

const placeRefusal = async (scope: RoleScope, tool: string, place: Place | Copy): Promise<string | undefined> => {
    if ("copy" in place) {
        return `${place.copy}: ${folderRefusal(scope, tool)}`;
    }
    const { spelled, landed } = place;
    const said = `${landed === "" ? "the whole workspace" : spelled === landed ? spelled : `${spelled} (a link to ${landed})`}: `;
    if (!scope.sandbox && WRITE_TOOLS.has(tool) && (isSandboxPath(spelled) || isSandboxPath(landed))) {
        return `${said}${SANDBOX_REFUSAL}`;
    }
    return (await admits(scope, tool, place)) ? undefined : `${said}${folderRefusal(scope, tool)}`;
};

// A role with no folders is asked one thing, whether a change is to the sandbox's own files, off the path as written.
const sandboxRefusal = (scope: RoleScope, tool: string, path: string): string | undefined => {
    const rel = relativeTo(scope.cwd, resolve(scope.cwd, path));
    return rel !== undefined && !scope.sandbox && WRITE_TOOLS.has(tool) && isSandboxPath(rel) ? `${rel}: ${SANDBOX_REFUSAL}` : undefined;
};

// A piece of a path that keeps something of its owner's: the sandbox's own folder, a repository's git, an `.env`.
const isHidden = (path: string): boolean => path.split("/").some((piece) => piece.startsWith("."));

const VISITORS_REFUSAL = `This chat answers visitors, and reads the workspace's ordinary files alone: no hidden file or folder, and nothing outside the workspace.`;

// What a turn a visitor drives may read where its role names no folder: everything at the workspace's root that is not hidden,
// as folders, so a search of the whole workspace, which would cover the hidden ones, is told which to search instead.
const withOpenFolders = async (scope: RoleScope): Promise<RoleScope> => {
    if (scope.visitors !== true || scope.fence !== undefined) {
        return scope;
    }
    // a root that cannot be listed opens nothing
    const names = await readdir(onDisk(scope, scope.cwd)).catch((): string[] => []);
    return { ...scope, fence: names.filter((name) => !isHidden(name)).toSorted() };
};

// What the fence leaves open and a visitor's turn does not get: the rest of the machine, but for what the runtime or the
// daemon kept for this very turn, and a hidden path inside its folders.
const visitorsRefusal = (scope: RoleScope, look: CopyLook, path: string, place: Place | Copy | "unjudged"): string | undefined => {
    if (scope.visitors !== true) {
        return undefined;
    }
    if (place === "unjudged") {
        return copyAt(copiesOf(scope), resolve(path), look) === "own" ? undefined : `${path}: ${VISITORS_REFUSAL}`;
    }
    if ("copy" in place) {
        return undefined;
    }
    return isHidden(place.spelled) || isHidden(place.landed) ? `${place.spelled}: ${VISITORS_REFUSAL}` : undefined;
};

/**
 * The fence's answer for one call, whatever runtime made it: the refusal sentence when a file tool points at a path the
 * role may not touch, else undefined. One function for the Claude Code hook below and for every other runtime's gate
 * (runtimes/daemon-tools/policy-gate.ts), so a role's folders bind the same way on every loop. A path is judged from the
 * folder the call runs in and by where it lands once its links are followed: inside the workspace, or in a place that holds
 * it again.
 */
export const scopeRefusal = async (held: RoleScope, call: FileCall): Promise<string | undefined> => {
    if (!FENCED_TOOLS.includes(call.tool)) {
        return undefined;
    }
    const scope = await withOpenFolders(held);
    const from = call.cwd !== undefined && isAbsolute(call.cwd) ? call.cwd : (scope.start ?? scope.cwd);
    for (const path of pathsOf(call)) {
        if (scope.fence === undefined) {
            const refused = sandboxRefusal(scope, call.tool, path);
            if (refused !== undefined) {
                return refused;
            }
            continue;
        }
        for (const reading of readingsOf(path, from)) {
            const look = { search: SEARCH_TOOLS.has(call.tool), session: call.session };
            const place = await placeOf(scope, look, reading);
            const refused = visitorsRefusal(scope, look, reading, place) ?? (place === "unjudged" ? undefined : await placeRefusal(scope, call.tool, place));
            if (refused !== undefined) {
                return refused;
            }
        }
    }
    return undefined;
};

// The refusal of one file, asked by its absolute path.
export type FileRefusal = (path: string) => Promise<string | undefined>;

/**
 * The fence for a tool of the daemon's own that is handed a file's path (a page shown from a file, a picture drawn after
 * another): the refusal the runtime's Read or Write of that file would get. Absent where no folders bound the turn.
 */
export const fileRefusalOf = (scope: RoleScope | undefined, tool: "Read" | "Write"): FileRefusal | undefined =>
    scope === undefined || (scope.fence === undefined && scope.visitors !== true) ? undefined : (path) => scopeRefusal(scope, { tool, input: {}, paths: [path] });

export const roleScopeHooks = (scope: RoleScope): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
    PreToolUse: [
        {
            matcher: FENCED_TOOLS.join("|"),
            hooks: [
                async (input) => {
                    if (input.hook_event_name !== "PreToolUse") {
                        return {};
                    }
                    const reason = await scopeRefusal(scope, {
                        tool: input.tool_name,
                        input: input.tool_input,
                        cwd: input.cwd,
                        session: input.session_id,
                    });
                    return reason === undefined
                        ? {}
                        : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
                },
            ],
        },
    ],
});
