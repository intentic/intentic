import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CiDiskReportSchema } from "@intentic/sandbox-contract/schemas/ci-disk";
import type { ExecResult } from "../../sync/exec.js";
import { exec, type FakeComputer, type FakeRunner, fakeSys, runnerPrograms, tempDir, testConfig, testContext } from "../ci-fleet-testing.js";
import { JanitorConfigSchema } from "../janitor/janitor-config.js";
import type { DiskSpace } from "../sys.js";
import { diskLines } from "./disk-report.js";
import { PruneConfigSchema } from "./prune-config.js";
import { runPrunePass } from "./prune.js";
import { DOCKER_TRIM_ARGS } from "./trim.js";

/* The upkeep's passes against a docker that holds what it is given and records what it is asked. The first case is omen's
   from 2026-12-09 to 12-22: a WSL distro, runners busy round the clock, C: filling while the distro's own disk reads
   roomy, and nobody signed in to run anything from Windows. */

const NOW = Date.parse("2026-12-22T05:00:00Z");
const HOUR = 3_600_000;
const GIB = 1024 ** 3;
const BUSY: FakeRunner[] = [{ unit: "actions.runner.intentic-intentic.w1.service", dir: "/r/1", worker: 7 }];

interface FakeImage {
    readonly id: string;
    readonly refs: string[];
    // Hours since it was built and last pulled.
    readonly age: number;
    readonly bytes?: number;
}

interface Options {
    readonly wsl?: boolean;
    readonly free?: number;
    // What a removal or a trim leaves free, in place of nothing changing.
    readonly freeAfter?: number;
    readonly runners?: FakeRunner[];
    readonly images?: FakeImage[];
    readonly usedImages?: string[];
    readonly docker?: (args: readonly string[]) => ExecResult | undefined;
    readonly prune?: Record<string, unknown>;
    readonly dryRun?: boolean;
    readonly root?: string;
}

const setUp = async (options: Options = {}) => {
    const root = options.root ?? tempDir("ci-prune-");
    const drive = options.wsl === true ? "/mnt/c" : "/";
    const space = (gib: number): DiskSpace => ({ freeBytes: gib * GIB, totalBytes: 953 * GIB });
    const disks = new Map([["/", space(750)], [drive, space(options.free ?? 500)]]);
    const images = options.images ?? [];
    const answer = (command: string, args: readonly string[]): ExecResult | undefined => {
        if (command === "fstrim") {
            return exec("/: 43.1 GiB (46294208512 bytes) trimmed\n");
        }
        if (command === "systemctl" && args[0] === "restart") {
            return exec("");
        }
        if (command !== "docker") {
            return undefined;
        }
        const own = options.docker?.(args);
        if (own !== undefined) {
            return own;
        }
        const asked = args.slice(0, 2).join(" ");
        if (asked === "info --format") {
            return exec('[["driver-type","io.containerd.snapshotter.v1"]]\n');
        }
        if (asked === "image ls") {
            return exec(images.map((image) => `${image.id}\n`).join(""));
        }
        if (asked === "image inspect") {
            const at = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();
            return exec(
                images
                    .filter((image) => args.includes(image.id))
                    .map((image) => `${JSON.stringify({ Id: image.id, Created: at(image.age), Size: image.bytes ?? 0, RepoTags: image.refs, Metadata: { LastTagTime: at(image.age) }, Identity: { Pull: [{ Repository: "x" }] } })}\n`)
                    .join(""),
            );
        }
        if (asked === "container ls" && args.includes("-aq")) {
            return exec((options.usedImages ?? []).map((_id, index) => `c${index}\n`).join(""));
        }
        if (asked === "container inspect") {
            return exec((options.usedImages ?? []).map((id) => `${id}\n`).join(""));
        }
        if (asked === "image rm") {
            return exec(args.slice(2).map((name) => `Untagged: ${name}\n`).join(""));
        }
        if (args[0] === "run" && options.freeAfter !== undefined) {
            disks.set(drive, space(options.freeAfter));
        }
        return exec("");
    };
    const computer: FakeComputer & { now: number } = {
        programs: runnerPrograms(options.runners ?? [], answer),
        now: NOW,
        disks,
        dirs: new Map(options.wsl === true ? [["/proc/sys/fs/binfmt_misc", ["WSLInterop-late", "register"]]] : []),
    };
    const sys = fakeSys(computer);
    const config = testConfig({
        prune: PruneConfigSchema.parse({ runnerCache: join(root, "runner-cache"), ...options.prune }),
        janitor: JanitorConfigSchema.parse({ runnersGlob: join(root, "actions-runner-*") }),
    });
    const { context } = await testContext(sys, config);
    const windowsDir = join(root, "windows", "intentic-ci");
    const pass = async () => await runPrunePass(context, { dryRun: options.dryRun ?? false, windowsDir });
    const calls = (): string[] => sys.calls.filter((call) => call[0] === "docker").map((call) => call.slice(1).join(" "));
    const report = (path = join(config.stateDir, "disk-report.json")) => CiDiskReportSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    return { pass, calls, context, sys, computer, disks, space, drive, report, windowsDir, config };
};

const releases = (count: number): FakeImage[] =>
    Array.from({ length: count }, (_unused, index) => ({ id: `sha256:r${index}`, refs: [`ghcr.io/intentic/sandbox:1.${468 - index}.0-amd64`], age: 4 + index, bytes: 12 * GIB }));

test("in a WSL distro with every runner busy, a pass removes superseded releases, trims both disks and reports C:", async () => {
    const { pass, calls, sys, report, windowsDir } = await setUp({ wsl: true, free: 200, freeAfter: 280, runners: BUSY, images: releases(8), usedImages: ["sha256:r5"] });
    const done = await pass();
    expect(calls().filter((call) => call.startsWith("image rm"))).toEqual([
        "image rm ghcr.io/intentic/sandbox:1.465.0-amd64 ghcr.io/intentic/sandbox:1.464.0-amd64 ghcr.io/intentic/sandbox:1.462.0-amd64 ghcr.io/intentic/sandbox:1.461.0-amd64",
    ]);
    expect(calls()).toContain("volume prune -f");
    expect(calls()).toContain("builder prune -f --max-used-space 40GB");
    expect(calls()).toContain(DOCKER_TRIM_ARGS.join(" "));
    expect(sys.calls).toContainEqual(["fstrim", "-v", "/"]);
    expect(done.lines[0]).toBe("start: C: has 200.0 GB free of 953.0 GB; jobs running: 1");
    expect(done.freedBytes).toBe(80 * GIB);
    // Windows' copy, which its side's agent reads with nobody signed in.
    expect(report(join(windowsDir, "disk-report.json"))).toEqual(report());
    expect(report()).toMatchObject({ drive: "C:", freeBytes: 280 * GIB, held: false, version: "1.500.0" });
    expect(report().shortSince).toBeUndefined();
});

test("no pass ever runs docker's own image prune, which breaks a pull, a load or a commit in flight", async () => {
    for (const free of [500, 20]) {
        const { pass, calls } = await setUp({ wsl: true, free, runners: BUSY, images: releases(5) });
        await pass();
        expect(calls().some((call) => /^(?:image|system|container|network) prune/u.test(call))).toBe(false);
        expect(calls().some((call) => /^volume prune -af$/u.test(call) || call.includes("--force"))).toBe(false);
    }
});

test("C: under its line takes everything a job can fetch again, long before the runners are held", async () => {
    const { config, space } = await setUp({ wsl: true });
    const lines = diskLines(space(0).totalBytes, config);
    expect([lines.line, lines.hold].map((bytes) => Math.round(bytes / GIB))).toEqual([143, 48]);
    const { pass, calls, report } = await setUp({ wsl: true, free: 140, runners: BUSY, images: releases(3) });
    const done = await pass();
    expect(calls()).toContain("image rm ghcr.io/intentic/sandbox:1.468.0-amd64 ghcr.io/intentic/sandbox:1.467.0-amd64 ghcr.io/intentic/sandbox:1.466.0-amd64");
    expect(calls()).toContain("builder prune -af");
    expect(done.lines[0]).toBe("start: C: has 140.0 GB free of 953.0 GB, under the 143.0 GB line: taking everything a job can fetch again; jobs running: 1");
    // Nothing came back: the owner is told since when, and the janitor ran ahead of its hour.
    expect(report()).toMatchObject({ shortSince: new Date(NOW).toISOString(), held: false });
    expect(done.lines.some((line) => line.includes("running the janitor"))).toBe(true);
    expect(done.lines.at(-1)).toBe("done: C: has 140.0 GB free of 953.0 GB, still short");
});

test("a standing shortage keeps its beginning across passes, and ends when the drive has room", async () => {
    const { pass, computer, disks, space, drive, report } = await setUp({ wsl: true, free: 100 });
    await pass();
    computer.now += 15 * 60_000;
    await pass();
    expect(report()).toMatchObject({ at: new Date(NOW + 15 * 60_000).toISOString(), shortSince: new Date(NOW).toISOString() });
    disks.set(drive, space(300));
    computer.now += 15 * 60_000;
    await pass();
    expect(report().shortSince).toBeUndefined();
});

test("a docker that does not answer is a failing pass, said since when, and not a quiet one", async () => {
    let up = false;
    const { pass, computer, report, calls } = await setUp({ wsl: true, docker: (args) => (up || args[0] === "run" ? undefined : exec("", null, args[0] === "version" ? "" : "unreachable")) });
    await pass();
    computer.now += 15 * 60_000;
    await pass();
    expect(report()).toMatchObject({ failingSince: new Date(NOW).toISOString(), problem: "docker is not answering" });
    expect(calls().some((call) => call.includes("prune"))).toBe(false);
    up = true;
    await pass();
    expect(report().failingSince).toBeUndefined();
});

test("a step that fails costs that step alone, and a container gone between the list and the reading is no failure", async () => {
    const { pass, calls, report } = await setUp({
        images: releases(5),
        usedImages: ["sha256:r4"],
        docker: (args) =>
            args[0] === "volume" && args[1] === "prune"
                ? exec("", 1, "Error response from daemon: a prune operation is already running\n")
                : args[0] === "container" && args[1] === "inspect"
                  ? exec("sha256:r4\n", 1, "Error response from daemon: No such container: 9f0c\n")
                  : undefined,
    });
    await pass();
    expect(report().problem).toBe("volumes: docker volume prune failed (exit 1): Error response from daemon: a prune operation is already running");
    expect(calls().filter((call) => call.startsWith("image rm"))).toEqual(["image rm ghcr.io/intentic/sandbox:1.465.0-amd64"]);
});

// radarsu-server's standby (2026-12-24): its `api` and `web` start only when it takes over, so no container is theirs.
const STANDBY = "/home/me/stacks/standby";
const standbyRow = ["sha256:pg", "standby", STANDBY, `${STANDBY}/standby.compose.yaml`, ""].join("\t");
const standbyImages: FakeImage[] = [
    { id: "sha256:pg", refs: ["postgres:18"], age: 900 },
    { id: "sha256:api", refs: ["ghcr.io/intentic/api:latest"], age: 90 },
    { id: "sha256:web", refs: ["ghcr.io/intentic/web:latest"], age: 90 },
    { id: "sha256:ingress", refs: ["ghcr.io/intentic/ingress:latest"], age: 500 },
];
const NAMED_BY_STANDBY = "compose -p standby --project-directory /home/me/stacks/standby -f /home/me/stacks/standby/standby.compose.yaml --profile * config --images";
const standbyDocker = (config: ExecResult) => (args: readonly string[]): ExecResult | undefined => {
    if (args[0] === "container" && args[1] === "inspect") {
        return exec(`${standbyRow}\n${standbyRow}\n`);
    }
    if (args[0] === "compose") {
        return config;
    }
    // By name rather than by id: what the stack's file says, resolved by docker, which has never pulled one of them.
    return args[1] === "inspect" && args.includes("ghcr.io/intentic/api:latest")
        ? exec("sha256:api\nsha256:web\nsha256:pg\n", 1, "Error response from daemon: No such image: cloudflare/cloudflared:9\n")
        : undefined;
};

test("an image a compose stack names but has not started stays, on a short drive too", async () => {
    const named = exec("ghcr.io/intentic/api:latest\nghcr.io/intentic/web:latest\npostgres:18@sha256:77f5\ncloudflare/cloudflared:9\n");
    for (const free of [500, 20]) {
        const { pass, calls, report } = await setUp({ free, images: standbyImages, usedImages: ["sha256:pg"], docker: standbyDocker(named) });
        await pass();
        expect(calls().filter((call) => call.startsWith("compose"))).toEqual([NAMED_BY_STANDBY]);
        expect(calls().filter((call) => call.startsWith("image rm"))).toEqual(["image rm ghcr.io/intentic/ingress:latest"]);
        expect(report().problem).toBeUndefined();
    }
});

test("a stack whose file is gone does not stop the upkeep; one that does not answer in time stops the images' step", async () => {
    const gone = await setUp({ images: standbyImages, usedImages: ["sha256:pg"], docker: standbyDocker(exec("", 1, "open /home/me/stacks/standby/standby.compose.yaml: no such file or directory\n")) });
    const done = await gone.pass();
    expect(done.lines).toContain(
        "reading which images the compose stack standby names failed (exit 1): open /home/me/stacks/standby/standby.compose.yaml: no such file or directory; one it has not started counts as unused",
    );
    expect(gone.calls().some((call) => call.startsWith("image rm") && call.includes("ghcr.io/intentic/ingress:latest"))).toBe(true);
    expect(gone.report().problem).toBeUndefined();
    const silent = await setUp({ images: standbyImages, usedImages: ["sha256:pg"], docker: standbyDocker(exec("", null)) });
    await silent.pass();
    expect(silent.calls().some((call) => call.startsWith("image rm"))).toBe(false);
    expect(silent.report().problem).toBe("images: reading which images the compose stack standby names did not finish");
});

test("a job that removes its own container and joins a network before the pass does is no failure", async () => {
    const { pass, report } = await setUp({
        docker: (args) =>
            args[0] === "container" && args[1] === "rm"
                ? exec("9f0c\n", 1, "Error response from daemon: No such container: 1b2d\n")
                : args[0] === "network" && args[1] === "rm"
                  ? exec("", 1, "Error response from daemon: error while removing network: network github_network_ab has active endpoints\n")
                  : undefined,
    });
    await pass();
    expect(report().problem).toBeUndefined();
});

test("containers that cannot be read remove no image: what they use is unknown", async () => {
    const { pass, calls, report } = await setUp({
        images: releases(5),
        usedImages: ["sha256:r4"],
        docker: (args) => (args[0] === "container" && args[1] === "inspect" ? exec("", 1, "Cannot connect to the Docker daemon\n") : undefined),
    });
    await pass();
    expect(calls().some((call) => call.startsWith("image rm"))).toBe(false);
    expect(report().problem).toMatch(/^images: docker container inspect failed/u);
});

test("a native host is judged on / and trims nothing itself", async () => {
    const { pass, sys, report } = await setUp({ free: 400 });
    await pass();
    expect(report().drive).toBe("/");
    expect(sys.calls.some((call) => call.includes("fstrim"))).toBe(false);
});

test("a dry run says what it would remove and changes nothing", async () => {
    const root = tempDir("ci-prune-");
    const cache = join(root, "runner-cache");
    mkdirSync(cache);
    const old = (NOW - 20 * 24 * HOUR) / 1000;
    writeFileSync(join(cache, "actions-runner-linux-x64-2.328.0.tar.gz"), "x");
    utimesSync(join(cache, "actions-runner-linux-x64-2.328.0.tar.gz"), old, old);
    writeFileSync(join(cache, "actions-runner-linux-x64-2.329.0.tar.gz"), "x");
    const { pass, calls, config, sys } = await setUp({ root, wsl: true, dryRun: true, images: releases(4) });
    const done = await pass();
    expect(done.lines).toEqual(
        expect.arrayContaining([
            "would remove image ghcr.io/intentic/sandbox:1.465.0-amd64 (12.0 GB): newer releases superseded it",
            "would run: docker volume prune -f",
            `would run: rm -f -- ${join(cache, "actions-runner-linux-x64-2.328.0.tar.gz")}`,
        ]),
    );
    expect(calls().some((call) => /prune| rm |^run/u.test(call))).toBe(false);
    expect(sys.calls.some((call) => call[0] === "fstrim")).toBe(false);
    expect(readdirSync(cache)).toHaveLength(2);
    expect(existsSync(join(config.stateDir, "disk-report.json"))).toBe(false);
});

test("a real pass drops the superseded tarball, and restarts docker for its daemon.json once no job runs", async () => {
    const root = tempDir("ci-prune-");
    const cache = join(root, "runner-cache");
    mkdirSync(cache);
    const old = (NOW - 20 * 24 * HOUR) / 1000;
    writeFileSync(join(cache, "actions-runner-linux-x64-2.328.0.tar.gz"), "x");
    utimesSync(join(cache, "actions-runner-linux-x64-2.328.0.tar.gz"), old, old);
    writeFileSync(join(cache, "actions-runner-linux-x64-2.329.0.tar.gz"), "x");
    const { pass, sys, context } = await setUp({ root });
    writeFileSync(join(context.config.stateDir, "docker-restart-pending"), "");
    await pass();
    expect(readdirSync(cache)).toEqual(["actions-runner-linux-x64-2.329.0.tar.gz"]);
    expect(sys.calls).toContainEqual(["systemctl", "restart", "docker"]);
    expect(existsSync(join(context.config.stateDir, "docker-restart-pending"))).toBe(false);
});

test("what is not CI's is named and left", async () => {
    const { pass, calls, report } = await setUp({
        docker: (args) =>
            args[0] === "container" && args[1] === "ls" && args.includes("status=exited")
                ? exec("a\t2026-12-01 10:00:00 +0000 UTC\tmy-notes-db\tpostgres:18\t\t\t\n")
                : args[0] === "volume" && args[1] === "ls"
                  ? exec("my-data\nintentic-history-winsmoke\n")
                  : undefined,
    });
    await pass();
    expect(calls().some((call) => call.startsWith("container rm"))).toBe(false);
    expect(report().leftAlone).toEqual(["1 stopped container(s) that are not CI's: my-notes-db", "1 unused named volume(s) that are not CI's: my-data"]);
});

test("switched off, a pass is refused in words", async () => {
    const { pass } = await setUp({ prune: { run: false } });
    await expect(pass()).rejects.toThrow(/switched off on this computer/u);
});
