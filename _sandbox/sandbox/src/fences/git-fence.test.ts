import { HEAVY_SHIMS_DIR, INTERPRETER_SHIMS_DIR } from "../workload/heavy-commands.js";
import { daemonPath, SHELL_ONLY_DIRS } from "./git-fence.js";

test("the fence drops the same wrapper folders the daemon keeps off its own PATH", () => {
    expect(SHELL_ONLY_DIRS).toEqual([HEAVY_SHIMS_DIR, INTERPRETER_SHIMS_DIR]);
});

test("a suite's PATH loses the agent shell's wrappers and keeps everything else in order", () => {
    expect(daemonPath(`/opt/sandbox/heavy-shims/interpreters:/opt/sandbox/heavy-shims/:/usr/local/bin:/usr/bin`)).toBe("/usr/local/bin:/usr/bin");
    expect(daemonPath("/usr/local/bin:/usr/bin")).toBe("/usr/local/bin:/usr/bin");
});
