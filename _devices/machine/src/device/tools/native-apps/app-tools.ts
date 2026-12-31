import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    APP_JOB_LOG_LINES,
    DEVICE_INSTALLER_FILES,
    DeviceAppArgsSchema,
    DeviceAppJobArgsSchema,
    InstallAppArgsSchema,
    InstallAppFileArgsSchema,
} from "@intentic/sandbox-contract/schemas/device-apps";
import { type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import { undefinedIfMissing } from "@intentic/base/errors";
import { z } from "zod";
import { deviceTool } from "../../device-tool.js";
import { assertReadable, assertScope } from "../../policy.js";
import { assertDesktop } from "../../session.js";
import { inRuns } from "../programs/artifacts.js";
import { createNativeApps, machinePlatform, type NativeApps } from "./native-apps.js";

/* THE APPS TOOLS (2026-12-21): the programs with a window on this computer, for the sandbox's Apps view (its dock of
   this computer's apps, and Get apps installing one here) and for an agent. Everything sits behind "Run programs this
   sandbox sends", the switch that already lets the sandbox start programs here; reading what is installed is also
   allowed under "Run commands", which could read it anyway. Opening, installing and removing need someone signed in,
   since each shows something on the screen (an app, a prompt, an uninstaller). */

const assertActing = (scopes: DeviceScopes): void => {
    assertScope(scopes, "programs");
    assertDesktop();
};

// The apps of this agent's life, made on the first call: a computer whose platform has none answers each tool saying so.
let apps: NativeApps | undefined;
const appsHere = (): NativeApps => {
    if (apps === undefined) {
        const platform = machinePlatform();
        if (platform === undefined) {
            throw new Error(`Apps are listed and installed on Windows, Linux and macOS, not on ${process.platform}.`);
        }
        apps = createNativeApps({ platform });
    }
    return apps;
};

// An installer this sandbox sent, where it is one Windows opens. Nothing else on the computer is run through here: that is
// a command, which has a switch of its own.
const sentInstaller = async (path: string, sandboxUrl: string): Promise<string> => {
    const file = resolve(path);
    const taken: readonly string[] = DEVICE_INSTALLER_FILES.windows;
    if (!inRuns(file, sandboxUrl)) {
        throw new Error(`${path} is not a file this sandbox sent to this computer.`);
    }
    if (!taken.includes(extname(file).toLowerCase())) {
        throw new Error(`Only these are installed from a file here: ${taken.join(", ")}.`);
    }
    if ((await stat(file).catch(undefinedIfMissing))?.isFile() !== true) {
        throw new Error(`Nothing at ${path}: send it again.`);
    }
    return file;
};

export const appTools = (sandbox: () => string, here: () => NativeApps = appsHere): McpTool<DeviceScopes>[] => [
    deviceTool({
        name: "installed_apps",
        description:
            "The programs with a window installed on this computer, as JSON: `os`; `managers`, the package managers install_app can use here, preferred first (winget; flatpak, then debian for apt; brew for Homebrew casks); `apps`, each with its `id` (what launch_app and uninstall_app take), name, version, a small icon, whether it is `running`, the `package` it came from where known, and whether uninstall_app can take it out (`removable`); and `jobs`, the installs and removals under way or ended within the hour. Windows lists its Start menu's programs, Linux its desktop entries, macOS its Applications folders. Changes nothing. Requires 'Run programs this sandbox sends' or 'Run commands'.",
        input: z.object({}),
        run: async (_args, scopes) => {
            assertReadable(scopes, "programs");
            return textResult(JSON.stringify(await here().installed()));
        },
    }),
    deviceTool({
        name: "app_job",
        description: `One install or removal by its id from install_app, uninstall_app or installed_apps, as JSON: its phase (queued, download, setup, install, waiting for a prompt on this computer's screen, done, failed, cancelled), progress, error, and the last ${APP_JOB_LOG_LINES} lines its package manager printed. Requires 'Run programs this sandbox sends' or 'Run commands'.`,
        input: DeviceAppJobArgsSchema,
        run: async ({ id }, scopes) => {
            assertReadable(scopes, "programs");
            const job = here().job(id);
            if (job === undefined) {
                throw new Error(`No job "${id}" on this computer: it ended over an hour ago, or the agent has restarted since.`);
            }
            return textResult(JSON.stringify(job));
        },
    }),
    deviceTool({
        name: "launch_app",
        description:
            "Open an installed app on this computer's screen, by its id from installed_apps, as its Start menu, launcher or Finder would. Answers once it is started, not once its window shows. Requires 'Run programs this sandbox sends' and someone signed in.",
        input: DeviceAppArgsSchema,
        run: async ({ app }, scopes) => {
            assertActing(scopes);
            return textResult(`Opened ${await here().launch(app)} on this computer's screen.`);
        },
    }),
    deviceTool({
        name: "install_app",
        description:
            "Install a package with one of this computer's package managers (installed_apps' `managers`): winget (for this user where the package allows; otherwise Windows asks an administrator's yes on its screen), flatpak (from Flathub, for this user), debian (apt, as root: through sudo that asks no password, or pkexec's password prompt on the screen), or brew (a Homebrew cask). `package` is the manager's own id (`Discord.Discord`, `org.gimp.GIMP`, `gimp`, `discord`); `name` names the app in the job, and `listing` the sandbox's catalog entry it came from. Answers at once with the job as JSON; installs run one at a time, and app_job follows one. Requires 'Run programs this sandbox sends' and someone signed in.",
        input: InstallAppArgsSchema,
        run: async (args, scopes) => {
            assertActing(scopes);
            return textResult(JSON.stringify(await here().install(args)));
        },
    }),
    deviceTool({
        name: "install_app_file",
        description:
            "Run an installer this sandbox sent to this computer (`devices push`, or the sandbox's own Install), as its person would open it: an .exe or an .msi on Windows. Its window opens on this computer's screen for whoever is there, and Windows asks for an administrator's yes where it needs one; the job waits meanwhile. `path` is where it was filed here, `name` names the app in the job, and `listing` the sandbox's catalog entry it is. Answers at once with the job as JSON; app_job follows it. Requires 'Run programs this sandbox sends' and someone signed in.",
        input: InstallAppFileArgsSchema,
        run: async (args, scopes) => {
            assertActing(scopes);
            return textResult(JSON.stringify(here().installFile({ ...args, path: await sentInstaller(args.path, sandbox()) })));
        },
    }),
    deviceTool({
        name: "uninstall_app",
        description:
            "Remove an installed app from this computer, by its id from installed_apps, where it is `removable`: through the package manager it came from, or on Windows through the uninstaller its installer registered (which may show its own window on the screen). A Debian package is removed only when apt would take nothing else with it. Answers at once with the job as JSON. Requires 'Run programs this sandbox sends' and someone signed in.",
        input: DeviceAppArgsSchema,
        run: async ({ app }, scopes) => {
            assertActing(scopes);
            return textResult(JSON.stringify(await here().uninstall(app)));
        },
    }),
    deviceTool({
        name: "cancel_app_job",
        description:
            "Stop an install or removal by its job id: one still queued never starts, a download is stopped with everything it started, and an install already putting files in place finishes first and is then taken out again. A removal doing that finishes: it is not stopped halfway. Requires 'Run programs this sandbox sends'.",
        input: DeviceAppJobArgsSchema,
        run: async ({ id }, scopes) => {
            assertScope(scopes, "programs");
            const answer = here().cancel(id);
            switch (answer) {
                case "refused":
                    throw new Error(`Job ${id} is removing the app and finishes: it cannot be stopped halfway.`);
                case "over":
                    return textResult(`Job ${id} is not under way: it has ended, or there is no such job.`);
                case "waiting":
                    return textResult(`Job ${id} is putting the app in place, which is not stopped halfway: once that is done, the app is taken out again.`);
                default:
                    return textResult(`Stopped job ${id}.`);
            }
        },
    }),
];
