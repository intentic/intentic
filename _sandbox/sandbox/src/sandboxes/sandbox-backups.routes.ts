import { sandboxBackupsContract } from "@intentic/sandbox-contract/contracts/sandbox-backups.contract";
import { FleetSandboxesSchema } from "@intentic/api-contract/ingress";
import { jsonOf } from "@intentic/sandbox-contract/schemas/device-backups";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { heldHostDevices, manageDeviceSandbox } from "../hosts/device-reports.js";
import { fleetList } from "./fleet-client.js";
import {
    acceptNewest,
    backupsInFolder,
    backupToFolder,
    type BackupDeps,
    checkNow,
    copyOutside,
    deleteBackupHere,
    generationsIn,
    holdsOf,
    makeKit,
    openKit,
    restoreFiles,
    restoreFromFolder,
    restoreInto,
    setDaily,
    setOutside,
} from "./sandbox-backups.js";
import { fleetEntry } from "./sandboxes.routes.js";

/* `sandboxBackups.*`: a computer's Backups section in the editor (sandbox-backups.ts). Floored as
`system.manageDeviceSandbox` is, the door they would otherwise drive the computer through: a sandbox maintainer, never an
agent's token. */

const REFUSAL = "only a sandbox maintainer can back up and restore the sandboxes on connected devices";

/** When the platform last heard from a sandbox, from the account's list; undefined without the fleet connection. */
const lastSeenOf =
    (services: Services) =>
    async (platformId: string): Promise<number | undefined> => {
        const token = (await fleetEntry(services))?.token;
        if (token === undefined || token === "") {
            return undefined;
        }
        const listed = await fleetList(services.config, token);
        if (listed.status !== 200) {
            return undefined;
        }
        const seen = jsonOf(listed.body, FleetSandboxesSchema)?.sandboxes.find((sandbox) => sandbox.id === platformId)?.lastSeenAt;
        return seen === undefined ? undefined : Date.parse(seen);
    };

const backupDeps = (services: Services): BackupDeps => ({
    devices: () => heldHostDevices(services),
    runFlow: (id, flow) => manageDeviceSandbox(services, id, flow),
    lastSeen: lastSeenOf(services),
});

export const createSandboxBackupsRoutes = (services: Services) => {
    const i = implement(sandboxBackupsContract).$context<OrpcContext>();
    const deps = backupDeps(services);
    return {
        toFolder: i.toFolder.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.hostId, details: { folder: input.folder, slugs: input.slugs ?? "all" } });
            yield* backupToFolder(deps, input);
        }),
        inFolder: i.inFolder.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return { backups: await backupsInFolder(deps, input.hostId, input.folder) };
        }),
        kit: i.kit.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.hostId, details: { made: "recovery kit" } });
            return await makeKit(deps, input.hostId, input.passphrase);
        }),
        openKit: i.openKit.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.hostId, details: { opened: "recovery kit" } });
            return await openKit(deps, input.hostId, input.content, input.passphrase);
        }),
        restore: i.restore.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { on: input.hostId, folder: input.folder } });
            yield* restoreFromFolder(deps, input);
        }),
        daily: i.daily.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.hostId, details: { dailyBackups: input.on } });
            return await setDaily(deps, input.hostId, input.on);
        }),
        deleteHere: i.deleteHere.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { on: input.hostId, deleted: "backups on its own disk" } });
            return await deleteBackupHere(deps, input.hostId, input.slug);
        }),
        generations: i.generations.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return { generations: await generationsIn(deps, input) };
        }),
        holds: i.holds.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return await holdsOf(deps, input);
        }),
        restoreFiles: i.restoreFiles.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { on: input.hostId, snapshot: input.snapshot, to: input.to } });
            yield* restoreFiles(deps, input);
        }),
        restoreInto: i.restoreInto.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { on: input.hostId, snapshot: input.snapshot, over: "the sandbox" } });
            yield* restoreInto(deps, input);
        }),
        setOutside: i.setOutside.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            // Not the place: an address may carry a name nobody meant for the log.
            noteAudit({ target: input.hostId, details: { copyOutside: input.place === "" ? "off" : "set" } });
            return await setOutside(deps, input);
        }),
        copyOutside: i.copyOutside.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.hostId, details: { copiedOutside: input.slugs ?? "all" } });
            yield* copyOutside(deps, input);
        }),
        accept: i.accept.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { on: input.hostId, accepted: "newest backup" } });
            return await acceptNewest(deps, input.hostId, input.slug);
        }),
        check: i.check.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return await checkNow(deps, input.hostId, input.slug);
        }),
    };
};
