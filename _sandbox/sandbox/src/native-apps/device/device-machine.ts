import { errorMessage } from "@intentic/base/errors";
import {
    type DeviceAppJob,
    type DeviceAppJobRead,
    DeviceAppJobReadSchema,
    DeviceAppJobSchema,
    type DeviceApps,
    DeviceAppsSchema,
    type InstallAppArgs,
} from "@intentic/sandbox-contract/schemas/device-apps";
import { ORPCError } from "@orpc/server";
import type { z } from "zod";
import { parsedToolAnswer, type RelayServices, relayTool, type ToolArgs } from "../../hosts/devices/device-tool-relay.js";
import { AppRefusal } from "../source.js";

/* THE COMPUTER'S APP TOOLS, CALLED FOR THE APPS VIEW (2026-12-21): installed_apps, app_job, launch_app, install_app,
   uninstall_app and cancel_app_job (tools/native-apps/ in _devices/machine), relayed the way every route reaches a
   machine tool (hosts/devices/device-tool-relay.ts), their answers read against schemas/device-apps.ts. What the relay
   throws becomes the source's refusal: a computer's own refusal (a switch, nobody signed in, no such app) is `refused` in
   its words, a call that got no answer `failed`. */

export interface DeviceMachine {
    readonly installed: (device: string) => Promise<DeviceApps>;
    readonly job: (device: string, job: string) => Promise<DeviceAppJobRead>;
    readonly launch: (device: string, app: string) => Promise<void>;
    readonly install: (device: string, args: InstallAppArgs) => Promise<DeviceAppJob>;
    readonly uninstall: (device: string, app: string) => Promise<DeviceAppJob>;
    readonly cancel: (device: string, job: string) => Promise<void>;
}

// A reading on a Windows computer the first time runs PowerShell over every Start menu shortcut and asks winget for its
// list, which takes seconds; the source waits for it in the background, never in a state read.
const READ_MS = 90_000;
// A press answers once the agent has started the job: it may first ask which managers are here (winget --version), or
// read the apps to find the one named.
const PRESS_MS = 90_000;
const QUICK_MS = 20_000;

// What a relayed call threw, as the source's refusal.
const relayed = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof AppRefusal) {
            throw error;
        }
        if (error instanceof ORPCError && (error.code === "FORBIDDEN" || error.code === "CONFLICT")) {
            throw new AppRefusal("refused", error.message);
        }
        throw new AppRefusal("failed", errorMessage(error));
    }
};

export const deviceMachine = (services: RelayServices): DeviceMachine => {
    const call = async (device: string, tool: string, args: ToolArgs, ms: number): Promise<string> =>
        await relayed(async () => await relayTool(services, device, tool, args, ms));
    const read = async <T>(device: string, tool: string, args: ToolArgs, ms: number, schema: z.ZodType<T>): Promise<T> => {
        const text = await call(device, tool, args, ms);
        return await relayed(async () => parsedToolAnswer(device, tool, text, schema));
    };
    return {
        installed: async (device) => await read(device, "installed_apps", {}, READ_MS, DeviceAppsSchema),
        job: async (device, job) => await read(device, "app_job", { id: job }, QUICK_MS, DeviceAppJobReadSchema),
        launch: async (device, app) => {
            await call(device, "launch_app", { app }, QUICK_MS);
        },
        install: async (device, args) => {
            const sent: ToolArgs = { manager: args.manager, package: args.package, name: args.name, listing: args.listing };
            return await read(device, "install_app", sent, PRESS_MS, DeviceAppJobSchema);
        },
        uninstall: async (device, app) => await read(device, "uninstall_app", { app }, PRESS_MS, DeviceAppJobSchema),
        cancel: async (device, job) => {
            await call(device, "cancel_app_job", { id: job }, QUICK_MS);
        },
    };
};
