import { distroVars, stderrBlocks } from "./distros.js";

test("a stop is told apart from the warnings before it, with its problem and fix", () => {
    const stderr = ["intentic: Lingering stays on.", "error: The agent was not removed from this device entirely.", "   problem: the agent is still running (pid 7).", "   fix:     kill 7"].join("\n");
    expect(stderrBlocks(stderr)).toEqual({
        warnings: ["Lingering stays on."],
        stop: ["The agent was not removed from this device entirely.\n   problem: the agent is still running (pid 7).\n   fix:     kill 7"],
    });
});

test("what started the uninstall crosses into each distro's purge, so its agent tells its own sandboxes", () => {
    expect(distroVars({ INTENTIC_UNINSTALL_BY: "ic uninstall (Remove everything)" })).toEqual({ INTENTIC_UI: "plain", INTENTIC_UNINSTALL_BY: "ic uninstall (Remove everything)" });
    expect(distroVars({})).toEqual({ INTENTIC_UI: "plain" });
});
