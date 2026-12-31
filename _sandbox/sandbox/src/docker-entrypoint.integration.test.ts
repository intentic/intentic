import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { defaultSandboxSwapGib } from "@intentic/sandbox-run";
import { ALLOCATOR_ENV, COMPILE_CACHE_ENV, DAEMON_MALLOC_CONF } from "./bootstrap/daemon-env.js";
import { workloadMemoryMax } from "./system/resources/memory-records.js";
import { processLimits } from "./system/resources/limits/process-limits.js";

const entrypoint = readFileSync(fileURLToPath(new URL("../docker-entrypoint.sh", import.meta.url)), "utf8");
// The one-line helpers the sections below share, and where the sections run here end: before sshd, which no test starts.
const helpers = (entrypoint.match(/^(?:cgroup_get|has_word|cgroup_set)\(\) .*$/gmu) ?? []).join("\n");
const beforeSshd = entrypoint.indexOf("# SSHD, BESIDE THE REST OF THE START");

/* The heap and the memory.high brake are sized from what the box HAS, and an owner's cap past the engine never binds. */
describe(`entrypoint memory sizing`, () => {
    const GIB = 1024 ** 3;
    // The WSL guest's MemTotal behind a 20 GB .wslconfig, in KiB.
    const GUEST_KIB = 20_479_632;
    const sizing = `${helpers}\n${entrypoint.slice(entrypoint.indexOf("heap_mb=1536"), beforeSshd)}`;
    // The sizing lines run against a staged memory.max, memory.high and meminfo; answers the heap and the brake written.
    const size = (memoryMax: string, engineKib: number): { heapMb: number; high: string } => {
        const dir = mkdtempSync(join(tmpdir(), "entrypoint-"));
        writeFileSync(join(dir, "memory.max"), `${memoryMax}\n`);
        writeFileSync(join(dir, "memory.high"), "max\n");
        writeFileSync(join(dir, "meminfo"), `MemTotal:       ${engineKib} kB\nMemFree:          812344 kB\n`);
        // The whole cgroup root is staged, never only the files named: the slice also holds the daemon's own cgroup
        // setup, which run against the real root would move this machine's processes.
        const script = sizing.replaceAll("/sys/fs/cgroup", dir).replaceAll("/proc/meminfo", join(dir, "meminfo"));
        const run = spawnSync("sh", ["-ec", `${script}\necho "$heap_mb"`], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "" } });
        return { heapMb: Number(run.stdout.trim()), high: readFileSync(join(dir, "memory.high"), "utf8").trim() };
    };
    // The script's own integer order: divide by 100, then take the percentage.
    const brake = (bytes: number): string => String(Math.floor(bytes / 100) * 90);

    it(`sizes from the cap where the cap binds`, () => {
        expect(size(String(16 * GIB), GUEST_KIB)).toEqual({ heapMb: 3072, high: brake(16 * GIB) });
    });

    it(`sizes from the engine where the cap is past it`, () => {
        expect(size(String(64 * GIB), GUEST_KIB).high).toBe(brake(GUEST_KIB * 1024));
        // A small engine under a big cap: a quarter of the engine's 4 GiB, not of the 64 nobody has.
        expect(size(String(64 * GIB), 4 * 1024 * 1024)).toEqual({ heapMb: 1024, high: brake(4 * GIB) });
    });

    it(`leaves an uncapped box on the middle heap and unbraked`, () => {
        expect(size("max", GUEST_KIB)).toEqual({ heapMb: 1536, high: "max" });
    });
});

/* What a start breaks on when the lines trade places, in the part of the script no test can run. */
test.each([
    // Fly starts the image in /work, which a hosted machine replaces with a link onto its volume: left first, entered after.
    ["leaves /work before replacing it", "    cd /\n", "rm -rf /work"],
    ["enters /work once it is the volume's", "ln -s /data/work /work", "    cd /work\n"],
    // sshd starts the file sync agent, which reads its scan caches as it opens.
    ["links Mutagen's caches before sshd", 'ln -s "$mutagen_caches" /root/.mutagen/caches', "/usr/sbin/sshd"],
    // An engine from before 2026-11-03 put WSL's GPU libraries on the whole container's library path.
    ["takes WSL's GPU libraries off the path before sshd", "grep -vxE '/usr/lib/wsl/lib/?'", "/usr/sbin/sshd"],
])("the entrypoint %s", (_name, first, second) => {
    const at = entrypoint.indexOf(first);
    expect(at).toBeGreaterThan(-1);
    expect(entrypoint.indexOf(second)).toBeGreaterThan(at);
});

// Mutagen renames its agent from $HOME into `.mutagen/agents`: a whole `.mutagen` on another volume fails that rename with
// EXDEV, and no sync session can start.
it("the entrypoint keeps only Mutagen's caches on /history, never the folder it installs its agent into", () => {
    expect(entrypoint).not.toMatch(/ln -s \S+ \/root\/\.mutagen(\s|$)/);
});

/* What the script hands the daemon under names the daemon's own modules spell too: they are taken back off its children, so
   a name only one side changed would put the daemon's allocator or compile cache into every shell. */
describe(`entrypoint's names shared with the daemon`, () => {
    const exec = entrypoint.indexOf("exec /opt/sandbox/netd/intentic-netd");

    it(`exports the compile cache, the allocator and its settings before the daemon starts, the allocator only after sshd`, () => {
        for (const line of [`export ${COMPILE_CACHE_ENV}="$node_compile_cache"`, `export ${ALLOCATOR_ENV}="$daemon_allocator"`, `export MALLOC_CONF="${DAEMON_MALLOC_CONF}"`]) {
            expect([line, entrypoint.indexOf(line) > -1 && entrypoint.indexOf(line) < exec]).toEqual([line, true]);
        }
        expect(entrypoint.indexOf(`export LD_PRELOAD="$daemon_allocator"`)).toBeGreaterThan(entrypoint.indexOf("/usr/sbin/sshd"));
    });

    it(`reads ahead the entry Node keeps the daemon's bundle under`, () => {
        // An ES module's kind is the byte 1. A Node that names its entries otherwise fails here, not silently in a start.
        const entryOf = (path: string): string =>
            crc32(pathToFileURL(path).href, crc32(Buffer.of(1)))
                .toString(16)
                .padStart(8, "0");
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "entrypoint-compiled-")));
        const [module, cache] = [join(dir, "main.mjs"), join(dir, "cache")];
        writeFileSync(module, "export const answer = () => 42;\n");
        expect(spawnSync("node", [module], { stdio: "ignore", env: { PATH: process.env["PATH"] ?? "", NODE_COMPILE_CACHE: cache } }).status).toBe(0);
        expect(readdirSync(cache).flatMap((version) => readdirSync(join(cache, version)))).toEqual([entryOf(module)]);
        const bundle = /^exec .*\s(\/\S+\/main\.js)\b/mu.exec(entrypoint)?.[1] ?? "";
        expect(entrypoint).toContain(`/cache/node-compile/*/${entryOf(bundle)}`);
    });
});

/* The cgroup section runs against a staged root, and against a staged mount table and namespace beside it: the root's
   cgroup2 mount as Docker made it (read-write when privileged, read-only otherwise) and this container's own cgroup. */
const cgroupSetup = (): string => `${helpers}\n${entrypoint.slice(entrypoint.indexOf("cgroup_root=/sys/fs/cgroup"), beforeSshd)}`;
// Where the staged mount table and namespace file live: beside the root, never inside it, as /proc is beside /sys.
const proc = (root: string) => ({ mounts: `${root}.mounts`, self: `${root}.self-cgroup` }) as const;
const stageMount = (root: string, options: string, self = "/"): void => {
    writeFileSync(proc(root).mounts, `proc /proc proc rw,nosuid 0 0\ncgroup ${root} cgroup2 ${options},nosuid,nodev,noexec,relatime,nsdelegate 0 0\n`);
    writeFileSync(proc(root).self, `0::${self}\n`);
};
const cgroupScript = (setup: string, root: string): string =>
    setup.replaceAll("/sys/fs/cgroup", root).replaceAll("/proc/mounts", proc(root).mounts).replaceAll("/proc/self/cgroup", proc(root).self);

/* The daemon's own cgroup, run against a staged root: every process of the root moves to `workload` first, controllers
   open for the children, and the daemon's leaf keeps its memory resident at a larger cpu and io weight. */
describe(`entrypoint daemon cgroup`, () => {
    const setup = cgroupSetup();
    const stage = (controllers: string): string => {
        const root = mkdtempSync(join(tmpdir(), "entrypoint-cgroup-"));
        writeFileSync(join(root, "cgroup.controllers"), `${controllers}\n`);
        writeFileSync(join(root, "cgroup.subtree_control"), "");
        writeFileSync(join(root, "cgroup.procs"), "1\n7\n");
        stageMount(root, "rw");
        return root;
    };
    // Answers what the setup printed: the container log it would land in.
    const run = (root: string): string =>
        spawnSync("sh", ["-ec", cgroupScript(setup, root)], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "" } }).stderr;
    const read = (path: string): string => readFileSync(path, "utf8").trim();

    it(`keeps the daemon resident and weighted above its workload, once the root is emptied into a leaf`, () => {
        const root = stage("cpuset cpu io memory pids");
        run(root);
        // In the half that is not agents' commands: a cgroup with children takes no process itself.
        expect(read(join(root, "workload", "own", "cgroup.procs"))).toBe("7");
        expect(existsSync(join(root, "workload", "cgroup.procs"))).toBe(false);
        expect(read(join(root, "cgroup.subtree_control"))).toBe("+memory");
        expect(read(join(root, "daemon", "memory.swap.max"))).toBe("0");
        expect(read(join(root, "daemon", "cpu.weight"))).toBe("1000");
        expect(read(join(root, "daemon", "io.weight"))).toBe("default 1000");
    });

    // A kernel without iocost has no io.weight: the daemon keeps every other knob, and the log hears nothing of it.
    it(`keeps the other knobs, silently, where the kernel lacks one`, () => {
        const root = stage("cpuset cpu io memory pids");
        mkdirSync(join(root, "daemon", "io.weight"), { recursive: true });
        expect(run(root)).toBe("");
        expect(read(join(root, "daemon", "memory.swap.max"))).toBe("0");
        expect(read(join(root, "daemon", "cpu.weight"))).toBe("1000");
    });

    it(`touches nothing where cgroup2 offers no memory controller`, () => {
        const root = stage("cpuset cpu pids");
        mkdirSync(join(root, "daemon"));
        run(root);
        expect(() => read(join(root, "daemon", "memory.swap.max"))).toThrow();
        expect(read(join(root, "cgroup.subtree_control"))).toBe("");
    });
});

/* A root that keeps refusing the memory controller (a process the move missed holds it, EBUSY): tried again, and said. */
describe(`entrypoint daemon cgroup, refused`, () => {
    const setup = cgroupSetup();

    it(`tries the controllers again, then says the daemon is not yet kept out of swap`, () => {
        const root = mkdtempSync(join(tmpdir(), "entrypoint-cgroup-"));
        writeFileSync(join(root, "cgroup.controllers"), "cpu io memory\n");
        writeFileSync(join(root, "cgroup.procs"), "1\n");
        // A directory where the control file should be: every write to it fails, as EBUSY would.
        mkdirSync(join(root, "cgroup.subtree_control"));
        stageMount(root, "rw");
        const script = cgroupScript(setup, root);
        mkdirSync(join(root, "daemon", "memory.swap.max"), { recursive: true });
        const run = spawnSync("sh", ["-ec", script], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "" } });
        expect(run.status).toBe(0);
        expect(run.stderr).toBe("intentic: the daemon's cgroup is not yet kept out of swap; the daemon tries again once it starts\n");
    });
});

/* Docker mounts cgroup2 read-only in a container it does not run privileged, as every compose sandbox is: root passed
   `[ -w ]` there and every write after it failed in silence, so the daemon's heap was free to swap (2026-10-27). */
describe(`entrypoint cgroup filesystem, read-only`, () => {
    const setup = cgroupSetup();
    // A `mount` ahead of the real one on PATH: notes what it was asked, then does what the kernel would, or refuses.
    const stub = (root: string, allowed: boolean) => {
        const bin = mkdtempSync(join(tmpdir(), "entrypoint-bin-"));
        const asked = join(bin, "asked");
        const outcome = allowed ? `sed -i 's/ cgroup2 ro,/ cgroup2 rw,/' "${proc(root).mounts}"` : "exit 32";
        writeFileSync(join(bin, "mount"), `#!/bin/sh\necho "$*" >> "${asked}"\n${outcome}\n`, { mode: 0o755 });
        return { bin, asked };
    };
    const stage = (self: string): string => {
        const root = mkdtempSync(join(tmpdir(), "entrypoint-cgroup-"));
        writeFileSync(join(root, "cgroup.controllers"), "cpu io memory\n");
        writeFileSync(join(root, "cgroup.subtree_control"), "");
        writeFileSync(join(root, "cgroup.procs"), "1\n7\n");
        stageMount(root, "ro", self);
        return root;
    };
    const run = (root: string, bin: string) =>
        spawnSync("sh", ["-ec", cgroupScript(setup, root)], { encoding: "utf8", env: { PATH: `${bin}:${process.env["PATH"] ?? ""}` } });
    const warning = /is read-only in this container, so the daemon's heap is not kept out of swap/u;

    it(`remounts it read-write in the container's own cgroup namespace, and the daemon gets its leaf`, () => {
        const root = stage("/");
        const { bin, asked } = stub(root, true);
        const ran = run(root, bin);
        expect(ran.status).toBe(0);
        expect(readFileSync(asked, "utf8")).toBe(`-o remount,rw ${root}\n`);
        expect(ran.stderr).toBe("");
        expect(readFileSync(join(root, "daemon", "memory.swap.max"), "utf8").trim()).toBe("0");
    });

    it(`says the heap is not kept out of swap where the remount is refused, and writes nothing`, () => {
        const root = stage("/");
        const ran = run(root, stub(root, false).bin);
        expect(ran.status).toBe(0);
        expect(ran.stderr).toMatch(warning);
        expect(existsSync(join(root, "daemon"))).toBe(false);
        expect(readFileSync(join(root, "cgroup.subtree_control"), "utf8")).toBe("");
    });

    // Under the host's cgroup namespace the root is the host's own, and nothing in it is this container's to move.
    it(`leaves a host namespace's cgroup filesystem as it found it`, () => {
        const root = stage("/system.slice/docker-0123abcd.scope");
        const { bin, asked } = stub(root, true);
        const ran = run(root, bin);
        expect(existsSync(asked)).toBe(false);
        expect(ran.stderr).toMatch(warning);
        expect(existsSync(join(root, "daemon"))).toBe(false);
    });
});

/* THE WORKLOAD LEAF'S BOUNDS (2026-11-05): a runaway grew to 17.6 GB resident and 33 GB of swap in a leaf with neither
   bounded. The shell writes memory-records.ts's formulas again, so these runs hold the two to the same numbers. */
describe(`entrypoint workload bounds`, () => {
    const GIB = 1024 ** 3;
    const setup = cgroupSetup();
    const stage = (cap: string, override?: string) => {
        const root = mkdtempSync(join(tmpdir(), "entrypoint-cgroup-"));
        writeFileSync(join(root, "cgroup.controllers"), "cpu io memory\n");
        writeFileSync(join(root, "cgroup.subtree_control"), "");
        writeFileSync(join(root, "cgroup.procs"), "1\n");
        writeFileSync(join(root, "memory.max"), `${cap}\n`);
        stageMount(root, "rw");
        const overridePath = `${root}.workload-bounds.json`;
        if (override !== undefined) {
            writeFileSync(overridePath, override);
        }
        return { root, overridePath };
    };
    const run = ({ root, overridePath }: { root: string; overridePath: string }, env: Record<string, string> = {}, refuseSwap = false) => {
        if (refuseSwap) {
            // A directory where the control file should be: the write fails, as a kernel refusing it would.
            mkdirSync(join(root, "workload", "memory.swap.max"), { recursive: true });
        }
        const script = cgroupScript(setup, root).replaceAll("/run/intentic/workload-bounds.json", overridePath);
        const ran = spawnSync("sh", ["-ec", script], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", ...env } });
        const read = (file: string): string | undefined => (existsSync(join(root, "workload", file)) ? readFileSync(join(root, "workload", file), "utf8").trim() : undefined);
        if (!refuseSwap) {
            expect([read("../helpers/memory.max") ?? "max", read("../helpers/memory.swap.max")]).toEqual([read("memory.max") ?? "max", read("memory.swap.max")]);
        }
        return { status: ran.status, stderr: ran.stderr, max: read("memory.max"), swap: refuseSwap ? undefined : read("memory.swap.max"), group: read("memory.oom.group") };
    };

    it(`bounds the leaf below the cap and its swap at a quarter of it, at most 4 GiB, by the TypeScript formulas' own numbers`, () => {
        for (const cap of [18 * GIB, 16 * GIB, 4 * GIB, 2 * GIB, 6 * GIB + 512 * 1024 ** 2]) {
            const ran = run(stage(String(cap)));
            expect(ran).toEqual({ status: 0, stderr: "", max: String(workloadMemoryMax(cap)), swap: String(defaultSandboxSwapGib(cap / GIB) * GIB), group: "0" });
        }
        // The incident's own box: an 18 GiB cap leaves the daemon 3.5 GiB, and the leaf 4 GiB of swap where it had 33.
        expect(run(stage(String(18 * GIB)))).toMatchObject({ max: String(14.5 * GIB), swap: String(4 * GIB) });
    });

    it(`takes the swap ic set on the container, and the one it wrote on a live reshape over that`, () => {
        expect(run(stage(String(16 * GIB)), { SANDBOX_SWAP: "2g" }).swap).toBe(String(2 * GIB));
        expect(run(stage(String(16 * GIB), `{"swapGib": 6}\n`), { SANDBOX_SWAP: "2g" }).swap).toBe(String(6 * GIB));
        // Neither may be zero: a leaf with no swap livelocks reclaiming instead of reaching its OOM.
        expect(run(stage(String(16 * GIB), `{"swapGib": 0}`), { SANDBOX_SWAP: "0g" }).swap).toBe(String(4 * GIB));
        expect(run(stage(String(16 * GIB)), { SANDBOX_SWAP: "lots" }).swap).toBe(String(4 * GIB));
    });

    it(`leaves the leaf's memory unbounded where the sandbox has no cap, and still bounds its swap`, () => {
        expect(run(stage("max"))).toEqual({ status: 0, stderr: "", max: undefined, swap: String(GIB), group: "0" });
    });

    it(`says so when the swap bound did not take, and still starts`, () => {
        const ran = run(stage(String(16 * GIB)), {}, true);
        expect(ran.status).toBe(0);
        expect(ran.stderr).toBe("intentic: the workload cgroup's swap is not yet bounded (4 GiB asked); the daemon tries again once it starts\n");
        expect(ran.max).toBe(String(workloadMemoryMax(16 * GIB)));
    });
});

/* How many processes the workload may run (2026-12-31): the shell's numbers are process-limits.ts's. */
describe(`entrypoint process limits`, () => {
    const setup = cgroupSetup();
    const stage = (controllers: string, allowed: string, refused = false) => {
        const root = mkdtempSync(join(tmpdir(), "entrypoint-cgroup-"));
        writeFileSync(join(root, "cgroup.controllers"), `${controllers}\n`);
        writeFileSync(join(root, "cgroup.subtree_control"), "");
        writeFileSync(join(root, "cgroup.procs"), "1\n7\n");
        writeFileSync(join(root, "memory.max"), `${String(16 * 1024 ** 3)}\n`);
        writeFileSync(join(root, "pids.max"), `${allowed}\n`);
        if (refused) {
            // A directory where the control file should be: the write fails, as a kernel refusing it would.
            mkdirSync(join(root, "workload", "agents", "pids.max"), { recursive: true });
        }
        stageMount(root, "rw");
        return root;
    };
    // `machine` is what the kernel allows and how many processors it counts, in place of this one's.
    const run = (root: string, machine: { readonly pidMax: number; readonly threadsMax: number; readonly cores: number }) => {
        writeFileSync(`${root}.pid_max`, `${String(machine.pidMax)}\n`);
        writeFileSync(`${root}.threads-max`, `${String(machine.threadsMax)}\n`);
        writeFileSync(`${root}.cpuinfo`, Array.from({ length: machine.cores }, (_, at) => `processor\t: ${String(at)}\nmodel name\t: any\n`).join("\n"));
        const script = cgroupScript(setup, root)
            .replaceAll("/proc/sys/kernel/pid_max", `${root}.pid_max`)
            .replaceAll("/proc/sys/kernel/threads-max", `${root}.threads-max`)
            .replaceAll("/proc/cpuinfo", `${root}.cpuinfo`);
        const ran = spawnSync("sh", ["-ec", script], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "" } });
        const read = (file: string): string | undefined => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8").trim() : undefined);
        return { status: ran.status, stderr: ran.stderr, read };
    };
    const limitsOf = (read: (file: string) => string | undefined) => ({
        workload: Number(read("workload/pids.max")),
        agents: Number(read("workload/agents/pids.max")),
        engine: Number(read("docker/pids.max")),
    });

    it(`limits the workload, the agents' half of it and nested containers by the TypeScript formula's own numbers`, () => {
        for (const [allowed, machine] of [
            // This workspace's runner; a small laptop's WSL; a container allowed 600, as in the audit that found it.
            ["309356", { pidMax: 4_194_304, threadsMax: 2_062_379, cores: 8 }],
            ["max", { pidMax: 32_768, threadsMax: 31_000, cores: 2 }],
            ["max", { pidMax: 4_194_304, threadsMax: 500_000, cores: 64 }],
            ["600", { pidMax: 4_194_304, threadsMax: 2_062_379, cores: 8 }],
        ] as const) {
            const { status, stderr, read } = run(stage("cpu io memory pids", allowed), machine);
            expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
            expect(limitsOf(read)).toEqual(processLimits(machine.cores, [allowed, String(machine.pidMax), String(machine.threadsMax)]));
        }
    });

    it(`gives each half the memory bounds of the whole, for what sizes itself from its own cgroup`, () => {
        const { read } = run(stage("cpu io memory pids", "max"), { pidMax: 32_768, threadsMax: 31_000, cores: 2 });
        for (const half of ["own", "agents"]) {
            expect(read(`workload/${half}/memory.max`)).toBe(read("workload/memory.max"));
            expect(read(`workload/${half}/memory.swap.max`)).toBe(read("workload/memory.swap.max"));
        }
    });

    it(`keeps the workload the one leaf it was where no cgroup can count processes`, () => {
        const { status, stderr, read } = run(stage("cpu io memory", "max"), { pidMax: 32_768, threadsMax: 31_000, cores: 2 });
        expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
        expect([read("workload/cgroup.procs"), read("workload/pids.max"), read("workload/own/cgroup.procs")]).toEqual(["7", undefined, undefined]);
    });

    it(`says so when the limit did not take, and still starts`, () => {
        const { status, stderr } = run(stage("cpu io memory pids", "max", true), { pidMax: 32_768, threadsMax: 31_000, cores: 2 });
        expect({ status, stderr }).toEqual({
            status: 0,
            stderr: "intentic: the number of processes agents may run is not yet limited; the daemon tries again once it starts\n",
        });
    });
});

/* Behind an HTTP proxy the daemon's own fetch (the privacy gateway's upstream) must use it too (2026-12-02). */
describe(`entrypoint proxy`, () => {
    const block = /^if \[ -n "\$\{HTTPS_PROXY:-\}[^\n]*\n(?:.*\n)*?fi\n/mu.exec(entrypoint)?.[0] ?? "";
    const run = (env: Record<string, string>) => {
        const out = spawnSync("sh", ["-c", `${block}printf '%s|%s|%s' "\${NODE_USE_ENV_PROXY:-}" "\${NO_PROXY:-}" "\${no_proxy:-}"`], { env: { PATH: process.env["PATH"] ?? "", ...env }, encoding: "utf8" });
        const [use = "", upper = "", lower = ""] = out.stdout.split("|");
        return { use, upper, lower };
    };

    it(`turns Node's env proxy on when a proxy is set, keeping loopback and any list already given off it`, () => {
        expect(run({ HTTPS_PROXY: "http://proxy:3128", no_proxy: "internal.example" })).toEqual({
            use: "1",
            upper: "internal.example,localhost,127.0.0.1,::1",
            lower: "internal.example,localhost,127.0.0.1,::1",
        });
    });

    it(`changes nothing without a proxy, and leaves an explicit NODE_USE_ENV_PROXY alone`, () => {
        expect(run({})).toEqual({ use: "", upper: "", lower: "" });
        expect(run({ http_proxy: "http://apt-cache:3142", NODE_USE_ENV_PROXY: "0" })).toEqual({ use: "0", upper: "", lower: "" });
    });
});
