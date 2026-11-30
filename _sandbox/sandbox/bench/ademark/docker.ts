import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

// The docker CLI, the bench's one way to make, enter and remove its containers. Every container and the network it
// makes are named `ademark-*`, so a run left behind is easy to find and `teardown` removes exactly what it made.

const run = promisify(execFile);

export const NETWORK = "ademark-net";

export const docker = async (args: readonly string[], timeoutMs = 600_000): Promise<string> => {
    const { stdout } = await run("docker", [...args], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
};

// Whether a docker command succeeded, for the probes and removals whose failure is an answer, not an error.
export const dockerOk = async (args: readonly string[]): Promise<boolean> =>
    docker(args, 60_000).then(
        () => true,
        () => false,
    );

// `docker exec` with its output, as the given user when one is named.
export const exec = async (container: string, command: readonly string[], options: { readonly user?: string; readonly timeoutMs?: number } = {}): Promise<string> =>
    docker(["exec", ...(options.user === undefined ? [] : ["-u", options.user]), container, ...command], options.timeoutMs);

// `docker exec -i` with text on stdin: a prompt pasted into tmux, a file written without quoting it into a command.
export const execWithInput = (container: string, command: readonly string[], input: string, user?: string): Promise<void> =>
    new Promise((resolve, reject) => {
        const child = spawn("docker", ["exec", "-i", ...(user === undefined ? [] : ["-u", user]), container, ...command], { stdio: ["pipe", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`docker exec ${command.join(" ")} exited ${code}: ${stderr}`))));
        child.stdin.end(input);
    });

// `docker exec` streaming stdout line by line until `onLine` returns true, the command ends, or the deadline passes.
export const execLines = (container: string, command: readonly string[], onLine: (line: string) => boolean, timeoutMs: number): Promise<"stopped" | "ended" | "timeout"> =>
    new Promise((resolve, reject) => {
        const child = spawn("docker", ["exec", container, ...command], { stdio: ["ignore", "pipe", "ignore"] });
        let buffer = "";
        let settled = false;
        const finish = (how: "stopped" | "ended" | "timeout"): void => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                child.kill();
                resolve(how);
            }
        };
        const timer = setTimeout(() => finish("timeout"), timeoutMs);
        child.stdout.on("data", (chunk: Buffer) => {
            buffer += chunk.toString();
            let newline = buffer.indexOf("\n");
            while (newline !== -1) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (onLine(line)) {
                    finish("stopped");
                    return;
                }
                newline = buffer.indexOf("\n");
            }
        });
        child.on("error", reject);
        child.on("close", () => finish("ended"));
    });

export const ensureNetwork = async (): Promise<void> => {
    if (!(await dockerOk(["network", "inspect", NETWORK]))) {
        await docker(["network", "create", NETWORK]);
    }
};

export const remove = async (container: string): Promise<void> => {
    await dockerOk(["rm", "-f", container]);
};

