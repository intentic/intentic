import { errorMessage } from "@intentic/base/errors";
import {
    type AppFixInput,
    type AppFixStarted,
    type AppInstall,
    type AppInstallFile,
    type AppJob,
    type AppOpened,
    type AppOs,
    deviceOfPlace,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { appFailure, AppRefusal, type FileInstalling, type FixStarter } from "../source.js";
import { defaultManagers, HOW, jobOf, jobParts, keyParts, packageFor } from "./device-apps-mapping.js";
import { type DeviceAppsContext, pressable, seenOf } from "./device-context.js";
import { openInstallerOn } from "./device-files.js";
import { jobFixPrompt, jobFixTitle, openFixPrompt, openFixTitle } from "./device-fix-prompts.js";
import { blockWords } from "./device-places.js";
import { follow, hear, readAfterPress } from "./device-readings.js";

/* THE PRESSES ON A COMPUTER'S APPS (2026-12-21): install, open, remove, cancel and Fix, each refused first when the
   computer cannot take it (asleep, its agent too old, "Run programs" off), then relayed to its agent. A job a press
   starts is followed to its end; an open that fails is remembered as the app's problem until it opens; Fix puts an agent
   on a failed job or open. */

const OS_WORDS = { windows: "Windows", linux: "Linux", macos: "macOS" } as const satisfies Record<AppOs, string>;

const partsOfKey = (key: string): { readonly device: string; readonly app: string } => {
    const parts = keyParts(key);
    if (parts === undefined) {
        throw new AppRefusal("unknown", `No computer's app has the key "${key}".`);
    }
    return parts;
};

const partsOfJob = (id: string): { readonly device: string; readonly job: string } => {
    const parts = jobParts(id);
    if (parts === undefined) {
        throw new AppRefusal("unknown", `No computer's job has the id "${id}".`);
    }
    return parts;
};

// A job a press started: heard, followed, and news.
const started = (context: DeviceAppsContext, device: string, job: Parameters<typeof hear>[2]): AppJob => {
    hear(context.readings, device, job);
    follow(context.readings, device);
    context.readings.publish();
    return jobOf(device, job, context.listings);
};

export const installOn = async (context: DeviceAppsContext, input: AppInstall): Promise<AppJob> => {
    const device = deviceOfPlace(input.place);
    if (device === undefined) {
        throw new AppRefusal("invalid", "Your computers install on a computer, not in the sandbox.");
    }
    const seen = await pressable(context, device);
    if (input.build !== seen.os) {
        throw new AppRefusal("invalid", `"${device}" runs ${OS_WORDS[seen.os]} apps, not ${OS_WORDS[input.build]} ones.`);
    }
    const listing = context.listings.find((entry) => entry.id === input.listing);
    if (listing === undefined) {
        throw new AppRefusal("unknown", `Get apps knows no "${input.listing}" right now: open it again to read the catalog.`);
    }
    const managers = context.readings.apps.get(device)?.managers ?? defaultManagers(seen.os);
    const found = packageFor(listing.packages, managers);
    if (found === undefined) {
        throw new AppRefusal(
            "invalid",
            managers.length === 0
                ? `"${device}" has no package manager its agent installs with.`
                : `${listing.name} has no package "${device}" installs with (${managers.map((manager) => HOW[manager]).join(", ")}).`,
        );
    }
    const job = await context.machine.install(device, { manager: found.manager, package: found.id, name: listing.name, listing: listing.id });
    return started(context, device, job);
};

/** Installs from a file of this sandbox's, sent there and opened on its screen. */
export const installFileOn = async (context: DeviceAppsContext, { place, path }: AppInstallFile, installing: FileInstalling): Promise<AppJob> => {
    const device = deviceOfPlace(place);
    if (device === undefined) {
        throw new AppRefusal("invalid", "Your computers install on a computer, not in the sandbox.");
    }
    return started(context, device, await openInstallerOn(context, device, path, installing));
};

export const openOn = async (context: DeviceAppsContext, key: string): Promise<AppOpened> => {
    const parts = partsOfKey(key);
    await pressable(context, parts.device);
    try {
        await context.machine.launch(parts.device, parts.app);
    } catch (error) {
        context.problems.set(key, errorMessage(error).slice(0, 300));
        context.readings.publish();
        throw error;
    }
    if (context.problems.delete(key)) {
        context.readings.publish();
    }
    // It runs now, which the last reading does not know.
    readAfterPress(context.readings, parts.device);
    return { opens: "device" };
};

export const removeOn = async (context: DeviceAppsContext, key: string): Promise<AppJob> => {
    const parts = partsOfKey(key);
    await pressable(context, parts.device);
    return started(context, parts.device, await context.machine.uninstall(parts.device, parts.app));
};

export const cancelOn = async (context: DeviceAppsContext, id: string): Promise<void> => {
    const parts = partsOfJob(id);
    await pressable(context, parts.device);
    await context.machine.cancel(parts.device, parts.job);
    follow(context.readings, parts.device);
    context.readings.publish();
};

export const fixOf = async (context: DeviceAppsContext, input: AppFixInput, start: FixStarter): Promise<AppFixStarted> => {
    if ("job" in input) {
        const parts = partsOfJob(input.job.id);
        const seen = await seenOf(context, parts.device);
        if (!seen.readable) {
            throw new AppRefusal("refused", blockWords(seen, context.services.hostHub.offline(parts.device)));
        }
        const job = await context.machine.job(parts.device, parts.job);
        if (job.phase !== "failed") {
            throw new AppRefusal("invalid", `Only a failed job is handed to an agent, and this one is ${job.phase}.`);
        }
        const subject = `${parts.device}/${job.op}/${job.package?.id ?? job.name}`;
        return await start(appFailure(subject, jobFixTitle(job, parts.device), jobFixPrompt(parts.device, seen.os, job)));
    }
    const parts = keyParts(input.key);
    const problem = context.problems.get(input.key);
    if (parts === undefined || problem === undefined) {
        throw new AppRefusal("invalid", "Its last open did not fail, so there is nothing to hand an agent.");
    }
    const seen = await seenOf(context, parts.device);
    const name = context.readings.apps.get(parts.device)?.apps.find((entry) => entry.id === parts.app)?.name ?? parts.app;
    return await start(
        appFailure(`${input.key}/open`, openFixTitle(name, parts.device), openFixPrompt(parts.device, seen.os, { id: parts.app, name }, problem)),
    );
};
