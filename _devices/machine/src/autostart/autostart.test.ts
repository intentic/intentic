import { windowsRunAddArgs, type CliLauncher } from "@intentic/local-agent";
import { MACHINE_AUTOSTART } from "./autostart.js";

// Builders are tested in @intentic/local-agent; this only checks that this agent's spec picks the right argv
// (foreground vs detached), a difference invisible until reboot.
const BINARY: CliLauncher = ["/home/dev/.intentic/machine/bin/intentic-machine"];
const STUB = "/home/dev/.intentic/machine/bin/intentic-launch.exe";

describe("MACHINE_AUTOSTART", () => {
    it("gives a stubless Windows install the detached starter, never the foreground agent", () => {
        // A bare Run entry would park a console window in the interactive session from login to shutdown; bare `run`
        // spawns the hidden agent and exits quickly instead.
        expect(windowsRunAddArgs(MACHINE_AUTOSTART, BINARY).at(-2)).toBe('"/home/dev/.intentic/machine/bin/intentic-machine" "run"');
    });

    it("gives a Windows install with the launcher stub the foreground agent, through the stub", () => {
        // The stub is a GUI-subsystem program: nothing shows on the desktop, and the intermediate `run` process
        // disappears from the logon path.
        expect(windowsRunAddArgs(MACHINE_AUTOSTART, BINARY, STUB).at(-2)).toBe(
            `"${STUB}" "--log" "${MACHINE_AUTOSTART.logPath}" "--" "/home/dev/.intentic/machine/bin/intentic-machine" "run" "--foreground"`,
        );
    });
});
