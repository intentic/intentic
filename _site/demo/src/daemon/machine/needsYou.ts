import { type NeedsYouClient, readNeedsYou } from "@intentic/sandbox-contract/models/needs-you/needs-rule";
import { backupTroubleIn } from "@intentic/sandbox-contract/schemas/backup-trouble";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { NeedsYou } from "@intentic/sandbox-contract/schemas/needs-you";
import { ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { demoDevices } from "../../fixture/devices";
import { capabilitiesDoors } from "../account/capabilities.handler";
import { membersDoors } from "../account/members.handler";
import { providersDoors } from "../account/providers.handler";
import { settingsDoors } from "../account/settings.handler";
import { extensionsDoors } from "../extensions/extensions.handler";
import { gitDoors } from "../git/git.handler";
import { messagesDoors } from "../s2s/s2s.handler";
import { workspaceDoors } from "../workspace/workspace.handler";
import { desktopSyncDoors, environmentDoors, peersDoors } from "./machine.handler";

// The computer whose Backups section shows what is wrong with this sandbox's (`?backups=`), as the daemon judges its own row.
const backupHosts = (now: number): HostSummary[] =>
    demoDevices(now)
        .filter((device) => device.key === device.card)
        .flatMap((device) => {
            const row = device.sandboxes?.find((box) => box.slug === `sandbox`);
            const backups = backupTroubleIn({ backups: row?.backups, lastBackup: row?.lastBackup, daily: device.facts?.sandboxBackups }, now);
            return backups === undefined ? [] : [{ id: device.key, platform: device.platform ?? ``, online: true, environments: [], backups }];
        });

// What the demo's sandbox needs, by the daemon's own rule over the demo's own answers, so a row stands for something the
// visitor finds on the page it opens. Nothing is built by a platform here, and no computer runs the demo.
export const needsYou = async (system: NeedsYouClient["system"]): Promise<NeedsYou> => {
    const client: NeedsYouClient = {
        providers: { list: async () => providersDoors.list() },
        environment: { view: async () => environmentDoors.view() },
        settings: { get: async () => ServedSettingsSchema.parse(settingsDoors.get()) },
        peers: { hosts: async () => ({ hosts: [...peersDoors.hosts().hosts, ...backupHosts(Date.now())] }) },
        desktopSync: { status: async () => desktopSyncDoors.status() },
        extensions: { list: async () => extensionsDoors.list() },
        members: { requests: async () => membersDoors.requests() },
        messages: { threads: async () => messagesDoors.threads() },
        system,
        git: {
            backup: async () => gitDoors.backup(),
            remoteRepos: async () => gitDoors.remoteRepos(),
            log: async (input) => gitDoors.log(input),
            changes: async () => gitDoors.changes({}),
        },
    };
    const rows = await readNeedsYou({
        client,
        maintains: true,
        hosted: false,
        slug: () => undefined,
        hostedBuild: async () => ({ build: null, applied: null }),
        topLevel: async () => (await workspaceDoors.tree()).tree.map((entry) => entry.name),
        movedExtension: async () => capabilitiesDoors.list().recommendations.find((recommendation) => recommendation.entry === `extension`)?.reason,
    });
    return { rows };
};
