import { isRecord } from "@intentic/base/escape";
import type { McpTool } from "@intentic/sandbox-contract/peer-mcp-server";
import { auditDetail } from "@intentic/sandbox-contract/policy/devices/device-tools";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { CI_FLEET_STATUS_COMMAND } from "@intentic/sandbox-contract/schemas/ci-fleet";
import { grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { ciRunners, ciRunnerTools, windowsRunnersAnswer } from "./ci-runners.js";

/* The CI runner tools' floor: the "Run commands" switch, Linux, and a token that never reaches the audit log. */

const off: DeviceScopes = grantWith();

test("every runner tool needs Run commands", async () => {
    await expect(ciRunners(off)).rejects.toBeInstanceOf(ScopeError);
    expect(ciRunnerTools().map((each) => each.name)).toEqual(["ci_runners", "ci_runner_action", "ci_runner_logs", "ci_runner_register", "ci_runner_remove"]);
});

test("a registration's token is redacted in the audit log, the rest of the call kept", () => {
    const detail = auditDetail("ci_runner_register", { url: "https://github.com/intentic/intentic", token: "AABBCCDDEEFFGGHH", name: "z440-worker-4" });
    expect(detail).not.toContain("AABBCCDDEEFFGGHH");
    expect(detail).toContain('"token":"<16 characters>"');
    expect(detail).toContain("z440-worker-4");
});

// A Windows computer's runners are its WSL distro's (2026-12-08): its side lists the same tools with an `in`, which the
// sandbox reads to send a call to a distro's own agent, and answers one that reached it with where the runners are.
test("on Windows every runner tool takes an `in`, and one that reaches the Windows side says where the runners are", async () => {
    const propertiesOf = (each: McpTool<DeviceScopes>): string[] => (isRecord(each.inputSchema["properties"]) ? Object.keys(each.inputSchema["properties"]) : []);
    const linux = ciRunnerTools("linux");
    const windows = ciRunnerTools("win32");
    expect(windows.map((each) => each.name)).toEqual(linux.map((each) => each.name));
    expect(windows.map((each) => each.annotations)).toEqual(linux.map((each) => each.annotations));
    expect(windows.map(propertiesOf)).toEqual(linux.map((each) => [...propertiesOf(each), "in"]));
    expect(linux.flatMap(propertiesOf)).not.toContain("in");
    for (const each of windows) {
        await expect(each.call({ in: "wsl:archlinux" }, off)).rejects.toBeInstanceOf(ScopeError);
        await expect(each.call({ in: "wsl:archlinux" }, grantWith(["shell"]))).rejects.toThrow(`${each.name} (in: "wsl:archlinux") reached it`);
    }
});

test("the Windows side's answer names its distros and the run_command that reads the same fleet", () => {
    expect(windowsRunnersAnswer("ci_runners", ["archlinux", "ubuntu"], undefined)).toBe(
        "This is the Windows side of this computer, and ci_runners reached it because none of its WSL distros has its agent connected to the sandbox: " +
            "the runners are systemd units inside a distro, and only that distro's own agent answers the ci_runner tools. " +
            `This computer's distros are archlinux and ubuntu. Read the runners through this side instead: run_command with in: "wsl:archlinux" ` +
            `(or another of them: ubuntu) and the command \`${CI_FLEET_STATUS_COMMAND}\` prints what ci_runners would. ` +
            "Starting, stopping or reading a runner's logs needs that distro's agent connected.",
    );
    expect(windowsRunnersAnswer("ci_runner_logs", [], undefined)).toContain("no WSL distro of its own");
    expect(windowsRunnersAnswer("ci_runners", undefined, undefined)).toContain(`with run_command and in: "wsl:<distro>", \`${CI_FLEET_STATUS_COMMAND}\``);
});
