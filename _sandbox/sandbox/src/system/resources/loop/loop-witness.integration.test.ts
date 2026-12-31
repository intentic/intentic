import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "bun:test";
import { waitFor } from "@intentic/testing/bun";
import type { LoopSighting } from "./loop-witness.js";

const HERE = import.meta.dirname;

let dir: string;
beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "loop-witness-"));
    // As the daemon runs: on Node, from built files, the thread's beside the module that starts it.
    const built = spawnSync(
        process.execPath,
        ["build", "--target=node", "--format=esm", "--conditions=@intentic/src", "--external=pino", "--entry-naming=[name].js", `--outdir=${dir}`, join(HERE, "loop-witness.testing.ts"), join(HERE, "loop-witness-worker.ts")],
        { encoding: "utf8", cwd: HERE, timeout: 60_000 },
    );
    expect(built.stderr).toBe("");
    // Its own folder of built files is a module's.
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
});
afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

interface Said {
    readonly words: string;
    readonly lagMs?: number;
    readonly caught?: readonly LoopSighting[];
}

const standing = (...args: string[]): { readonly child: ChildProcess; readonly said: Promise<readonly Said[]> } => {
    const child = spawn("node", [join(dir, "loop-witness.testing.js"), ...args], { stdio: ["ignore", "pipe", "inherit"] });
    // A test that fails first leaves it held on a file nobody writes to, and the suite waiting for it.
    onTestFinished(() => void child.kill("SIGKILL"));
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        text += chunk;
    });
    const said = once(child, "close").then(() => text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Said));
    return { child, said };
};
const stallIn = (said: readonly Said[]): Said | undefined => said.find(({ words }) => words.startsWith("event loop stalled"));

test("a loop held by JavaScript is caught in the function that held it, while it held it, and goes on after", async () => {
    const said = await standing("javascript").said;
    const caught = stallIn(said)?.caught ?? [];
    const stack = caught.find((sighting) => sighting.stack !== undefined);
    expect(stack?.stack?.join("\n")).toMatch(/^countsInJavaScript .*loop-witness\.testing\.js:\d+$/mu);
    // Not at its end: the stall was three seconds, and this one second into it.
    expect(stack?.lateMs).toBeLessThan(2_400);
    expect(caught[0]?.thread).toStartWith("running");
    // A process that stands still for three seconds, started on a machine that may be busy.
}, 30_000);

test.skipIf(process.platform !== "linux")("a loop held in the kernel is caught in the call and on the file it waits for, in the log while it lasts, and in who called once it ends", async () => {
    const [fifo, log] = [join(dir, "waits"), join(dir, "daemon.log")];
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const { child, said } = standing("file", fifo, log);
    await once(child.stdout ?? child, "data");
    // Written from the thread itself once the stall is long enough; the loop is held until the file is written to, below.
    await waitFor(async () => expect(await readFile(log, "utf8")).toEndWith("\n"), { timeout: 20_000 });
    const line = JSON.parse((await readFile(log, "utf8")).split("\n")[0] ?? "") as { readonly level: string; readonly thread: string; readonly message: string };
    expect(line).toMatchObject({ level: "warn", message: expect.stringContaining("still stuck") });
    expect(line.thread).toContain(fifo);
    await writeFile(fifo, "at last");
    const caught = stallIn(await said)?.caught ?? [];
    expect(caught[0]?.thread).toContain(`in openat ${fifo}`);
    const stack = caught.findLast((sighting) => sighting.stack !== undefined);
    expect(stack?.stack?.join("\n")).toMatch(/^readsAFileThatWaits /mu);
    // As above, for six seconds.
}, 30_000);
