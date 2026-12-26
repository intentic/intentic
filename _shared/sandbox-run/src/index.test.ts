import { readFileSync } from "node:fs";
import {
    baseDigestOf,
    defaultSandboxSwapGib,
    gpuProbePassed,
    hostRuntimeOf,
    LOCAL_SANDBOX_MEMORY,
    localDaemonPort,
    localSandboxCpus,
    localSandboxMemory,
    localSandboxMemorySwap,
    OPTIONAL_DIRECTIVES,
    OVERLAY_RUNTIME_ENV,
    parseNulEnv,
    REPLAY_ENV,
    REPLAY_SECRET_ENV,
    replayableEnv,
    runtimeDirectivesOf,
    SANDBOX_CONTAINER_PREFIX,
    SANDBOX_TUNNEL_PREFIX,
    type SandboxRun,
    sandboxNames,
    sandboxRunArgv,
    sandboxRunCommand,
} from "./index.js";

// The whole argv of every shape is held to golden/run-argv.json (compose.test.ts); here are the rules behind it.

const argvOf = (run: Partial<SandboxRun>): string[] => sandboxRunArgv({ names: sandboxNames("abc-123"), image: "img:1", baseImage: "img:1", ...run });
const after = (argv: readonly string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1];

// The name and port facts ic and the desktop app spell again in Rust, each held to this one record by a test of its own.
// SAFETY: the fixture is this package's own file, and the tests below compare every field this type names against code.
const SHARED = JSON.parse(readFileSync(new URL("./names.fixture.json", import.meta.url), "utf8")) as {
    readonly containerPrefix: string;
    readonly tunnelPrefix: string;
    readonly slug: string;
    readonly names: ReturnType<typeof sandboxNames>;
    readonly portBands: Record<"daemonLoopback" | "syncSsh", { readonly base: number; readonly span: number }>;
};

test("the names every language spells are the ones the shared record holds", () => {
    expect([SANDBOX_CONTAINER_PREFIX, SANDBOX_TUNNEL_PREFIX]).toEqual([SHARED.containerPrefix, SHARED.tunnelPrefix]);
    expect(sandboxNames(SHARED.slug)).toEqual(SHARED.names);
});

test("the daemon's loopback ports stay in the band the record names, clear of the sync SSH one", () => {
    const { daemonLoopback, syncSsh } = SHARED.portBands;
    const last = daemonLoopback.base + daemonLoopback.span - 1;
    expect(["000000aaaaaa", "000f9f000000", "000fa0000000"].map((id) => localDaemonPort(id))).toEqual([daemonLoopback.base, last, daemonLoopback.base]);
    expect(syncSsh.base + syncSsh.span).toBeLessThanOrEqual(daemonLoopback.base);
});

// An 18g cap on rog paged 33 GB at ~7 GB a minute (2026-11-05): half the cap was over a minute of thrashing, so the default
// is a quarter of it, 1 to 4 GiB, the same table as the sandbox's entrypoint and ic's copy. Never none: a no-swap cgroup
// livelocks instead of meeting its OOM killer.
test.each([[1, 1], [4, 1], [5, 2], [7, 2], [8, 2], [12, 3], [13, 4], [64, 4]] as const)("a %ig cap may page %i GiB by default", (cap, swap) => {
    expect(defaultSandboxSwapGib(cap)).toBe(swap);
    expect(localSandboxMemorySwap(`${cap}g`, "")).toBe(`${cap + swap}g`);
});

// Intentic OS logs to journald by default, which refused a first start there (2026-12-23): "unknown log opt 'max-file'".
test("the log options come after the driver they belong to, never left to the host's default", () => {
    const argv = argvOf({});
    expect(argv.indexOf("--log-driver=json-file")).toBeGreaterThan(-1);
    expect(argv.indexOf("--log-opt")).toBeGreaterThan(argv.indexOf("--log-driver=json-file"));
});

test("an owner's swap ask is the swap alone, added to the cap, and a recreate carries it", () => {
    const env = replayableEnv([["SANDBOX_MEMORY", "18g"], ["SANDBOX_SWAP", "3g"]]);
    const argv = argvOf({ memory: "18g", env });
    expect([after(argv, "--memory"), after(argv, "--memory-swap")]).toEqual(["18g", "21g"]);
    // On the container once, never twice: ic stamps it only on a run line that lacks it.
    expect(argv.filter((arg) => arg.startsWith("SANDBOX_SWAP="))).toEqual(["SANDBOX_SWAP=3g"]);
});

test("a malformed cap, swap or CPU ask stops the run by name rather than falling back to another number", () => {
    for (const bad of ["-1", "512m", "10G", "10.5g", "", "ten"]) {
        expect(() => localSandboxMemorySwap(bad), bad).toThrowError(/whole GiB/u);
    }
    for (const bad of ["0g", "2", "1.5g", "2G", "-1"]) {
        expect(() => localSandboxMemorySwap("18g", bad), bad).toThrowError(/SANDBOX_SWAP/u);
    }
    for (const bad of ["10", "10G", "10gb", "10.5g", "-4g", "10 g"]) {
        expect(() => localSandboxMemory(0, bad), bad).toThrowError(/SANDBOX_MEMORY/u);
    }
    for (const bad of ["0", "0.5", "four", "-2"]) {
        expect(() => localSandboxCpus(8, bad), bad).toThrowError(/SANDBOX_CPUS/u);
    }
});

const GIB = 1024 ** 3;
// What a 20GB .wslconfig guest really has, by its /proc/meminfo.
const WSL_GUEST = 20479632 * 1024;
test.each([
    ["the machine less the host's reserve", 32 * GIB, undefined, "29g"],
    ["measured, not the round number its config asks for", WSL_GUEST, undefined, "16g"],
    ["never so small the image's own toolchain cannot work", 5 * GIB, undefined, "4g"],
    ["an empty ask as none", WSL_GUEST, "", "16g"],
    ["an ask for less", WSL_GUEST, "5g", "5g"],
    ["an ask into the reserve and past the engine", WSL_GUEST, "32g", "32g"],
    ["an ask raised to the floor", WSL_GUEST, "1g", "4g"],
    ["an ask on a machine nobody measured", 0, "12g", "12g"],
    ["the fallback for a machine nobody measured", 0, undefined, LOCAL_SANDBOX_MEMORY],
    ["the fallback for a broken reading", Number.NaN, undefined, LOCAL_SANDBOX_MEMORY],
])("the memory cap is %s", (_rule, total, asked, cap) => {
    expect(localSandboxMemory(total, asked)).toBe(cap);
});

test("a CPU ask is whole cores, held to the engine's own count, and none means every core", () => {
    expect([localSandboxCpus(8), localSandboxCpus(8, ""), localSandboxCpus(8, " 4 ")]).toEqual([undefined, undefined, "4"]);
    // A cap the engine cannot honour is docker's "invalid range" at launch: a whole recreate lost to a typo.
    expect(localSandboxCpus(8, "16")).toBe("8");
    expect(localSandboxCpus(0, "16")).toBe("16");
});

test("a multi-line value reaches the emitted command as one quoted word", () => {
    const command = sandboxRunCommand({ names: sandboxNames("a"), image: "i", baseImage: "i", env: [["KEY", "first\nit's $second"]] });
    expect(command).toContain(`-e 'KEY=first\nit'\\''s $second' i`);
});

test("parseNulEnv keeps multi-line values whole and values containing '='", () => {
    expect(parseNulEnv("A=1\0KEY=l1\nl2\0B=x=y\0")).toEqual([
        ["A", "1"],
        ["KEY", "l1\nl2"],
        ["B", "x=y"],
    ]);
});

// What the runner decides per run would freeze at the first container's answer if it were replayed.
test("replayableEnv keeps the allowlist in its own order, and never an empty value or what the runner stamps", () => {
    const stamps = ["SANDBOX_IMAGE", "SANDBOX_CHANNEL", "SANDBOX_PREVIOUS_IMAGE", OVERLAY_RUNTIME_ENV, ...OPTIONAL_DIRECTIVES.map((entry) => entry.env)];
    const replayed = replayableEnv([
        ...stamps.map((name): [string, string] => [name, "x"]),
        ["PATH", "/usr/bin"],
        ["SANDBOX_PROJECT_DIR", "/work/my-app"],
        ["OWNER_EMAIL", "a@b.c"],
        ["CONNECT_TOKEN", ""],
        ["AGENT_AUTH_DIR", "/agent-auth"],
    ]);
    expect(replayed).toEqual([
        ["AGENT_AUTH_DIR", "/agent-auth"],
        ["OWNER_EMAIL", "a@b.c"],
        ["SANDBOX_PROJECT_DIR", "/work/my-app"],
    ]);
});

// Unmarked, a credential would reach every process the daemon starts.
test("every replayed token and grant is marked a credential, to be sealed at boot", () => {
    expect(REPLAY_ENV.filter((name) => /TOKEN|GRANT|SECRET|PASSWORD/u.test(name) !== REPLAY_SECRET_ENV.has(name))).toEqual([]);
});

test("runtime directives pass an allowlist, whoever asks; anything else stops the recreate by name", () => {
    expect(runtimeDirectivesOf("FROM base\n# intentic:runtime --device=/dev/net/tun --cap-add=NET_ADMIN\nRUN true")).toEqual(["--device=/dev/net/tun", "--cap-add=NET_ADMIN"]);
    expect(runtimeDirectivesOf("FROM base\nRUN true")).toEqual([]);
    expect(() => runtimeDirectivesOf("# intentic:runtime --privileged --cap-add=SYS_PTRACE")).toThrowError(/--cap-add=SYS_PTRACE/u);
    expect(hostRuntimeOf(" --privileged --gpus=all --privileged")).toEqual(["--privileged", "--gpus=all"]);
    expect(hostRuntimeOf("  ")).toEqual([]);
    // A directive line is split on spaces, so only the one-word spelling can be allowed.
    expect(() => hostRuntimeOf("--gpus all")).toThrowError(/SANDBOX_RUNTIME/u);
});

// The env stamp is what lets the daemon tell "not rebuilt yet" from "this machine cannot"; driven off the table so a new
// row is covered by itself.
test.each(OPTIONAL_DIRECTIVES)("a host that cannot honour $token loses the flag, not the sandbox", ({ token, env }) => {
    for (const asked of ["runtime", "hostRuntime"] as const) {
        expect(argvOf({ [asked]: [token] })).toEqual(expect.arrayContaining([token, `${env}=all`]));
        const dropped = argvOf({ [asked]: ["--privileged", token], unsupported: [token, "--privileged"] });
        expect(dropped).toEqual(expect.arrayContaining(["--privileged", `${env}=unsupported`]));
        expect(dropped).not.toContain(token);
    }
    // An extra never wanted must not read as one denied.
    expect(argvOf({ unsupported: [token] }).join(" ")).not.toContain(env);
});

// `docker inspect` cannot say whether the overlay demanded a privilege or the owner did, so the overlay's half is stamped.
test("a directive two askers want rides once, and only the overlay's is stamped as its own", () => {
    const both = argvOf({ runtime: ["--privileged"], hostRuntime: ["--privileged", "--gpus=all"] });
    expect(both.filter((arg) => arg === "--privileged")).toHaveLength(1);
    expect(both).toContain(`${OVERLAY_RUNTIME_ENV}=--privileged`);
    expect(argvOf({ hostRuntime: ["--privileged"] }).join(" ")).not.toContain(OVERLAY_RUNTIME_ENV);
});

test("only a digest docker would print is stamped as the base's", () => {
    const digest = `sha256:${"ab".repeat(32)}`;
    expect(baseDigestOf(` ${digest}\n`)).toBe(digest);
    expect([undefined, "sha256:abc", `ghcr.io/intentic/sandbox@${digest}`].map((value) => baseDigestOf(value))).toEqual([undefined, undefined, undefined]);
});

test.each([
    [0, "GPU 0: NVIDIA (UUID: GPU-abcd)", true],
    [1, "GPU 0: NVIDIA (UUID: GPU-abcd)", false],
    [0, '{"nvidia": {}}', false],
    [0, "WARNING: GPU-accelerated runtime not configured\nNo devices were found", false],
])("the GPU probe passes on a listed device alone: exit %i, %s", (code, stdout, passed) => {
    expect(gpuProbePassed(code, stdout)).toBe(passed);
});
