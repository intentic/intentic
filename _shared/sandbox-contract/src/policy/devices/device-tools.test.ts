import { ProgramArgumentsSchema } from "../device-programs.js";
import { auditDetail, DAEMON_DEVICE_TOOLS, DEVICE_TOOLS, DeadlineArgumentsSchema, deviceDeadlineOf, programInCall, toolProvenance } from "./device-tools.js";

/* What the catalogue answers for a tool it has a row for, and for one it has none. The programs a call carries are read in
   policy/tests/device-programs.test.ts; that each table is what is served, where each peer's tools are defined. */

const NAMES = Object.keys(DEVICE_TOOLS);
const detail = (tool: string, args: Record<string, unknown>): unknown => JSON.parse(auditDetail(tool, args));

describe("the audit record, a file on the machine anyone at it can read", () => {
    test("keeps the size of typed text, a password or a login, and the rest of the call as it was sent", () => {
        expect(detail("os_wifi_connect", { ssid: "Café: Guest", password: "correct horse" })).toEqual({ ssid: "Café: Guest", password: "<13 characters>" });
        expect(detail("deploy_stack", { name: "shop", env: "DB_PASSWORD=hunter22\n", registries: [{ host: "ghcr.io", password: "hunter22" }] })).toEqual({
            name: "shop",
            env: "<21 characters>",
            registries: "<1 entries>",
        });
        expect(detail("ui_act", { element: "kd3", action: "set_value", value: "hunter22" })).toEqual({ element: "kd3", action: "set_value", value: "<8 characters>" });
        // Text typed into a web page, and a prompt's answer, are as likely to be a password.
        expect(detail("browser_type", { target: "e1", text: "hunter22", submit: true })).toEqual({ target: "e1", text: "<8 characters>", submit: true });
        expect(detail("browser_handle_dialog", { accept: true, promptText: "hunter22" })).toEqual({ accept: true, promptText: "<8 characters>" });
    });

    test("shows a key combination, which holds nothing to leak, and nothing else in its field", () => {
        expect(detail("device", { action: "key", text: "ctrl+c" })).toEqual({ action: "key", text: "ctrl+c" });
        expect(detail("device", { action: "type", text: "hunter22" })).toEqual({ action: "type", text: "<8 characters>" });
        // Each further step of a call is shown as a call of its own.
        expect(detail("device", { action: "left_click", coordinate: [1, 2], next: [{ action: "type", text: "hunter22" }, { action: "key", text: "Return" }, 7] })).toEqual({
            action: "left_click",
            coordinate: [1, 2],
            next: [{ action: "type", text: "<8 characters>" }, { action: "key", text: "Return" }, "<1 characters>"],
        });
        expect(detail("device", { action: "left_click", next: "hunter22" })).toEqual({ action: "left_click", next: "<8 characters>" });
        expect(detail("android_act", { action: "tpye", text: "hunter22" })).toEqual({ action: "tpye", text: "<8 characters>" });
    });

    // (2026-12-21) Both were logged as they came: an environment is where a program is handed its keys, and the grant is
    // the sandbox's signed yes to an administrator run.
    test("keeps the size of a started program's environment, and of an administrator run's grant", () => {
        expect(detail("app_start", { program: "shop", args: ["--port", "3000"], env: { API_KEY: "hunter22" } })).toEqual({
            program: "shop",
            args: ["--port", "3000"],
            env: "<1 entries>",
        });
        expect(detail("run_command", { command: "whoami", admin: true, grant: "hunter22" })).toEqual({ command: "whoami", admin: true, grant: "<8 characters>" });
    });

    test("shows no tool's secret, nor any text its row says it types", () => {
        const secrets = { password: "hunter22", token: "hunter22", env: "hunter22", registries: ["hunter22"], grant: "hunter22", promptText: "hunter22" };
        for (const tool of NAMES) {
            expect(auditDetail(tool, secrets), tool).not.toContain("hunter22");
            for (const action of ["type", "write", "set_value"]) {
                const args = { action, text: "hunter22", value: "hunter22" };
                if (programInCall(tool, ProgramArgumentsSchema.parse(args))?.kind === "typed") {
                    expect(auditDetail(tool, args), tool).not.toContain("hunter22");
                }
            }
        }
    });

    test("shows nothing of an argument no row names, nor of a tool with no row", () => {
        expect(detail("stack_logs", { name: "shop", extra: "hunter22" })).toEqual({ name: "shop", extra: "<8 characters>" });
        for (const tool of ["a_tool_from_a_newer_agent", "constructor", "__proto__"]) {
            expect(detail(tool, { command: "hunter22", many: [1, 2] }), tool).toEqual({ command: "<8 characters>", many: "<2 entries>" });
        }
    });
});

describe("a tool with no row", () => {
    test("is outside, carries no program anyone reads and is waited on to the ceiling", () => {
        for (const tool of ["a_tool_from_a_newer_agent", "constructor", "__proto__"]) {
            expect(toolProvenance("device", tool, {}), tool).toBe("outside");
            expect(toolProvenance("phone", tool), tool).toBe("outside");
            expect(programInCall(tool, { command: "ls" }), tool).toBeUndefined();
            expect(deviceDeadlineOf(tool, {}), tool).toBeUndefined();
        }
    });
});

describe("whose words an answer carries", () => {
    test("is the sandbox's own for what the daemon answers itself, by names no computer serves", () => {
        for (const tool of Object.keys(DAEMON_DEVICE_TOOLS)) {
            expect(NAMES, tool).not.toContain(tool);
            expect(toolProvenance("device", tool, {}), tool).toBe("control");
            expect(toolProvenance("phone", tool, {}), tool).toBe("outside");
        }
    });

    test("can depend on the arguments, and is outside when they could not be read", () => {
        expect(toolProvenance("device", "clipboard", { action: "write" })).toBe("control");
        expect(toolProvenance("device", "clipboard", { action: "read" })).toBe("outside");
        expect(toolProvenance("device", "app_status", {})).toBe("control");
        expect(toolProvenance("device", "app_status", { id: "run-1" })).toBe("outside");
        expect(toolProvenance("device", "app_status")).toBe("outside");
    });
});

describe("the deadline a call runs under", () => {
    const deadline = (tool: string, args: Record<string, unknown>) => deviceDeadlineOf(tool, DeadlineArgumentsSchema.parse(args));

    test("is its own timeoutMs up to the tool's maximum, else the tool's default", () => {
        expect(deadline("run_command", {})).toEqual({ ms: 120_000, ends: "command" });
        expect(deadline("run_command", { timeoutMs: 5_000 })).toEqual({ ms: 5_000, ends: "command" });
        expect(deadline("run_command", { timeoutMs: 9_000_000 })).toEqual({ ms: 600_000, ends: "command" });
        expect(deadline("run_command", { timeoutMs: "soon" })).toEqual({ ms: 120_000, ends: "command" });
    });

    test("is run_command's `timeout` too, as the device reads it, timeoutMs winning; no other tool has one", () => {
        expect(deadline("run_command", { timeout: 600_000 })).toEqual({ ms: 600_000, ends: "command" });
        expect(deadline("run_command", { timeout: 600_000, timeoutMs: 5_000 })).toEqual({ ms: 5_000, ends: "command" });
        expect(deadline("android_shell", { timeout: 600_000 })).toEqual({ ms: 60_000, ends: "command" });
    });

    test("is only there for a call that asked to wait, on a tool that answers at once without it", () => {
        expect(deadline("app_logs", { id: "run-1" })).toBeUndefined();
        expect(deadline("app_logs", { id: "run-1", waitFor: "ready" })).toEqual({ ms: 60_000, ends: "wait" });
        expect(deadline("app_status", { id: "run-1", untilExit: true, timeoutMs: 5_000 })).toEqual({ ms: 5_000, ends: "wait" });
        expect(deadline("app_status", { id: "run-1", untilExit: false })).toBeUndefined();
    });
});
