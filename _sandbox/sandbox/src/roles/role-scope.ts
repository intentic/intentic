import { readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { type Fence, fenceAllows, fenceReaches, isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { z } from "zod";
import { EDIT_TOOL_NAMES, editedPath } from "../rules/edit-tools.js";
import { DEPENDENCY_DIRS, inWorktree, MAIN_MOUNT, type WorktreeMapping } from "../workload/worktree-paths.js";
import type { TurnRole } from "./roles.js";

// Enforces a turn's fence and its `sandbox` scope as a PreToolUse hook, the point a path is a fact, not an
// intention; it doesn't stop a shell, which computes its own paths (that's what `shell` gates). Hooks fire under
// bypassPermissions, the only layer left for an unattended turn. Only paths inside the workspace are judged.
//
// 2026-12-29: until then a path was judged by its text, read from the workspace's root, and a search with no path not at
// all, so a role kept to one folder read the others: by `../finance` from the folder it started in, through a link, and
// with one Grep that named no path.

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
    // The turn's resolved fence: the role's own folders already narrowed by the one its starter holds. Undefined is the
    // whole workspace; an EMPTY list is a real fence that admits nothing, which is why this is not a plain array.
    readonly fence: Fence;
    // Whether this role may change the sandbox's own configuration and its public outbox.
    readonly sandbox: boolean;
}

// Scope a role asks for; undefined when it asks for nothing, so an unconfigured workspace pays for no hook.
// A conversation a fenced person opened is bounded here even when its role names no folder at all.
export const roleScopeOf = (role: TurnRole, cwd: string, place: Pick<RoleScope, "start" | "root" | "checkout"> = {}): RoleScope | undefined => {
    if (role.fence === undefined && role.powers.sandbox) {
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

// Another name for any folder of the machine, by a process's own root or working folder: no folder of the role's needs it.
const PROCESS_FOLDER = /^\/proc\/.+\/(?:root|cwd)(?:\/|$)/u;

// What one reading of a path comes to: `spelled` and `landed` are workspace-relative, "" being the whole workspace.
interface Place {
    readonly spelled: string;
    readonly landed: string;
}

// The place a path names, "unjudged" outside the workspace. A path spelled outside it is not followed: the links from there
// are the daemon's own (a session's saved output, a skill's folder), and what they show is not this setting's question.
const placeOf = async (scope: RoleScope, tool: string, path: string): Promise<Place | "unjudged"> => {
    const whole = { spelled: "", landed: "" };
    const folded = resolve(path);
    if (PROCESS_FOLDER.test(folded)) {
        return whole;
    }
    const spelled = workspaceRelative(scope, folded);
    const end = spelled === undefined ? folded : await landing(scope, path);
    if (end === undefined) {
        return whole;
    }
    const landed = workspaceRelative(scope, end);
    if (landed !== undefined) {
        return { spelled: spelled ?? landed, landed };
    }
    // A search from above the workspace covers it.
    return SEARCH_TOOLS.has(tool) && namesOf(scope).some((name) => isInside(end, name)) ? whole : "unjudged";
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

const placeRefusal = async (scope: RoleScope, tool: string, place: Place): Promise<string | undefined> => {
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

/**
 * The fence's answer for one call, whatever runtime made it: the refusal sentence when a file tool points at a path the
 * role may not touch, else undefined. One function for the Claude Code hook below and for every other runtime's gate
 * (runtimes/daemon-tools/policy-gate.ts), so a role's folders bind the same way on every loop. Only paths inside the
 * workspace are judged, each from the folder the call runs in and by where it lands once its links are followed.
 */
export const scopeRefusal = async (scope: RoleScope, call: FileCall): Promise<string | undefined> => {
    if (!FENCED_TOOLS.includes(call.tool)) {
        return undefined;
    }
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
            const place = await placeOf(scope, call.tool, reading);
            const refused = place === "unjudged" ? undefined : await placeRefusal(scope, call.tool, place);
            if (refused !== undefined) {
                return refused;
            }
        }
    }
    return undefined;
};

export const roleScopeHooks = (scope: RoleScope): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
    PreToolUse: [
        {
            matcher: FENCED_TOOLS.join("|"),
            hooks: [
                async (input) => {
                    if (input.hook_event_name !== "PreToolUse") {
                        return {};
                    }
                    const reason = await scopeRefusal(scope, { tool: input.tool_name, input: input.tool_input, cwd: input.cwd });
                    return reason === undefined
                        ? {}
                        : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
                },
            ],
        },
    ],
});
