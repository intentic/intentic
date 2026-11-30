import { buildRouteMap, type CommandContext } from "@stricli/core";
import { CUA_DRIVER_MAC_APP, CUA_DRIVER_VERSION, macGrantAdvice } from "@intentic/desktop-automation";
import { buildCommand, machineUi } from "../cli-ui.js";
import { runProcess } from "../sync/exec.js";
import { resolveOnPath } from "../sync/binary/mutagen-binary.js";
import { cuaDriverState, installCuaDriver, realCuaDriverIo, removeCuaDriver } from "./cua-driver-install.js";
import { binDir } from "../config.js";

/* `intentic-machine cua-driver install | status | remove` (2026-11-30): the cua-driver Intentic pins, which reads a
   window's controls for ui_elements and ui_act on Linux and drives the whole screen on macOS (cua-driver-install.ts).
   Installing it is the owner's act, run here: the device tools only say how when they need it. */

const run = async (command: string, args: readonly string[]) => await runProcess(command, args, { timeoutMs: 60_000 });

interface InstallFlags {
    readonly force: boolean;
}

const installCommand = buildCommand<InstallFlags>({
    docs: { brief: `Download the cua-driver Intentic pins (${CUA_DRIVER_VERSION}), check it, and install it for this agent's ui_elements and ui_act` },
    parameters: {
        flags: { force: { kind: "boolean", brief: "Install it again even where that version is already installed", default: false } },
    },
    async func(this: CommandContext, flags: InstallFlags) {
        const ui = machineUi(this.process);
        const state = await cuaDriverState({ run });
        if (!flags.force && state.version === CUA_DRIVER_VERSION) {
            ui.done(`cua-driver ${state.version} is already installed at ${state.path}.`);
            return;
        }
        ui.act(`Installing cua-driver ${CUA_DRIVER_VERSION} (github.com/trycua/cua, MIT) for this agent`);
        const installed = await installCuaDriver(
            realCuaDriverIo((message) => ui.note(message), run, () => resolveOnPath("cosign")),
            { platform: process.platform, arch: process.arch, bin: binDir },
        );
        ui.note(`Its sha256 matched the one Intentic pins; its Sigstore signature: ${installed.signature}.`);
        ui.done(`Installed cua-driver ${installed.version} at ${installed.path}${installed.app === undefined ? "" : `, its app at ${installed.app}`}.`);
        if (process.platform === "darwin") {
            ui.note(macGrantAdvice(["Accessibility", "Screen Recording"]));
        }
    },
});

interface StatusFlags {
    readonly json: boolean;
}

const statusCommand = buildCommand<StatusFlags>({
    docs: { brief: "Say whether the cua-driver Intentic pins is installed here, and which version" },
    parameters: { flags: { json: { kind: "boolean", brief: "Answer in JSON", default: false } } },
    async func(this: CommandContext, flags: StatusFlags) {
        const state = await cuaDriverState({ run });
        if (flags.json) {
            // allow(terminal-output): the --json document is the command's answer
            this.process.stdout.write(`${JSON.stringify(state)}\n`);
            return;
        }
        const ui = machineUi(this.process);
        if (state.version === undefined) {
            ui.done(`No cua-driver is installed at ${state.path}. \`intentic-machine cua-driver install\` installs ${state.pinned}.`);
            return;
        }
        ui.done(
            state.version === state.pinned
                ? `cua-driver ${state.version} at ${state.path}, the version Intentic pins.`
                : `cua-driver ${state.version} at ${state.path}; Intentic pins ${state.pinned}, which \`intentic-machine cua-driver install\` puts in its place.`,
        );
    },
});

const removeCommand = buildCommand({
    docs: { brief: "Remove the cua-driver this agent installed" },
    parameters: {},
    async func(this: CommandContext) {
        const ui = machineUi(this.process);
        const removed = await removeCuaDriver();
        ui.done(removed ? "Removed this agent's cua-driver." : "This agent had no cua-driver installed.");
        if (process.platform === "darwin") {
            ui.note(`${CUA_DRIVER_MAC_APP} stays where it is; drag it to the Bin in Finder to remove it as well.`);
        }
    },
});

export const cuaDriverRoutes = buildRouteMap({
    routes: { install: installCommand, status: statusCommand, remove: removeCommand },
    docs: { brief: "cua-driver, which reads a window's controls for this agent on Linux and macOS: install the version Intentic pins" },
});
