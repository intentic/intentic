import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suiteKindOf } from "@intentic/constants/test-suites";
import { afterAll } from "bun:test";

// Preload, not a helper: fences tmux suites off the real server (the daemon's own, shared with live shells).
// Seam is a `tmux` shim on PATH pointing at private sockets; TMUX_TMPDIR doesn't work (tmux 3.3a silently ignores it).
// Raised as the preload loads, not in a beforeAll: bun runs those after the suite's own top level, and one that starts
// a daemon there (bootstrap/idle.integration.test.ts) reached the real server first (until 2026-12-22: it sent every
// agent terminal's log to its own temp folder). Bun loads the preload, and restores the environment, for each file.

const raiseFence = (): string | undefined => {
    // Run from an agent's shell, a suite inherits the daemon's word that agents' commands have a server of their own.
    delete process.env["INTENTIC_TMUX_SERVER"];
    // Only a suite that reaches for the machine can reach tmux.
    if (suiteKindOf(Bun.main) === "unit") {
        return undefined;
    }
    // Resolve before the shim goes on PATH, without a synchronous shell that can hang a worker's setup on CI.
    const binary = Bun.which("tmux");
    if (binary === null) {
        // No tmux on this machine: nothing to fence, and every suite that wanted one already degrades.
        return undefined;
    }
    const dir = mkdtempSync(join(tmpdir(), "tmux-fence-"));
    // `-L name`, ahead of the command, is a server of that name beside it: `sock` for the default, `sock-<name>` for another.
    const shim = [
        "#!/usr/bin/env bash",
        `sock=${JSON.stringify(join(dir, "sock"))}`,
        "flags=()",
        // A pane's own client talks to the server its pane is on, as tmux has it.
        `case "\${TMUX:-}" in ${JSON.stringify(`${dir}/`)}*) sock="\${TMUX%%,*}" ;; esac`,
        `while :; do case "\${1:-}" in -L) sock=${JSON.stringify(`${dir}/sock-`)}"$2"; shift 2 ;; -S) sock="$2"; shift 2 ;; -u) flags+=("$1"); shift ;; *) break ;; esac; done`,
        `exec ${JSON.stringify(binary)} -S "$sock" "\${flags[@]}" "$@"`,
        "",
    ].join("\n");
    writeFileSync(join(dir, "tmux"), shim, { mode: 0o755 });
    process.env["PATH"] = `${dir}:${process.env["PATH"] ?? ""}`;
    // Both route past the shim onto the shared server: $TMUX wins over argv's socket; INTENTIC_TMUX_NS nsenters first.
    // Deleted rather than blanked; the wrapper tests `-n`, so empty reads as absent anyway.
    delete process.env["TMUX"];
    delete process.env["INTENTIC_TMUX_NS"];
    return dir;
};

const dir = raiseFence();

afterAll(() => {
    if (dir === undefined) {
        return;
    }
    // Most suites never start tmux: only a private server's socket needs a shutdown subprocess.
    for (const socket of readdirSync(dir).filter((name) => name === "sock" || (name.startsWith("sock-") && !name.endsWith(".lock")))) {
        try {
            execFileSync("tmux", ["-S", join(dir, socket), "kill-server"], { stdio: "ignore" });
        } catch {
            // That private server already stopped, which leaves nothing to shut down.
        }
    }
    rmSync(dir, { recursive: true, force: true });
});
