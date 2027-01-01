import { execFile, spawn } from "node:child_process";
import { lstat, mkdir, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { errorMessage, isMissing } from "@intentic/base/errors";
import { type ProcessIdentity, sameProcess } from "@intentic/base/proc-stat";
import { sessionsDir } from "../../sessions/session-store.js";
import { MIRRORED_DIRS } from "@intentic/constants/mirror-roots";
import { type Fence, fenceAllows, fenceReaches, foldPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { walkDirs } from "../../workspace/layout/dir-walk.js";
import { placedCommit } from "../../git/gitlinks/placed-submodule.js";
import { repositoryOf } from "../../store/git/git-dir.js";
import type { Logger } from "pino";
import type { JailAccess } from "../../agent/tools/jobs/jailed/jail-access.js";
import { promisify } from "node:util";
import { detachedStamp } from "../../seams/workload-stamp.js";
import { DEPENDENCY_DIRS, PACKAGE_STORE } from "../../workload/worktree-paths.js";
import { gitPointersIn, type SandboxLayout, sandboxAvailable, startSandboxAnchor, type WholeJail } from "./turn-sandbox.js";
import { ownLayers, withLayerRepair } from "./layers/layer-repair.js";
import { currentBoot, oneMountAtATime, OVERLAY_FS_NAME, overlayOptions, prepareLayer, probeOverlay } from "./layers/overlay-layers.js";
import { fstabOf, type MountEntry } from "../../system/fstab.js";
import { layerDirOf, mirrorEntry, mountPointsOf, mountTable, SHELF, siblingTargets } from "./mount-table.js";
import { holdView, type Uncover } from "./siblings/live-views.js";
import { checkedOut, siblingsShown } from "./siblings/sibling-repos.js";
import { forgetNamespaceEntry, type NamespaceEntryReference, nsenterArgv, registerMountEntry } from "../../workload/namespace-entry.js";
import {
    type NamespaceHolder,
    namespaceHolderLifetime,
    namespaceHolderReady,
    type NamespaceSetupError,
    type ReadinessOptions,
    withSetupRetry,
} from "../../workload/namespace-holder.js";
import { opt } from "../../opt.js";
import type { Readable } from "node:stream";
import { signalGroup } from "../../workload/process-group.js";

// An isolated turn's own view of /work: without this, an absolute path (a memory, an AGENTS.md, a message) named the
// shared tree directly, bypassing `land` and losing attribution. A mount namespace makes the worktree BE /work; shared
// state and dependency mirrors are bound back in, everything else is private and dies with the turn.

const execFileAsync = promisify(execFile);

// Whether this kernel mounts an overlay `volatile` (Linux 5.10+), asked once a daemon life in a throwaway namespace.
let volatileProbe: Promise<boolean> | undefined;
export const overlayVolatileAvailable = (scratchRoot: string): Promise<boolean> => {
    volatileProbe ??= probeOverlay(join(scratchRoot, ".volatile-probe"), ({ lower, upper, work, merged }) =>
        execFileAsync("unshare", ["--mount", "--propagation", "private", "mount", "-t", "overlay", OVERLAY_FS_NAME, "-o", `${overlayOptions(lower, upper, work)},volatile`, merged], {
            timeout: 5_000,
        }),
    );
    return volatileProbe;
};

export { MAIN_MOUNT, PACKAGE_STORE } from "../../workload/worktree-paths.js";

// Deps and build output a checkout can't carry (MIRRORED_DIRS); caches excluded, a stale tsbuildinfo would falsely
// agree with the mirror. Each name is a live overlay's lowerdir: empty it, never replace it.

// Same depth bound as the symlink mirroring this replaces; the main checkout's orphan sweep looks as deep
// (build-outputs/orphaned-outputs.ts), since nothing deeper is ever mirrored.
export const MAX_LINK_DEPTH = 3;

// What a fenced conversation's sandbox needs beyond the shared plan (turn-sandbox.ts builds it). Every piece is derived
// from the fence itself, never from what the checkout happens to hold: the sparse checkout (worktree-cone.ts) is what
// keeps the rest off disk, and the sandbox is what keeps it out of reach when the checkout holds more than it should.
export interface FencedPlacement {
    // The fence, as workspace-relative folders: what decides which mirrors and which of the shelf the sandbox carries.
    readonly folders: readonly string[];
    // Directories the checkout holds that the fence neither admits nor leads to (hiddenIn), each covered by an empty
    // layer: untracked work left in a folder its scope since dropped, or a checkout that failed to narrow.
    readonly hidden: readonly string[];
    // This conversation's own runtime session store, bound over the shared one: transcripts, plans and backups it
    // writes must not land where another conversation's turn can read them, nor read what another wrote.
    readonly sessions: string;
    // Worktree-relative directories holding a repository's `.git` pointer ("" is the root): each is masked, since the
    // repository behind it holds every folder's history, not just the fence's.
    readonly gitPointers: readonly string[];
    // Set for the whole-workspace jail private conversations put every turn in (turn-sandbox.ts WholeJail): no folder
    // narrowed, covered or masked, only the history volume and other conversations' runtime state kept out.
    readonly whole?: WholeJail;
}

export interface IsolationPlan {
    // The conversation's root-repo worktree; what /work becomes.
    readonly worktree: string;
    // The real workspace root, bound aside at MAIN_MOUNT.
    readonly root: string;
    // Root-relative dirs mirrored from the main checkout; shallowest-first so a parent can't shadow a child.
    readonly mirrors: readonly string[];
    // Where this conversation's overlay layers live, outside the worktree so installs don't show in `git status`.
    readonly overlays: string;
    // Repositories the conversation has no checkout of (siblings/sibling-repos.ts), shown read-only from the main one, each
    // with the git directory covered beside it. Shrinks as a running turn is given a checkout of one (uncoverIn).
    readonly siblings?: ReadonlyMap<string, string | undefined>;
    // Absent for a conversation that may see the whole workspace, which needs none of it.
    readonly fence: FencedPlacement | undefined;
}

// One path derivation shared by the daemon (which creates and reclaims these) and the plan, so there is no second
// convention to drift from this one.
export const overlaysRoot = (historyRoot: string): string => join(historyRoot, "overlays");
export const overlaysDir = (historyRoot: string, id: string): string => join(overlaysRoot(historyRoot), id);

// Wrapping the agent directly fails: its Bash tool forks tmux panes off the daemon's long-lived server, keeping the
// daemon's mounts. One anchor builds the namespace once; the agent and every pane join it by pid. Its mount table is
// mount-table.ts.

// One stdout line to signal readiness, then a no-op process to keep the namespace inhabited; `exec`, so the sleep is
// the anchor's own pid.
export const ANCHOR_READY = "isolation-ready";
const ANCHOR_TRAILER = `echo ${ANCHOR_READY}\nexec sleep infinity`;

// The holder's whole script: the namespace made private before anything is mounted (or an isolated turn would rewrite
// the daemon's own /work), then the table, which `-v` reports one line per mount as it goes: the progress its readiness
// reads (namespace-holder.ts). A file, not lines of the script: the script is one argument, which Linux caps at 128 KiB,
// and a mkdir and a mount per mirror had reached 86 KiB.
export const isolationScript = (fstab: string, trailer: string = ANCHOR_TRAILER): string =>
    ["set -e", "mount --make-rprivate /", `mount -a --fstab ${shellQuote(fstab)} -v`, trailer].join("\n");

const isDirectory = (path: string): Promise<boolean> =>
    stat(path).then(
        (entry) => entry.isDirectory(),
        // absent is the answer: the main checkout has no shelf or store to bring back.
        () => false,
    );

// What a mount-only holder needs on disk before it starts: every mount point, every layer ready to mount, and the table
// written where the holder reads it. `release` removes the table once the holder has read it, or failed to.
export interface MountView {
    readonly fstab: string;
    readonly mounts: number;
    // Layers thrown away because an earlier boot last mounted them volatile (prepareLayer).
    readonly discarded: number;
    readonly release: () => Promise<void>;
}

// The table written where a process entering the namespace reads it, and its removal once it has.
const writeTable = async (plan: IsolationPlan, table: readonly MountEntry[]): Promise<Pick<MountView, "fstab" | "release">> => {
    const dir = join(plan.overlays, ".mounts");
    await mkdir(dir, { recursive: true });
    const fstab = join(dir, `${String(process.pid)}-${randomBytes(4).toString("hex")}.fstab`);
    await writeFile(fstab, fstabOf(table), { mode: 0o600 });
    return {
        fstab,
        // a table left behind is a small file no later holder reads.
        release: () => rm(fstab, { force: true }).catch(() => undefined),
    };
};
export const prepareMountView = async (plan: IsolationPlan, options: { readonly volatile?: boolean } = {}): Promise<MountView> => {
    const [shelf, store, volatile, boot] = await Promise.all([
        isDirectory(join(plan.root, SHELF)),
        isDirectory(join(plan.root, PACKAGE_STORE)),
        options.volatile ?? overlayVolatileAvailable(dirname(plan.overlays)),
        currentBoot(),
    ]);
    const facts = { shelf, store, volatile };
    const table = mountTable(plan, facts);
    await Promise.all(mountPointsOf(plan, facts).map((dir) => mkdir(dir, { recursive: true })));
    const layers = await Promise.all(plan.mirrors.map((rel) => prepareLayer(layerDirOf(plan, rel), volatile ? boot : undefined)));
    return { ...(await writeTable(plan, table)), mounts: table.length, discarded: layers.filter((layer) => layer === "discarded").length };
};

// How a process enters an anchor's namespace lives with the rest of process launching, so a runtime can start one
// there without importing this module (workload/namespace-entry.ts); named here too, where its callers look.
export { namespaceTargetOf, nsenterArgv, nsenterPrefix } from "../../workload/namespace-entry.js";

// A tmux client with no server forks one, keeping its mounts for life; inside a turn's namespace every future pane
// would inherit that worktree forever. The daemon hands its own namespace to the wrapper instead.
export const TMUX_NS_ENV = "INTENTIC_TMUX_NS";
export const daemonMountNs = `/proc/${process.pid}/ns/mnt`;

// The same namespace by a process that outlives the daemon, for an agent that does (agent/run/held): the container's
// first process is in the daemon's own, or, started some other way, there is no such name and nothing is held.
export const lastingMountNs = async (): Promise<string | undefined> => {
    const first = "/proc/1/ns/mnt";
    const [own, other] = await Promise.all([daemonMountNs, first].map((path) => readlink(path).catch(() => undefined)));
    return own !== undefined && own === other ? first : undefined;
};

// Three probes: unshare/mount need CAP_SYS_ADMIN, overlayfs is its own kernel gate needing the history volume, and
// nsenter --wdns needs util-linux 2.38+. Missing any degrades instead of failing turns one at a time.
const isolationAvailable = (historyRoot: string): Promise<boolean> =>
    probeOverlay(join(historyRoot, ".isolation-probe"), async ({ lower, upper, work, merged }) => {
        await execFileAsync("unshare", ["--mount", "--propagation", "private", "mount", "-t", "overlay", OVERLAY_FS_NAME, "-o", overlayOptions(lower, upper, work), merged], {
            timeout: 5_000,
        });
        // Against the daemon's own namespace; `true` just needs `--wdns` to be accepted, which is the whole question.
        await execFileAsync("nsenter", [`--mount=${daemonMountNs}`, `--wdns=/`, "--", "true"], { timeout: 5_000 });
    });

// A mirror is only correct where the worktree has nothing of its own; mounting a tracked `dist` over it would hide
// files the branch exists to change. Empty or absent means nothing of its own; anything else is hands off.
const mirrorable = async (path: string): Promise<boolean> => {
    // Unreadable is hands off too, rather than a throw that would fail the whole isolation.
    const entry = await lstat(path).catch((error) => (isMissing(error) ? undefined : null));
    if (entry === null) {
        return false;
    }
    if (entry === undefined || entry.isSymbolicLink()) {
        return true;
    }
    return entry.isDirectory() && (await readdir(path)).length === 0;
};

// Whether the worktree holds its own checkout of the nested repo at `rel`. One it does not carry is a hole in its root
// checkout, and a clone the agent made there is another repository: a mount in either is a directory the turn can
// neither remove nor clone over, holding installs for source that is not there.
const carriesNested = async (main: string, worktree: string, rel: string): Promise<boolean> => {
    const own = await repositoryOf(join(worktree, rel));
    // A submodule put there from main's at the same path is a repository of its own (lifecycle/submodules.ts).
    return own !== undefined && (own === (await repositoryOf(join(main, rel))) || (await placedCommit(join(worktree, rel))) !== undefined);
};

// Whether the checkout carries the folder at `rel` as its own: it is there and holds something besides mirror points. A
// mount point is an empty directory made parents and all (prepareMountView), and the symlink form is a link, so a folder
// holding only those is what an earlier mirror conjured, not a package on the branch. The main checkout keeps the
// installs and builds of packages since removed (git deletes the tracked files and leaves the ignored ones); mirrored
// into a checkout without the package, each became a ghost directory there the turn could neither use nor remove.
export const carries = async (worktree: string, rel: string): Promise<boolean> => {
    // absent, or unreadable, is not carried: no mirror goes in, the same hands-off as `mirrorable`.
    const entries = await readdir(join(worktree, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        if (!MIRRORED_DIRS.has(entry.name) || !(await mirrorable(join(worktree, rel, entry.name)))) {
            return true;
        }
    }
    return false;
};

// One discovery shared by overlays and symlinks, so a dir mirrored by one form and not the other never means different
// files. `intoNestedRepos` differs: the plan wants the dirs of every repo the worktree carries, the symlink mirror stops
// at a nested `.git`. Only folders the checkout carries are looked in, fenced or not (`carries`): a mirror is never a
// reason to conjure a folder the checkout does not have.
export const mirroredDirs = async (main: string, worktree: string, { intoNestedRepos }: { readonly intoNestedRepos: boolean }): Promise<string[]> => {
    const found: string[] = [];
    await walkDirs(main, { maxDepth: MAX_LINK_DEPTH }, async (dir, entries, subdirs) => {
        const nested = dir.rel !== "" && entries.some((entry) => entry.name === ".git");
        if (nested && !(intoNestedRepos && (await carriesNested(main, worktree, dir.rel)))) {
            return [];
        }
        if (dir.rel !== "" && !(await carries(worktree, dir.rel))) {
            return [];
        }
        await Promise.all(
            entries
                .filter((entry) => entry.isDirectory() && MIRRORED_DIRS.has(entry.name))
                .map(async (entry) => {
                    const mirror = dir.rel === "" ? entry.name : `${dir.rel}/${entry.name}`;
                    if (await mirrorable(join(worktree, mirror))) {
                        found.push(mirror);
                    }
                }),
        );
        // A mirror's own contents are never mirror points; walking an installed tree would cost thousands of readdirs.
        return subdirs.filter((subdir) => !MIRRORED_DIRS.has(subdir.name));
    });
    // Shallowest first, so a parent is never mounted after a child already sits inside it.
    return found.toSorted((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
};

// The mapping (`plan`, always present) and whether it's enforced (`anchor`, only when the namespace could be built).
// Carried together so 'isolated but unenforced' is a state the code can see, not one it infers.
export interface TurnPlacement {
    readonly plan: IsolationPlan;
    readonly anchor?: IsolationAnchor;
    // What the conversation could reach as a jail was made for this turn, which a background job left in it is held to
    // (agent/tools/jobs/jailed/). Absent outside a jail, and where it could not be read.
    readonly access?: JailAccess;
}

export interface IsolationAnchor {
    // The pid holding the namespace open; what every entrant joins via nsenter.
    readonly pid: number;
    // Every real factory carries the issued generation. Optional only for root-mode legacy descriptors and test seams;
    // this interface is placement plumbing, not authority to admit an unprivileged turn.
    readonly namespace?: NamespaceEntryReference;
    // The workspace root as the namespace sees it; where entrants start.
    readonly cwd: string;
    // What was mounted; every daemon-side reader needs it to translate an agent's paths back.
    readonly plan: IsolationPlan;
    // A fenced turn's sandbox (turn-sandbox.ts): its own temp dir, tmux socket and terminal logs, which the turn's env
    // and the Bash tool's rewrite must point at. Absent for an unfenced turn's plain mount namespace.
    readonly sandbox?: SandboxLayout;
    // An unprivileged agent domain's own directories (domain-anchor.ts). Absent for a root-mode anchor.
    readonly domain?: DomainLayout;
    // Drops the anchor; anything still running inside keeps the namespace alive until it exits.
    readonly dispose: () => void;
}

// What an agent domain adds to its anchor (domain-anchor.ts). `dir` is the conversation's run directory and `tmp` the
// domain's /tmp inside it, both at the same path inside the domain and out; the pane door is the daemon's socket a
// domain's tmux-run asks to open its panes (terminal/pane-door.ts), seen inside at PANE_DOOR_PATH.
export interface DomainLayout {
    readonly dir: string;
    readonly tmp: string;
    readonly door: string;
}

// Whether a placement is a worktree of the conversation's own rather than the main tree. Every turn of a sandbox in
// unprivileged mode has a placement, a main-tree turn's being the workspace itself (domain-anchor.ts), so having one no
// longer says a turn is isolated: what runs only for an isolated turn asks this.
export const ownWorktree = (isolation: TurnPlacement | undefined): isolation is TurnPlacement =>
    isolation !== undefined && isolation.plan.worktree !== isolation.plan.root;

// Where the daemon hands an anchored turn files it must read at the same path (the Bash tool's command files, the MCP
// config, background job dirs): a fenced sandbox's own temp dir, an agent domain's, else the daemon's own.
export const handoffDirOf = (anchor: IsolationAnchor | undefined): string | undefined => anchor?.sandbox?.tmp ?? anchor?.domain?.tmp;

// Every folder made for this turn alone that it is pointed at files in: the one above, and a fenced sandbox's own logs,
// where what its commands printed is kept whole (turn-sandbox.ts sandboxEnv).
export const handedDirsOf = (anchor: IsolationAnchor | undefined): string[] =>
    [handoffDirOf(anchor), anchor?.sandbox === undefined ? undefined : dirname(anchor.sandbox.terminalLogs)].filter((dir) => dir !== undefined);

// Resolves only once the mounts are actually up, so no caller can hand work to a half-built namespace. Rejects rather
// than degrading: the capability was already probed, so a failure here is a real fault.
// A fenced plan gets a sandbox instead (turn-sandbox.ts): a mount namespace its own root process could rearrange is no
// fence for a conversation whose person holds only some of the workspace.
export interface AnchorOptions {
    // Told when the first attempt did not answer in time and a second is about to start (withSetupRetry).
    readonly onRetry?: (error: NamespaceSetupError) => void;
    // Told when the holder refused a mount and `layers` of the conversation's own were set aside for one more attempt.
    readonly onRepair?: (layers: number, error: NamespaceSetupError) => void;
    readonly retryDelayMs?: number;
    // For a look at the conversation's world rather than a turn of it (a watch's check): a refused overlay fails the start
    // instead of costing the conversation its installs, and its view is not filed as the running turn's (live-views.ts),
    // which a turn opening meanwhile would take for its own.
    readonly look?: boolean;
}

export const startAnchor = async (plan: IsolationPlan, options: AnchorOptions = {}): Promise<IsolationAnchor> => {
    const fence = plan.fence;
    const start = (): Promise<IsolationAnchor> =>
        withSetupRetry(() => (fence === undefined ? startMountAnchor(plan, { ...opt("look", options.look) }) : startSandboxAnchor({ ...plan, fence })), {
            ...opt("onRetry", options.onRetry),
            ...opt("delayMs", options.retryDelayMs),
        });
    const settled = options.look === true ? start : () => withLayerRepair(plan, start, options.onRepair);
    return ownLayers(plan).length === 0 ? settled() : oneMountAtATime(plan.overlays, settled);
};

type MountAnchorProcess = NamespaceHolder & {
    readonly stdout: Readable;
    readonly stderr: Readable;
    readonly unref: () => void;
    readonly kill: (signal: NodeJS.Signals) => boolean;
    // Injected with the process so fake PIDs never reach a real signal. Only failed setup uses the whole owned group.
    readonly stopSetup: () => void;
};
const spawnMountAnchor = (_plan: IsolationPlan, view: Pick<MountView, "fstab">): MountAnchorProcess => {
    const child = spawn("unshare", ["--mount", "--propagation", "private", "sh", "-c", isolationScript(view.fstab)], {
        // Stamped, since its own group puts it out of netd's reach when the daemon dies: the next boot ends it
        // (system/boot/generation-sweep.ts), which no turn needs once the daemon that ran it is gone.
        env: { ...process.env, ...detachedStamp("isolation-anchor") },
        stdio: ["ignore", "pipe", "pipe"],
        // Own setup group. Successful disposal kills only the anchor, not independently running panes.
        detached: true,
    });
    return Object.assign(child, { stopSetup: (): void => {
        if (child.pid !== undefined) { signalGroup(child.pid, "SIGKILL"); }
    } });
};

// The seams of the mount-only factory: the holder process, the disk it needs first, its cleanup warnings and its
// readiness clock, each replaced by a fake-data lifecycle test; and what the start is for.
export interface MountAnchorSeams {
    readonly start?: (plan: IsolationPlan, view: Pick<MountView, "fstab">) => MountAnchorProcess;
    readonly prepare?: (plan: IsolationPlan) => Promise<Pick<MountView, "fstab" | "release">>;
    readonly warn?: (error: Error) => void;
    readonly readiness?: ReadinessOptions;
    // Not a turn's (AnchorOptions.look).
    readonly look?: boolean;
}

// The real mount-only factory. A fenced plan cannot take this door.
export const startMountAnchor = async (plan: IsolationPlan, seams: MountAnchorSeams = {}): Promise<IsolationAnchor> => {
    if (plan.fence !== undefined) { throw new Error("a fenced turn requires its sandbox, not a mount-only anchor"); }
    const warn = seams.warn ?? ((error: Error) => { process.emitWarning(`turn isolation cleanup failed: ${error.message}`); });
    const view = await (seams.prepare ?? prepareMountView)(plan);
    try {
        return await holdMountAnchor(plan, (seams.start ?? spawnMountAnchor)(plan, view), warn, seams.readiness, seams.look === true);
    } finally {
        // Read by `mount -a` before the holder said anything; the namespace never reads it again.
        await view.release();
    }
};

// Shows a running turn the checkouts its siblings were given since its namespace was mounted: the read-only covers
// come off, and the new checkout's installs and builds are mirrored in as the next turn's plan would mirror them.
// One at a time per view. The plan is the turn's own, made for it alone (planFor), and is brought along in place,
// since everything that maps one of the turn's paths holds that same object.
const uncoverIn = (plan: IsolationPlan, namespace: NamespaceEntryReference): Uncover => {
    const enter = async (command: string, args: readonly string[]): Promise<void> => {
        const entry = nsenterArgv(namespace, "/", command, args);
        await execFileAsync(entry.command, entry.args, { timeout: 30_000 });
    };
    // SAFETY: planFor builds `siblings` for this one plan; readonly is what every reader of it is held to.
    const siblings = (plan.siblings ?? new Map()) as Map<string, string | undefined>;
    // SAFETY: planFor builds `mirrors` as a fresh mutable array for this one plan; readonly is for external readers.
    const mirrors = plan.mirrors as string[];
    const mirrorIn = async (repos: readonly string[]): Promise<void> => {
        const [found, volatile, boot] = await Promise.all([
            mirroredDirs(plan.root, plan.worktree, { intoNestedRepos: true }),
            overlayVolatileAvailable(dirname(plan.overlays)),
            currentBoot(),
        ]);
        const due = found.filter((rel) => repos.some((repo) => rel.startsWith(`${repo}/`)));
        if (due.length === 0) {
            return;
        }
        await Promise.all(due.flatMap((rel) => [mkdir(join(plan.worktree, rel), { recursive: true }), prepareLayer(layerDirOf(plan, rel), volatile ? boot : undefined)]));
        const table = await writeTable(plan, due.map((rel) => mirrorEntry(plan, rel, volatile)));
        try {
            await enter("mount", ["-a", "--fstab", table.fstab]);
        } finally {
            await table.release();
        }
        mirrors.push(...due);
    };
    let last: Promise<void> = Promise.resolve();
    const uncover = async (repos: readonly string[]): Promise<void> => {
        const due = repos.filter((repo) => siblings.has(repo));
        if (due.length === 0) {
            return;
        }
        await enter("umount", ["--lazy", ...due.flatMap((repo) => siblingTargets(plan, repo, siblings.get(repo)))]);
        for (const repo of due) {
            siblings.delete(repo);
        }
        // The checkout is the turn's to write by now; without its mirrors it only lacks installs until the next turn.
        await mirrorIn(due).catch((error) => {
            process.emitWarning(`turn isolation: ${due.join(", ")} joined a running turn without its installs: ${errorMessage(error)}`);
        });
    };
    return (repos) => {
        // an earlier uncover's failure was its own caller's to hear.
        last = last.catch(() => undefined).then(() => uncover(repos));
        return last;
    };
};

const holdMountAnchor = async (
    plan: IsolationPlan,
    child: MountAnchorProcess,
    warn: (error: Error) => void,
    readiness: ReadinessOptions | undefined,
    look: boolean,
): Promise<IsolationAnchor> => {
    let admitted = false;
    let releaseView: (() => void) | undefined;
    const lifetime = namespaceHolderLifetime(child, () => {
        releaseView?.();
        try {
            if (admitted) { child.kill("SIGKILL"); } else { child.stopSetup(); }
        } catch (error) {
            // An owned-group signal refusal is reported, not thrown out of an exit/error EventEmitter listener.
            // The independent readiness listener must still settle the setup refusal.
            warn(error instanceof Error ? error : new Error(String(error)));
        } finally {
            if (!admitted) { child.stdout.destroy(); child.stderr.destroy(); }
        }
    });
    try {
        if (child.pid === undefined) { throw new Error("turn isolation: could not spawn the namespace anchor"); }
        const pid = await namespaceHolderReady(child, ANCHOR_READY, undefined, readiness);
        const namespace = lifetime.register(() => registerMountEntry(pid));
        // The turn's own streams must not keep the daemon's event loop alive after it ends.
        child.unref();
        child.stdout.destroy();
        child.stderr.destroy();
        admitted = true;
        if (!look) {
            const uncover = uncoverIn(plan, namespace);
            releaseView = holdView(plan.worktree, uncover);
            // One checked out between the plan and now, which nobody could show this view.
            await uncover(await checkedOut(plan.worktree, [...(plan.siblings?.keys() ?? [])]));
        }
        return { pid, namespace, cwd: plan.root, plan, dispose: lifetime.end };
    } catch (error) {
        lifetime.end();
        throw error;
    }
};

/**
 * The anchor an earlier daemon started for a turn whose agent outlived it (agent/run/held), taken for the turn's own: its
 * view is what it was, and everything here that maps or enters it reads the same plan.
 */
export const adoptMountAnchor = (plan: IsolationPlan, holder: ProcessIdentity): IsolationAnchor => {
    const namespace = registerMountEntry(holder.pid);
    const releaseView = holdView(plan.worktree, uncoverIn(plan, namespace));
    let over = false;
    return {
        pid: holder.pid,
        namespace,
        cwd: plan.root,
        plan,
        dispose: () => {
            if (over) {
                return;
            }
            over = true;
            forgetNamespaceEntry(namespace);
            releaseView();
            if (sameProcess(holder)) {
                process.kill(holder.pid, "SIGKILL");
            }
        },
    };
};

// Whether the main checkout's copy of a mirror may stand in a fenced checkout, decided by the fence. Where the checkout
// lacks the parent folder, discovery never offered the mirror (mirroredDirs). A dependency tree goes in from above the
// fence's folders too (DEPENDENCY_DIRS). Every other mirror is build output, a folder's own work in another form, so it
// goes in only where the fence admits it: a fence on `project/support` keeps the `project` directory on the way down, and
// `project/dist` is built from every sibling the fence leaves out.
export const mirrorAdmitted = (fence: readonly string[], rel: string): boolean => {
    const parent = dirname(rel) === "." ? "" : dirname(rel);
    return DEPENDENCY_DIRS.has(basename(rel)) ? parent === "" || fenceReaches(fence, parent) : fenceAllows(fence, rel);
};

/**
 * Every directory in a checkout that the fence neither admits nor leads to, workspace-relative, found by walking down only
 * the paths that lead to the fence's folders (so it costs a readdir per level of the fence, not a walk of the tree). A
 * sparse checkout leaves none where it narrowed cleanly; what this finds is what it left or never could. Files on the way
 * down are not listed: cone mode keeps an ancestor's own files by design (worktree-cone.ts), and a link resolves inside
 * the sandbox, where whatever it names is equally covered.
 */
export const hiddenIn = async (worktree: string, fence: readonly string[]): Promise<string[]> => {
    const hidden: string[] = [];
    const visit = async (rel: string): Promise<void> => {
        // A folder gone since the walk began holds nothing to cover; one that cannot be read might, so the plan fails
        // and the turn is refused rather than run with part of the checkout left uncovered.
        const entries = await readdir(join(worktree, rel), { withFileTypes: true }).catch((error) => {
            if (isMissing(error)) {
                return [];
            }
            throw error;
        });
        for (const entry of entries) {
            if (!entry.isDirectory()) {
                continue;
            }
            const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (fenceAllows(fence, path)) {
                continue;
            }
            if (fenceReaches(fence, path)) {
                await visit(path);
            } else {
                hidden.push(path);
            }
        }
    };
    await visit("");
    return hidden.toSorted();
};

export interface TurnIsolation {
    // The layout mapping, always answered regardless of what this container can enforce; applying it is the caller's
    // choice. Once returned `undefined` instead, collapsing 'no mapping' and 'unenforced' into one silent nothing.
    // `fence` is the folders the conversation was started with, absent for one started by someone holding the whole
    // workspace; the sandbox its plan describes is built from it, whatever the checkout was cut to.
    readonly planFor: (worktree: string, fence: Fence) => Promise<IsolationPlan>;
    // Whether the namespace can be built; decides mount points vs symlinks, and which enforcement layer a turn uses.
    readonly available: () => Promise<boolean>;
    // Whether a fenced turn's sandbox can be built (turn-sandbox.ts). Without it a fenced turn is refused.
    readonly sandboxAvailable: () => Promise<boolean>;
}

export interface TurnIsolationOptions {
    readonly root: string;
    readonly historyRoot: string;
    readonly logger: Logger;
    // How long a sandbox that could not be built is taken as still so (askedUntilYes).
    readonly reaskMs?: number;
}

const REASK_MS = 30_000;

/**
 * `ask` with its yes kept for the daemon's life, since what this container can build it goes on being able to. A no can be
 * the moment's instead: the probe has seconds to answer in, and a machine busy starting everything at once may not give
 * them. Kept as the yes is, one such no refused every turn until a restart (2026-12-28: a sandbox whose turns had all run
 * the day before), so it is asked again by the first turn that wants it once it is `reaskMs` old.
 */
export const askedUntilYes = (ask: () => Promise<boolean>, reaskMs = REASK_MS): (() => Promise<boolean>) => {
    let held: { readonly answer: Promise<boolean>; refusedAt?: number } | undefined;
    return () => {
        if (held === undefined || (held.refusedAt !== undefined && Date.now() - held.refusedAt >= reaskMs)) {
            const asked: NonNullable<typeof held> = { answer: ask() };
            held = asked;
            void asked.answer.then((ok) => {
                if (!ok) {
                    asked.refusedAt = Date.now();
                }
            });
        }
        return held.answer;
    };
};

export const createTurnIsolation = (options: TurnIsolationOptions): TurnIsolation => {
    const { root, historyRoot, logger } = options;
    // Probed once per daemon life: the answer never changes, and re-probing would spawn a process on every turn.
    let probe: Promise<boolean> | undefined;
    const available = (): Promise<boolean> => {
        probe ??= isolationAvailable(historyRoot).then((ok) => {
            if (!ok) {
                logger.warn(
                    {},
                    "turn isolation unavailable (no CAP_SYS_ADMIN): isolated turns will see the shared /work; recreate the sandbox to enable it",
                );
            }
            return ok;
        });
        return probe;
    };
    const sandboxReady = askedUntilYes(
        () =>
            sandboxAvailable(historyRoot, (error) =>
                logger.warn({ err: error }, "fenced turns unavailable: bubblewrap could not build a sandbox here, so turns that must run in one are refused until it can"),
            ),
        options.reaskMs,
    );
    return {
        available,
        sandboxAvailable: sandboxReady,
        // Re-walked per turn, not cached, so a recent install is visible, cheap against a warm dentry cache. Needed
        // even without a namespace; the overlay scratch derives from the worktree's own dir name.
        planFor: async (worktree, fence) => {
            const mirrors = await mirroredDirs(root, worktree, { intoNestedRepos: true });
            const overlays = overlaysDir(historyRoot, basename(worktree));
            if (fence === undefined) {
                // Only where a namespace covers them: without one, a path into a sibling would name the shared checkout.
                const siblings = worktree !== root && (await available()) ? await siblingsShown({ root, worktree, overlays }) : undefined;
                return { worktree, root, mirrors, overlays, ...opt("siblings", siblings), fence: undefined };
            }
            const folders = fence.map((folder) => foldPath(folder)).filter((folder): folder is string => folder !== undefined);
            return {
                worktree,
                root,
                mirrors: mirrors.filter((rel) => mirrorAdmitted(folders, rel)),
                overlays,
                fence: {
                    folders,
                    hidden: await hiddenIn(worktree, folders),
                    sessions: sessionsDir(historyRoot, basename(worktree)),
                    gitPointers: await gitPointersIn(worktree),
                },
            };
        },
    };
};

// Subtrees meaning the main checkout on both sides, bound or symlinked over the worktree's own copies; a path into one
// is already correct. `.intentic/config` is not among them: it moves with the root like any tracked file.
// How a workspace path maps into an isolated turn's worktree and back lives beside namespace entry, so a runtime can map
// one without importing this module (workload/worktree-paths.ts); named here too, where its callers look.
export { fromWorktree, inWorktree } from "../../workload/worktree-paths.js";
