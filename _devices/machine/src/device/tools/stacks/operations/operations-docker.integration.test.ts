import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { requires } from "@intentic/testing/requires";
import { type StackOperation, StackOperationSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { envDigestOf } from "../stack-state.js";
import { stacksRoot } from "../stacks.js";
import { begin, folderAsIs, NEW, OLD } from "./operations-testing.js";

// AN AGENT'S PROCESS KILLED WITH `kill -9` IN THE MIDDLE OF A DEPLOY, on this computer's own docker, at moments spread over
// all of it. The next process finds what the first left: files, containers and a `docker compose` still running without it.

const BASE = "busybox:1.37.0";
const run = (command: string, args: readonly string[]) => spawnSync(command, [...args], { encoding: "utf8", timeout: 120_000 });
const docker = requires(run("docker", ["image", "inspect", BASE]).status === 0, `a docker engine with ${BASE} (docker pull ${BASE})`, { absentOnCi: "its unit jobs run without a docker engine" });

const AGENT = join(import.meta.dirname, "operations-agent-testing.ts");
// How many moments a deploy is stopped at.
const MOMENTS = 8;

// One agent's process, killed after `ms`; how its operation ended when it got that far.
const agent = async (home: string, askFile: string, ms: number | undefined): Promise<{ readonly operation?: StackOperation; readonly took: number; readonly said: string }> => {
    const started = performance.now();
    const child = spawn(process.execPath, [AGENT, askFile], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: home } });
    let printed = "";
    let said = "";
    child.stdout.on("data", (piece: Buffer) => (printed += piece.toString("utf8")));
    child.stderr.on("data", (piece: Buffer) => (said += piece.toString("utf8")));
    const timer = ms === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), ms);
    await new Promise((resolve) => child.on("close", resolve));
    clearTimeout(timer);
    const took = performance.now() - started;
    return printed === "" ? { took, said } : { operation: StackOperationSchema.parse(JSON.parse(printed)), took, said };
};

const askOf = (home: string, stack: string, id: string, version: "old" | "new", works: boolean) => {
    const env = `VERSION=${version}-secret-value\n`;
    const files = {
        "compose.yaml": "services:\n  web:\n    build: .\n    environment: [VERSION]\n    stop_grace_period: 0s\n",
        // Healthy when it has the file the check looks for.
        Dockerfile: `FROM ${BASE}\nRUN echo ${version} > /version${works ? " && touch /works" : ""}\nHEALTHCHECK --interval=1s --retries=1 CMD test -f /works\nCMD ["sleep", "3600"]\n`,
        "app.conf": `${version}\n`,
    };
    const back = { commit: OLD, envDigest: envDigestOf("VERSION=old-secret-value\n"), health: { http: [], timeoutSeconds: 60 } };
    const ask = begin(
        id,
        { source: "/", name: stack, commit: version === "old" ? OLD : NEW, env, mode: "build", health: { http: [], timeoutSeconds: 10 } },
        version === "old" ? {} : { back },
    );
    const file = join(home, `${id}.json`);
    writeFileSync(file, JSON.stringify({ ask, files }));
    return file;
};

// The version that runs, by what is in its container and what it was started with.
const running = (stack: string): string => {
    const inside = run("docker", ["exec", `${stack}-web-1`, "sh", "-c", 'echo "$(cat /version) $VERSION"']);
    return `${inside.stdout}${inside.stderr}`.trim();
};
const settled = (dir: string) => {
    const { ".intentic-stack/": _state, ".intentic-stack/pins.yaml": _pins, ".intentic-deploy.json": record = "", ...files } = folderAsIs(dir);
    return { ...files, commit: /"commit": "([0-9a-f]+)"/.exec(record)?.[1] };
};

describe.each([
    { what: "a version that comes up", works: true },
    { what: "a version that does not", works: false },
])("$what", ({ works }) => {
    test.skipIf(!docker.runs)(docker.title("ends whole on one version whenever its agent is killed"), async () => {
        const name = `intentic-operations-${process.pid}-${works ? "a" : "b"}`;
        const stacks = Array.from({ length: MOMENTS + 1 }, (_, index) => `${name}${index}`);
        try {
            const outcomes = await Promise.all(
                // One of them is never stopped.
                stacks.map(async (stack, index) => {
                    // A computer each, by its home: one agent at a time runs in one.
                    const home = mkdtempSync(join(tmpdir(), "stack-operation-home-"));
                    const dir = join(home, relative(homedir(), stacksRoot()), stack);
                    const installed = await agent(home, askOf(home, stack, "one", "old", true), undefined);
                    expect(installed.operation?.state ?? installed.said).toBe("succeeded");
                    const before = { files: settled(dir), runs: running(stack) };
                    expect(before.runs).toBe("old old-secret-value");
                    const ask = askOf(home, stack, "two", "new", works);
                    const first = index === 0 ? undefined : await agent(home, ask, 400 + index * 600);
                    const { operation, said } = first?.operation === undefined ? await agent(home, ask, undefined) : { operation: first.operation, said: "" };
                    return { before, operation, said, files: settled(dir), runs: running(stack) };
                }),
            );
            const [undisturbed] = outcomes;
            expect(undisturbed?.operation?.state).toBe(works ? "succeeded" : "failed");
            for (const { before, operation, files, runs } of outcomes) {
                if (operation?.state === "succeeded") {
                    expect<unknown>({ files, runs }).toEqual({ files: undisturbed?.files ?? {}, runs: "new new-secret-value" });
                } else {
                    expect(operation?.back).toMatchObject({ ok: true, commit: OLD });
                    expect<unknown>({ files, runs }).toEqual({ files: before.files, runs: before.runs });
                }
            }
        } finally {
            for (const stack of stacks) {
                run("docker", ["compose", "-p", stack, "down", "--rmi", "all", "--timeout", "0"]);
                run("docker", ["rmi", "-f", `${stack}-web:intentic-before-${stack}-web`, `${stack}-web:latest`]);
            }
        }
        // Real images built and real containers waited on until they are healthy or not, for every moment it is killed at.
    }, 240_000);
});
