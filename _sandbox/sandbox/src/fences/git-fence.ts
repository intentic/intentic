// Preload: a suite runs the daemon's code with the daemon's PATH. An agent's shell puts the image's wrappers first
// (workload/heavy-commands.ts HEAVY_SHIMS_DIR), among them the git guard (bin/guard-shims/git), which refuses to move a
// linked worktree onto a latched main line wherever that worktree is. The daemon's own PATH never carries them, so a
// fixture that builds that state in a temp dir, or the daemon code under test acting on it, was refused in an agent's
// shell and passed everywhere else.

// workload/heavy-commands.ts HEAVY_SHIMS_DIR and INTERPRETER_SHIMS_DIR, spelled here so the preload loads no store
// module ahead of a suite's mocks (git-fence.test.ts holds them equal).
export const SHELL_ONLY_DIRS: readonly string[] = ["/opt/sandbox/heavy-shims", "/opt/sandbox/heavy-shims/interpreters"];

/** The PATH without the agent shell's wrappers. */
export const daemonPath = (path: string): string =>
    path
        .split(":")
        // Under the running program's folder where it is not the image's (seams/program-root.ts).
        .filter((dir) => !SHELL_ONLY_DIRS.some((shims) => dir.replace(/\/+$/u, "").endsWith(shims)))
        .join(":");

process.env["PATH"] = daemonPath(process.env["PATH"] ?? "");
