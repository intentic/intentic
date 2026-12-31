import { execFile, spawn } from "node:child_process";

// The docker CLI, and nothing else of Docker's: a CI job reaches the runner's engine through a mounted socket, so a bind
// mount from the job names a path the engine cannot see, and a published port is on another machine's loopback. What a
// box needs from here is therefore copied in (`docker cp`), and what is asked of it is asked from inside (hand.ts).

const OUTPUT_MOST = 64 * 1024 * 1024;

export const docker = (args: readonly string[], timeoutMs = 120_000): Promise<string> =>
    new Promise((resolve, reject) => {
        execFile("docker", [...args], { timeout: timeoutMs, maxBuffer: OUTPUT_MOST }, (error, stdout, stderr) => {
            if (error === null) {
                resolve(stdout);
                return;
            }
            reject(new Error(`docker ${args.slice(0, 3).join(" ")} failed: ${stderr.trim() || error.message}`));
        });
    });

/** `docker` with text on its stdin, for a program or a file that is awkward to quote. */
const dockerWithInput = (args: readonly string[], input: string, timeoutMs = 120_000): Promise<Buffer> =>
    new Promise((resolve, reject) => {
        const child = spawn("docker", [...args], { stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
        const out: Buffer[] = [];
        let said = "";
        child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => {
            said += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code) =>
            code === 0
                ? resolve(Buffer.concat(out))
                : reject(new Error(`docker ${args.slice(0, 3).join(" ")} exited ${String(code)}: ${said.trim()}`)),
        );
        child.stdin.end(input);
    });

const LABEL = "intentic.sandbox-box";

/** A program or library made of `source` by the image's own compiler, against the C library it will run with. `compile` leaves it in /tmp/built. */
export const builtInside = (image: string, run: string, compile: string, source: string): Promise<Buffer> =>
    dockerWithInput(["run", "-i", "--rm", "--label", labelOf(run), "--entrypoint", "sh", image, "-c", `${compile} && cat /tmp/built`], source);

/** Everything one run makes carries this label, so a run is cleaned up whole and touches nothing it did not make. */
export const labelOf = (run: string): string => `${LABEL}=${run}`;

const lines = async (args: readonly string[]): Promise<readonly string[]> => (await docker(args)).split("\n").filter((line) => line !== "");

const KINDS = [
    { list: ["ps", "--all"], remove: ["rm", "--force", "--volumes"] },
    { list: ["volume", "ls"], remove: ["volume", "rm", "--force"] },
    { list: ["image", "ls"], remove: ["image", "rm", "--force"] },
] as const;
const REMOVE_TRIES = 10;

/**
 * Removes every container, volume and image of `run`, whatever state an interrupted case left them in. Two may remove one
 * run at once (a case that ends as its suite is interrupted), and Docker refuses the second of them while the first is at
 * it: what counts is that nothing is left.
 */
export const removeRun = async (run: string): Promise<void> => {
    for (const { list, remove } of KINDS) {
        const left = (): Promise<readonly string[]> => lines([...list, "--quiet", "--filter", `label=${labelOf(run)}`]);
        let refused: unknown;
        for (let tries = 0, found = await left(); found.length > 0; tries += 1, found = await left()) {
            if (tries === REMOVE_TRIES) {
                throw refused;
            }
            await docker([...remove, ...new Set(found)]).catch(async (error: unknown) => {
                refused = error;
                await new Promise((resolve) => setTimeout(resolve, 500));
            });
        }
    }
};

// Longer than any run may take, so what is older belongs to one that was killed before it could clean up.
const ABANDONED_AFTER_MS = 6 * 60 * 60_000;

/** Removes what runs of hours ago left behind, as a CI job killed outright does. */
export const removeAbandonedRuns = async (): Promise<void> => {
    const boxes = await lines(["ps", "--all", "--filter", `label=${LABEL}`, "--format", `{{.Label "${LABEL}"}}|{{.CreatedAt}}`]);
    const abandoned = boxes
        .map((box) => box.split("|"))
        // As Docker prints it: 2026-12-31 02:26:07 +0000 UTC.
        .filter(([, made = ""]) => Date.now() - Date.parse(made.split(" ").slice(0, 3).join(" ")) > ABANDONED_AFTER_MS)
        .map(([run = ""]) => run);
    for (const run of new Set(abandoned)) {
        await removeRun(run);
    }
};
