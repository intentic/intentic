import { leanRustEnv, rustIncrementalEnv, sandboxModeEnv } from "./turn-env.js";

test("lean Rust builds ask for line tables in the dev and test profiles, and set nothing when off", () => {
    expect(leanRustEnv(true)).toEqual({ CARGO_PROFILE_DEV_DEBUG: "line-tables-only", CARGO_PROFILE_TEST_DEBUG: "line-tables-only" });
    expect(leanRustEnv(false)).toEqual({});
});

test("turning Rust incremental compilation off sets CARGO_INCREMENTAL=0, and nothing when left on", () => {
    expect(rustIncrementalEnv(true)).toEqual({ CARGO_INCREMENTAL: "0" });
    expect(rustIncrementalEnv(false)).toEqual({});
});

test("a hands-off sandbox tells its turns' shells so, for the git shim, and a hands-on one sets nothing", () => {
    expect(sandboxModeEnv("hands-off")).toEqual({ INTENTIC_SANDBOX_MODE: "hands-off" });
    expect(sandboxModeEnv("hands-on")).toEqual({});
});
