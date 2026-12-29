import type { Config } from "../../env.config.js";
import { testConfig } from "../../env.config.testing.js";
import { listenHost, localContractComplaints, profileTraits } from "./profile.js";

const withSandbox = (overrides: Partial<Config["sandbox"]>, rest: Partial<Config> = {}): Config => ({
    ...testConfig,
    ...rest,
    sandbox: { ...testConfig.sandbox, ...overrides },
});

test("a runner is a container that does nothing by itself for a person, runs no extension host, and writes no main line, which a local folder does", () => {
    expect(profileTraits(withSandbox({}), true)).toEqual({
        ...profileTraits(withSandbox({})),
        residentAutomation: false,
        ownsMainLines: false,
        extensionHost: false,
    });
    expect(profileTraits(withSandbox({ profile: "local" })).ownsMainLines).toBe(true);
});

// The schema default says "the operator chose nothing", which for a process on someone's own machine must
// mean loopback: the collapse is the local profile's safety default, not a preference.
test("listenHost collapses the container default onto loopback for the local profile", () => {
    expect(listenHost(withSandbox({ profile: "local", host: "0.0.0.0" }))).toBe("127.0.0.1");
    expect(listenHost(withSandbox({ profile: "local", host: "::1" }))).toBe("::1");
});

// Each contradiction is named separately: the operator fixing one must not discover the next on the
// following restart.
test("the local floor refuses every env that contradicts a loopback-only daemon, all at once", () => {
    const complaints = localContractComplaints(
        withSandbox(
            { profile: "local", host: "192.168.1.10", publicUrl: "https://sandbox-x.example.dev" },
            { connectToken: "ict_x", platform: { url: "https://platform.example.dev", publicKey: "", identityKey: "", publicKeyPq: "", identityKeyPq: "" } },
        ),
    );
    expect(complaints).toHaveLength(4);
    expect(complaints.join("\n")).toContain("SANDBOX_HOST");
    expect(complaints.join("\n")).toContain("CONNECT_TOKEN");
    expect(complaints.join("\n")).toContain("SANDBOX_PUBLIC_URL");
    expect(complaints.join("\n")).toContain("PLATFORM_URL");
});
