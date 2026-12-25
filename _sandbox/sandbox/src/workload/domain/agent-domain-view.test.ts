import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { MAIN_MOUNT } from "../worktree-paths.js";
import { AGENT_HOME } from "./agent-domain.js";
import {
    buildAgentDomainView, parseSameHostMounts, resolveGitPointer, sameHostAliases, validateAgentOverlayDirectories,
    type AgentGitMetadata, type AgentOverlayDirectory, type PreparedAgentDomainView,
} from "./agent-domain-view.js";

// The boundary as the mount program states it: no filesystem, Git, namespace or mount is touched here.
const WORKTREE = `${HISTORY_ROOT}/worktrees/c1`;
const SCRATCH = `${HISTORY_ROOT}/agent-domain-abc`;
const STAGE = "/run/intentic-view";
const USERNS = "/proc/432/ns/user";

const metadata = (repository: string, gitdir: string, commonDir = gitdir): AgentGitMetadata => ({
    repository, pointer: { path: `${repository}/.git`, kind: "file" }, gitdir, commonDir,
});
const fixture = (over: Partial<PreparedAgentDomainView> = {}): PreparedAgentDomainView => ({
    plan: { root: WORKSPACE_ROOT, worktree: WORKTREE, overlays: `${HISTORY_ROOT}/overlays/c1`, mirrors: ["node_modules", "apps/web/node_modules"], fence: undefined },
    historyRoot: HISTORY_ROOT, scratch: SCRATCH, homeSource: `${HISTORY_ROOT}/agent-home`, run: `${HISTORY_ROOT}/agent-run/c1`, door: "/run/intentic/doors/d1.sock", restores: [],
    mainAliases: ["/backup/work"], worktreeAliases: [WORKTREE, "/turn-alias"],
    historyAliases: [{ source: HISTORY_ROOT, target: HISTORY_ROOT, kind: "directory" }, { source: HISTORY_ROOT, target: "/archive/history", kind: "directory" }],
    historyPaths: [`${HISTORY_ROOT}/agent-homes`, `${HISTORY_ROOT}/agent-run/c1`],
    shared: [`${STATE_DIR}/records`], shelf: true, packageStore: true,
    masks: [{ path: `${WORKSPACE_ROOT}/${STATE_DIR}/secrets/auth`, kind: "directory" }, { path: "/srv/credential-vault", kind: "directory" }, { path: "/root", kind: "directory" }],
    git: [
        metadata(WORKSPACE_ROOT, `${HISTORY_ROOT}/gits/root`),
        metadata(WORKTREE, `${HISTORY_ROOT}/gits/root/worktrees/c1`, `${HISTORY_ROOT}/gits/root`),
        metadata(`${WORKTREE}/apps/web`, `${HISTORY_ROOT}/gits/web/worktrees/c1`, `${HISTORY_ROOT}/gits/web`),
    ],
    gitAliases: [],
    endpoints: ["/run/intentic/agent.token", "/run/intentic/room.sock", "/run/intentic/ssh/c-c1.boot.sock"],
    readOnlyMounts: ["/", "/usr", WORKSPACE_ROOT, HISTORY_ROOT, "/run"],
    ...over,
});
// Every path the same checkout is reachable at.
const WORKTREE_VIEWS = [WORKSPACE_ROOT, WORKTREE, "/turn-alias", `/archive${WORKTREE}`];
const VIEWS = [...WORKTREE_VIEWS, MAIN_MOUNT, "/backup/work"];

const linesOf = (over: Partial<PreparedAgentDomainView> = {}): string[] => buildAgentDomainView(fixture(over)).script(USERNS).split("\n");
const plainBind = (source: string, target: string): string => `mount --bind -- ${shellQuote(source)} ${shellQuote(target)}`;
const ro = (target: string): string => `mount -o remount,bind,ro -- ${shellQuote(target)}`;
const idmapped = (lines: readonly string[]): string[] => lines.filter((line) => line.startsWith("mount --bind -o ")).map((line) => line.split(" ").at(-1)!);
// What a path reads as once the program ran: its last bind, and whether it was turned read-only after.
const seenAt = (lines: readonly string[], target: string) => {
    const at = lines.findLastIndex((line) => line.startsWith("mount --bind") && line.endsWith(` ${shellQuote(target)}`));
    return { bound: lines[at], readOnly: lines.indexOf(ro(target), at + 1) !== -1 };
};

it("masks secrets, identity and the daemon's auth, read-only and empty, wherever the checkout is reachable", () => {
    const lines = linesOf();
    for (const target of [...VIEWS.flatMap((view) => ["secrets", "identity"].map((state) => `${view}/${STATE_DIR}/${state}`)), "/root", "/srv/credential-vault"]) {
        expect(seenAt(lines, target), target).toEqual({ bound: plainBind(`${STAGE}/empty-directory`, target), readOnly: true });
    }
    // The blank history is no mount of the real one, and only the agent's own children of it come back.
    expect(idmapped(lines).filter((target) => target.startsWith(`${HISTORY_ROOT}/`)).filter((target) => !target.startsWith(WORKTREE))).toEqual([
        "/history/agent-home", "/history/agent-homes", "/history/agent-run/c1",
    ]);
    expect(idmapped(lines)).not.toContain(HISTORY_ROOT);
    expect(seenAt(linesOf({ masks: [{ path: `${HISTORY_ROOT}/agent-home/private`, kind: "directory" }] }), `${AGENT_HOME}/private`).readOnly).toBe(true);
});

it("leaves Git pointers, their backing trees and an aliased config read-only and unmapped, so root's git reads nothing the agent wrote", () => {
    const lines = linesOf({ gitAliases: [{ source: `${HISTORY_ROOT}/gits/root/config`, target: "/git-config-alias", kind: "file" }] });
    const guarded = [...VIEWS.map((view) => `${view}/.git`), ...WORKTREE_VIEWS.map((view) => `${view}/apps/web/.git`), "/history/gits/root", "/history/gits/web", "/git-config-alias"];
    for (const target of guarded) {
        expect(seenAt(lines, target).readOnly, target).toBe(true);
    }
    expect(idmapped(lines).filter((target) => target.includes("/gits/") || target.endsWith("/.git"))).toEqual([]);
    // Every ancestor is pinned, or a renamed parent could put another `.git` at the path the daemon reads.
    expect(lines).toContain("mount --rbind -- /work/apps/web /work/apps/web");
});

it("stages its sources before it replaces /run and blanks history, and turns the image root read-only in place", () => {
    const lines = linesOf();
    const order = [
        plainBind("/run/intentic/agent.token", `${SCRATCH}/sources/`).slice(0, -1),
        "mount -t tmpfs -o uid=0,gid=0,mode=0755,nodev,nosuid tmpfs /run",
        ro("/"),
        "mount -t tmpfs -o uid=0,gid=0,mode=0711,nodev,nosuid tmpfs /history",
    ].map((start) => lines.findIndex((line) => line.startsWith(start)));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    // A copy stacked over "/" would hide every later mount from an entrant, whose setns lands on the topmost root.
    expect(lines.filter((line) => line.startsWith("mount --rbind -- / "))).toEqual([]);
    expect(idmapped(lines)).toContain("/tmp");
});

it("overlays each mirror on the main tree's own, whose upper and work are never idmapped, and keeps refs read-only", () => {
    const lines = linesOf();
    expect(lines.filter((line) => line.startsWith("mount -t overlay")).map((line) => line.replaceAll(/sources\/\d+/gu, "sources/N"))).toEqual(
        ["node_modules", "apps/web/node_modules"].map(
            (rel) => `mount -t overlay intentic-agent-modules -o lowerdir=${MAIN_MOUNT}/${rel},upperdir=${STAGE}/sources/N,workdir=${STAGE}/sources/N -- /work/${rel}`,
        ),
    );
    expect(lines).toContain(plainBind("/work/node_modules", "/turn-alias/node_modules"));
    for (const view of VIEWS) {
        expect(seenAt(lines, `${view}/refs`).readOnly).toBe(true);
    }
});

it("shows the domain only its own endpoints, unmapped", () => {
    const lines = linesOf();
    expect(lines.filter((line) => /^mount --bind.* \/run\/intentic\/[^ ]+$/u.test(line)).map((line) => line.split(" ").at(-1))).toEqual([
        "/run/intentic/agent.token", "/run/intentic/room.sock", "/run/intentic/ssh/c-c1.boot.sock", "/run/intentic/panes.sock",
    ]);
    expect(idmapped(lines).filter((target) => target.startsWith("/run/"))).toEqual([]);
});

it("restores only the allowed parts of the daemon's HOME, read-only, over a HOME masked whole", () => {
    const lines = linesOf({ restores: [".claude/skills", ".cache/ms-playwright"] });
    for (const target of ["/root/.claude/skills", `${AGENT_HOME}/.claude/skills`, `${AGENT_HOME}/.cache/ms-playwright`]) {
        expect(seenAt(lines, target).readOnly, target).toBe(true);
    }
    expect(lines).toContain("mount -o remount,ro -- /root");
    expect(idmapped(lines).filter((target) => /skills|playwright/u.test(target))).toEqual([]);
});

const plan = fixture().plan;
test.each<[string, Partial<PreparedAgentDomainView>, string]>([
    ["a history path that is not the agent's", { historyPaths: ["/history/ssh-host-keys"] }, "not an agent-accessible history child"],
    ["every conversation's sessions at once", { historyPaths: ["/history/sessions"] }, "not an agent-accessible history child"],
    ["a run directory outside agent-run", { run: "/history/agent-home/run" }, "run directory must be a child of agent-run"],
    ["a run directory left unbound", { historyPaths: ["/history/agent-homes"] }, "the run directory must be bound at its own path"],
    ["another conversation's pane door", { door: "/run/intentic/ssh/owner.sock" }, "pane door outside"],
    ["the owner's ssh socket", { endpoints: [...fixture().endpoints, "/run/intentic/ssh/owner.sock"] }, "unapproved runtime endpoint"],
    ["the network daemon's socket", { endpoints: [...fixture().endpoints, "/run/intentic/netd.sock"] }, "unapproved runtime endpoint"],
    ["a missing endpoint", { endpoints: [] }, "missing runtime endpoint"],
    ["main and worktree aliases that overlap", { mainAliases: ["/turn-alias"] }, "main/worktree aliases overlap"],
    ["an alias inside another", { worktreeAliases: ["/work/alias"] }, "nested workspace aliases"],
    ["a fenced plan", { plan: { ...plan, fence: { folders: [], hidden: [], sessions: "/history/sessions/c1", gitPointers: [""] } } }, "fenced plans"],
    ["a repository with no guarded metadata", { git: fixture().git.slice(1) }, "missing root Git metadata"],
    ["any other part of the daemon's HOME", { restores: [".ssh"] }, "not a restorable path"],
    ["a restore into a HOME left readable", { restores: [".claude/skills"], masks: [] }, "need that HOME masked"],
])("refuses %s", (_what, over, message) => {
    expect(() => buildAgentDomainView(fixture(over))).toThrow(message);
});

it("refuses mirrors, overlays and masks that climb out, name a protected path or carry an overlay option", () => {
    const mirrors = ["../escape", "apps/../../escape", "/node_modules", "node_modules/", "a,b", "a:b", "a\nb", ".git/hooks", `${STATE_DIR}/secrets`, "refs"];
    const overlays = [`${HISTORY_ROOT}/overlays/a,b`, `${HISTORY_ROOT}/../overlays`, "relative", `${WORKSPACE_ROOT}/overlays`, `${WORKTREE}/overlays`];
    const masks = ["/", WORKSPACE_ROOT, `${HISTORY_ROOT}/agent-home`, `${HISTORY_ROOT}/gits/root`, "/run/intentic", "/mnt/intentic-domain-lease", "/run/intentic-domain"];
    const refused = [
        ...mirrors.map((rel) => ({ plan: { ...plan, mirrors: [rel] } })),
        ...overlays.map((path) => ({ plan: { ...plan, overlays: path } })),
        ...masks.map((path) => ({ masks: [{ path, kind: "directory" as const }] })),
    ];
    for (const over of refused) {
        expect(() => buildAgentDomainView(fixture(over)), JSON.stringify(over)).toThrow();
    }
});

it("quotes shell metacharacters as data, and takes only a daemon-held user namespace", () => {
    const view = buildAgentDomainView(fixture({ scratch: "/history/agent-domain-'$(touch nope)'" }));
    expect(view.script(USERNS)).toContain("mount --rbind -- '/history/agent-domain-'\\''$(touch nope)'\\''' /run/intentic-view");
    for (const namespace of ["/proc/self/ns/user", "/proc/0/ns/user", "/proc/432/ns/mnt", "/proc/432/ns/user; false"]) {
        expect(() => view.script(namespace)).toThrow("daemon-held");
    }
});

it("takes overlay directories only when both are the agent's own, siblings on one filesystem, and the work dir is empty", () => {
    const dir = (part: string, inode: number): AgentOverlayDirectory => ({ path: `/history/overlays/c1/node_modules/${part}`, uid: 1500, gid: 1500, device: 8, inode, kind: "directory" });
    const [upper, work] = [dir("upper", 20), dir("work", 21)];
    expect(() => validateAgentOverlayDirectories(upper, work, true)).not.toThrow();
    for (const bad of [{ uid: 0 }, { gid: 0 }, { kind: "symlink" as const }, { path: work.path }, { path: "/history/overlays/c1/other/upper" }, { device: 9 }, { inode: 21 }]) {
        expect(() => validateAgentOverlayDirectories({ ...upper, ...bad }, work, true), JSON.stringify(bad)).toThrow();
    }
    expect(() => validateAgentOverlayDirectories(upper, work, false)).toThrow("unsafe overlay");
});

it("reads a Git pointer as one clean path and nothing else", () => {
    expect(resolveGitPointer("gitdir: /history/gits/root/worktrees/c1\n", "/work/.git")).toBe("/history/gits/root/worktrees/c1");
    expect(resolveGitPointer("gitdir: admin\n", "/work/repo/.git")).toBe("/work/repo/admin");
    for (const text of ["", "gitdir: \n", "gitdir: /history/gits/root\ninclude: evil\n", "gitdir: /history/../auth", "gitdir: ../auth", "gitdir: /history/gits\u0000"]) {
        expect(() => resolveGitPointer(text, "/work/.git"), JSON.stringify(text)).toThrow();
    }
});

it("finds every other place the same files are mounted, and never another device's or one hidden by a later mount", () => {
    const mount = (device: string, root: string, target: string) => ({ device, root, target });
    const secrets = "/work/.intentic/secrets";
    const mounts = [
        mount("0:1", "/", "/"),
        mount("8:1", "/workspace", "/work"),
        mount("8:1", "/workspace", "/backup/work"),
        mount("8:1", "/workspace/.intentic/secrets/keys", "/leaked-keys"),
        mount("8:2", "/vault", `${secrets}/external`),
        mount("8:2", "/vault", "/external-vault-alias"),
    ];
    expect(sameHostAliases(secrets, mounts, true)).toEqual([
        { source: secrets, target: secrets },
        { source: secrets, target: "/backup/work/.intentic/secrets" },
        { source: `${secrets}/keys`, target: "/leaked-keys" },
        { source: `${secrets}/external`, target: "/external-vault-alias" },
    ]);
    expect(sameHostAliases(secrets, [...mounts, mount("8:3", "/", "/backup/work/.intentic")], false)).toEqual([{ source: secrets, target: secrets }]);
    expect(() => sameHostAliases("/work", [], false)).toThrow("no mount describes");
});

it("decodes mountinfo's escapes and refuses a line it cannot read or a target that is not a clean path", () => {
    expect(parseSameHostMounts("3 1 8:1 /workspace /backup\\040work rw - ext4 disk rw\n")).toEqual([{ device: "8:1", root: "/workspace", target: "/backup work" }]);
    expect(() => parseSameHostMounts("malformed")).toThrow("invalid mountinfo");
    for (const target of ["/x/../y", "/x\\012y"]) {
        expect(() => parseSameHostMounts(`1 0 0:1 / ${target} rw - ext4 disk rw`)).toThrow("absolute clean path");
    }
});
