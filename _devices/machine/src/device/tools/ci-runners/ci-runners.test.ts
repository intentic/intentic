import { isRecord } from "@intentic/base/escape";
import type { McpTool } from "@intentic/sandbox-contract/peer-mcp-server";
import { auditDetail } from "@intentic/sandbox-contract/policy/devices/device-tools";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { ciRunnerTools } from "./ci-runners.js";

/* The CI runner tools' floor: the "Run commands" switch, and a token that never reaches the audit log. */

const CALLS: Record<string, Record<string, unknown>> = {
    ci_runner_action: { name: "worker-4", op: "stop" },
    ci_runner_logs: { name: "worker-4" },
    ci_runner_register: { url: "https://github.com/intentic/intentic", token: "AABBCCDDEEFFGGHH", name: "worker-4", labels: ["linux"] },
    ci_runner_remove: { name: "worker-4", token: "AABBCCDDEEFFGGHH" },
};

test("a registration's token is redacted in the audit log, the rest of the call kept", () => {
    const detail = auditDetail("ci_runner_register", CALLS["ci_runner_register"] ?? {});
    expect(detail).not.toContain("AABBCCDDEEFFGGHH");
    expect(detail).toContain("worker-4");
});

// A Windows computer's runners are its WSL distro's (2026-12-08): its side lists the same tools with an `in`, which the
// sandbox reads to send a call to a distro's own agent, and answers one that reached it with where the runners are.
test("every runner tool needs Run commands, and on Windows takes an `in` and says where the runners are", async () => {
    const propertiesOf = (each: McpTool<DeviceScopes>): string[] => (isRecord(each.inputSchema["properties"]) ? Object.keys(each.inputSchema["properties"]) : []);
    const linux = ciRunnerTools("linux");
    const windows = ciRunnerTools("win32");
    expect(windows.map((each) => [each.name, ...propertiesOf(each)])).toEqual(linux.map((each) => [each.name, ...propertiesOf(each), "in"]));
    for (const each of linux) {
        await expect(each.call(CALLS[each.name] ?? {}, grantWith())).rejects.toBeInstanceOf(ScopeError);
    }
    for (const each of windows) {
        await expect(each.call({ in: "wsl:archlinux" }, grantWith())).rejects.toBeInstanceOf(ScopeError);
        await expect(each.call({ in: "wsl:archlinux" }, grantWith(["shell"]))).rejects.toThrow(`${each.name} (in: "wsl:archlinux") reached it`);
    }
});
