import { sandboxModeEnv } from "./turn-env.js";

test("a hands-off sandbox tells its turns' shells so, for the git shim, and a hands-on one sets nothing", () => {
    expect(sandboxModeEnv("hands-off")).toEqual({ INTENTIC_SANDBOX_MODE: "hands-off" });
    expect(sandboxModeEnv("hands-on")).toEqual({});
});
