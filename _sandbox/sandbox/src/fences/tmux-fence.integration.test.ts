import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { requires } from "@intentic/testing/requires";

// What a suite's own top level finds, which bun runs before every beforeAll: a daemon started there has only the fence
// raised by then between it and the container's real tmux server.
// Looked for on the PATH as it is now: left to itself, Bun.which reads the one the process started with.
const binary = Bun.which("tmux", { PATH: process.env["PATH"] ?? "" });
const tmux = requires(binary !== null, "tmux on PATH");
const atTopLevel = {
    inside: process.env["TMUX"],
    namespace: process.env["INTENTIC_TMUX_NS"],
    socket: tmux.runs
        ? execFileSync("tmux", ["new-session", "-d", "-P", "-F", "#{socket_path}", "sleep", "300"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
        : undefined,
};

test.skipIf(!tmux.runs)(tmux.title("a suite's top level already reaches a tmux server of its own"), () => {
    const fence = dirname(binary ?? "");
    expect(fence).toContain("tmux-fence-");
    expect(atTopLevel).toEqual({ inside: undefined, namespace: undefined, socket: join(fence, "sock") });
});
