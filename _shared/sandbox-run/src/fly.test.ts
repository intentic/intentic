import { flyBuildMachineConfig, flyMachineConfig } from "./fly.js";

// The whole config, exactly: nothing on Fly routes to a hosted machine, so a `services` or `checks` in it would open or
// report a door nobody uses.
test("a hosted sandbox is one guest on one volume, stamped with its overlay, and an empty secret shadows nothing", () => {
    const config = flyMachineConfig({
        name: "intentic-sbx-abc123",
        image: "registry.fly.io/intentic-sbx-abc123:env-0123",
        baseImage: "ghcr.io/intentic/sandbox:stable",
        environmentHash: "a".repeat(64),
        guest: { cpuKind: "performance", cpus: 2, memoryMb: 8192 },
        volumeId: "vol_123",
        env: [
            ["CONNECT_TOKEN", "t0k"],
            ["SYNC_PAIR_TOKEN", ""],
        ],
    });
    expect(config).toEqual({
        image: "registry.fly.io/intentic-sbx-abc123:env-0123",
        guest: { cpu_kind: "performance", cpus: 2, memory_mb: 8192 },
        env: {
            SANDBOX_NAME: "intentic-sbx-abc123",
            SANDBOX_IMAGE: "registry.fly.io/intentic-sbx-abc123:env-0123",
            SANDBOX_BASE_IMAGE: "ghcr.io/intentic/sandbox:stable",
            SANDBOX_ENVIRONMENT_HASH: "a".repeat(64),
            SANDBOX_VM: "1",
            SANDBOX_GPU: "unsupported",
            CONNECT_TOKEN: "t0k",
        },
        mounts: [{ volume: "vol_123", path: "/data" }],
        restart: { policy: "on-failure", max_retries: 3 },
        auto_destroy: false,
    });
});

test("a builder runs the script once, on its files, with no volume and no restart", () => {
    const content = "FROM ghcr.io/intentic/sandbox:stable\n# zażółć\n";
    const config = flyBuildMachineConfig({
        image: "moby/buildkit:v0.20.2",
        guest: { cpuKind: "shared", cpus: 2, memoryMb: 4096 },
        files: [{ path: "/build/Dockerfile", content }],
        entrypoint: ["/bin/sh", "/build/run.sh"],
        env: [
            ["PLATFORM_URL", "https://api.test"],
            ["EMPTY", ""],
        ],
    });
    expect(config).toEqual({
        image: "moby/buildkit:v0.20.2",
        guest: { cpu_kind: "shared", cpus: 2, memory_mb: 4096 },
        env: { PLATFORM_URL: "https://api.test" },
        mounts: [],
        restart: { policy: "no" },
        auto_destroy: false,
        init: { entrypoint: ["/bin/sh", "/build/run.sh"] },
        files: [{ guest_path: "/build/Dockerfile", raw_value: btoa(String.fromCharCode(...new TextEncoder().encode(content))) }],
    });
});
