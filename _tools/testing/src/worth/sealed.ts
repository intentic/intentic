import { execFileSync, spawnSync } from "node:child_process";

// WHERE BROKEN CODE RUNS. A test drives real code, and a break takes the guard off it: a containment check that always
// says yes, a `kill` whose sign flipped, a delete whose condition is always true. So nothing the run can reach is worth
// anything: the whole machine is read-only but for one scratch folder, there is no network and no process but its own,
// and /run and /tmp, where every live socket of a sandbox is (Docker's, the SSH agents', tmux's), are empty.
//
// A test that needs more than this fails here unbroken, and is left out of the measurement and named.

const DROPPED = ["SYS_ADMIN", "SYS_BOOT", "SYS_MODULE", "SYS_RAWIO", "SYS_TIME", "SYS_PTRACE", "NET_ADMIN", "MKNOD"];

// These two are memory: no run fills it with files.
const ROOM_BYTES = String(256 * 1024 ** 2);

export interface Seal {
    /** The one folder the run may write, its home and temp directory. */
    readonly scratch: string;
    /** Folders it may read although they lie under /tmp. */
    readonly readable?: readonly string[];
    /** Folders outside `scratch` it may write: a cache, for a run of unbroken code. */
    readonly writable?: readonly string[];
    readonly cwd: string;
    /** A file every process in the room sees in another's place; the one on disk is never touched. */
    readonly instead?: { readonly of: string; readonly file: string } | undefined;
}

/** The program and leading arguments that run what follows them sealed off. */
export const sealed = ({ scratch, readable = [], writable = [], cwd, instead }: Seal): string[] =>
    [
        ["bwrap"],
        ["--ro-bind", "/", "/"],
        ["--dev", "/dev"],
        ["--proc", "/proc"],
        // A new /proc comes with the kernel's own switches writable to root.
        ["--ro-bind", "/proc/sys", "/proc/sys"],
        ["--ro-bind-try", "/proc/sysrq-trigger", "/proc/sysrq-trigger"],
        ["--size", ROOM_BYTES, "--tmpfs", "/run"],
        ["--size", ROOM_BYTES, "--tmpfs", "/tmp"],
        readable.flatMap((dir) => ["--ro-bind", dir, dir]),
        writable.flatMap((dir) => ["--bind", dir, dir]),
        // Where the package itself lies under one of those two.
        ["--ro-bind", cwd, cwd],
        ["--bind", scratch, scratch],
        instead === undefined ? [] : ["--ro-bind", instead.file, instead.of],
        ["--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts"],
        DROPPED.flatMap((name) => ["--cap-drop", `CAP_${name}`]),
        ["--die-with-parent", "--new-session"],
        ["--setenv", "HOME", scratch, "--setenv", "TMPDIR", scratch],
        ["--chdir", cwd],
        ["--"],
    ].flat();

/** Why nothing can be sealed off on this machine, or undefined where it can: broken code never runs unsealed. */
export const sealProblem = (scratch: string): string | undefined => {
    if (process.platform !== "linux" || spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status !== 0) {
        return "bubblewrap (bwrap) is not installed here";
    }
    try {
        const [program = "", ...args] = sealed({ scratch, cwd: scratch });
        execFileSync(program, [...args, "true"], { stdio: ["ignore", "ignore", "pipe"] });
        return undefined;
    } catch (error) {
        // SAFETY: execFileSync throws the child's result, whose stderr was piped above.
        return `bubblewrap cannot seal a process off here: ${String((error as { stderr?: Buffer }).stderr ?? "").trim()}`;
    }
};
