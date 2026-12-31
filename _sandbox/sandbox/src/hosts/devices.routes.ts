import type { DeviceFlowLine, DeviceSandboxFlowInput, DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import type { EgressOwnerKeysRead } from "@intentic/sandbox-contract/schemas/egress";
import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { runnerSlug } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { sandboxSlugOf } from "@intentic/sandbox-run";
import { implement } from "@orpc/server";
import { runnerHoldOf } from "../runners/fleet/runner-drain.js";
import { askedRestart, fileRestartResume } from "../system/restart-resume.js";
import { heldRunnerUpdate } from "../system/updates/runner-updates.js";
import type { RestartAction } from "../system/boot/restarts/restart-record.js";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { noteAudit } from "../audit/audit-http.js";
import { opt } from "../opt.js";
import { runDeviceCommand } from "./device-commands.js";
import { devices, manageDeviceSandbox, runDeviceAgentFlow } from "./device-reports.js";
import {
    deployDeviceStack,
    deviceHostStats,
    deviceStackConfig,
    deviceStackDiff,
    deviceStackFile,
    deviceStackFiles,
    deviceStackLogs,
    deviceStackOp,
    deviceStacks,
    deviceStackStats,
} from "./stacks/device-stacks.js";
import { deployManaged, managedDeployDeps } from "./stacks/managed-deploy.js";
import { deviceCiFleet, deviceCiRunnerLogs, deviceCiRunnerOp } from "./ci-fleet/device-ci-fleet.js";
import { registerDeviceCiRunner, removeDeviceCiRunner } from "../ci/fleet/runner-registration.js";
import { servingUndertaking } from "../undertakings/undertakings.routes.js";
import { egressOwnerKeys } from "./egress/owner-keys.js";
import { egressSuggestions } from "./egress/suggestions.js";
import { isOwnerBearer, requireMaintainer } from "../auth/owner-gates.js";
import { liveSharedIdentities } from "./host-dedupe.js";
import { cardlessHosts, readHostFiles } from "./host-peer.js";

// The ops that end by restarting the container they name, so a `resumeTurns` ask is about their restart.
const RESTARTING: ReadonlySet<DeviceSandboxOp> = new Set(["restart", "update", "rebuild", "rollback"]);
// The ops that stop or restart the container they name, as the restart intent spells them (boot/restart-record.ts).
const STOPPING_ACTION: ReadonlyMap<DeviceSandboxOp, RestartAction> = new Map([
    ["stop", "stop"],
    ["restart", "restart"],
    ["update", "update"],
    ["rebuild", "rebuild"],
    ["rollback", "swap"],
]);

// The owner keys a `set-egress` from this origin will carry, whether the caller is the owner whose passkey can sign a
// loosening, and the exceptions this sandbox's own cards suggest.
const egressOwnerKeysRead = async (services: Services, headers: Headers): Promise<EgressOwnerKeysRead> => {
    const [keys, owner, suggestions] = await Promise.all([
        egressOwnerKeys(services, headers.get("origin") ?? undefined),
        isOwnerBearer(services, headers),
        egressSuggestions(services),
    ]);
    return {
        ...opt("ownerKeys", keys?.ownerKeys),
        credentials: [...(keys?.credentials ?? [])],
        owner,
        slug: sandboxSlugOf(services.config.sandbox.name) ?? "",
        suggestions,
    };
};

/* The `system.*Device*` procedures, implemented where the devices themselves live rather than in system/system.routes.ts. */
export const createDeviceSystemRoutes = (services: Services) => {
    const i = implement(systemContract).$context<OrpcContext>();
    // The flow as the machine takes it, field by field: anything only this door reads (`resumeTurns`) stays here.
    const relayed = (input: DeviceSandboxFlowInput, origin: string | undefined): AsyncGenerator<DeviceFlowLine> =>
        manageDeviceSandbox(
            services,
            input.id,
            {
                op: input.op,
                slug: input.slug,
                ...(input.hash === undefined ? {} : { hash: input.hash }),
                // `rollback`'s chosen target, and the code `reconnect`/`create` redeem: dropping either rolled back to the
                // previous version instead of the one picked, and sent a reconnect with nothing to redeem.
                ...opt("to", input.to),
                ...opt("setupCode", input.setupCode),
                // `set-shape`'s payload: a whole shape and when it takes effect, a closed form the machine spells into
                // `ic` flags, never a command line.
                ...(input.shape === undefined ? {} : { shape: input.shape }),
                ...(input.when === undefined ? {} : { when: input.when }),
                // The old `reshape` op's delta and its `later`, read for one release from pages older than `set-shape`.
                ...(input.resources === undefined ? {} : { resources: input.resources }),
                ...(input.later === true ? { later: true } : {}),
                // `set-egress`'s whole policy and the owner's passkey over a loosening. Never the caller's owner keys: the
                // daemon fills its own for the origin the request came from (egress/owner-keys.ts).
                ...opt("egress", input.egress),
                ...opt("egressProof", input.egressProof),
            },
            { origin },
        );
    return {
        // The merged fleet view. No maintainer floor: this is what every devices-aware card reads to draw itself, and
        // the doors it leads to carry their own. Beside it, the device keys no card holds, which no row can show and
        // the Devices screen lists for the owner to withdraw (DELETE /system/hosts/{id}, maintainer-gated).
        devices: i.devices.handler(async ({ input }) => {
            // The cards and enrollments all three reads below start from, read once for them.
            const files = await readHostFiles(services);
            // The keys are an aside: one that cannot be read never costs the fleet view it rides beside.
            const keys = cardlessHosts(services, files).catch((error: Error) => {
                services.logger.warn({ err: error }, "devices: could not read which device keys no card holds");
                return [];
            });
            // As is a clash of identities: two live computers this sandbox cannot tell apart (host-dedupe.ts).
            const clashes = liveSharedIdentities(services, files.enrolled).catch((error: Error) => {
                services.logger.warn({ err: error }, "devices: could not read which connected devices share an identity");
                return [];
            });
            const [listed, cardless, shared] = await Promise.all([devices(services, { files, held: input?.held }), keys, clashes]);
            return {
                devices: listed,
                ...opt("cardlessHosts", cardless.length === 0 ? undefined : cardless),
                ...opt("sharedIdentities", shared.length === 0 ? undefined : shared),
            };
        }),
        // Acts on a sandbox on one of the user's devices, streaming the machine's own output; this door can also delete
        // one. Everything past the gate is the machine's call, including refusing, which arrives as the stream's own
        // terminal error.
        manageDeviceSandbox: i.manageDeviceSandbox.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, "only a sandbox maintainer can act on connected devices");
            // The owner restarting THIS sandbox and asking for the turns it cuts back: kept for the next boot, which
            // resumes them (restart-resume.ts).
            const thisSandbox = input.slug === sandboxSlugOf(services.config.sandbox.name);
            const restartsThis = RESTARTING.has(input.op) && thisSandbox;
            const resume = fileRestartResume(services.config.historyRoot);
            const action = STOPPING_ACTION.get(input.op);
            if (thisSandbox && action !== undefined) {
                await resume.announce?.({ by: "owner", host: input.id, action, reason: `the owner's ${input.op} from the Devices card` });
            }
            if (restartsThis && input.resumeTurns !== true) {
                // An ask left standing by an earlier restart whose refusal nobody stayed to relay is not this one's.
                await resume.withdraw();
            }
            const lines = relayed(input, context.headers.get("origin") ?? undefined);
            // A runner of this sandbox takes no new work until it is back, whoever asked for its update.
            const runner = input.op === "update" ? (await services.runners.list()).find(({ id, host }) => host === input.id && runnerSlug(id) === input.slug) : undefined;
            if (runner !== undefined) {
                yield* heldRunnerUpdate(runner.id, lines, runnerHoldOf(services.runnerHub));
                return;
            }
            yield* restartsThis && input.resumeTurns === true ? askedRestart(resume, Date.now(), lines) : lines;
        }),
        // What a loosening of a sandbox's network fence is signed over (egress/owner-keys.ts), with the exceptions this
        // sandbox's own cards suggest. The same floor as the op it prepares.
        egressOwnerKeys: i.egressOwnerKeys.handler(async ({ context }) => {
            await requireMaintainer(services, context.headers, "only a sandbox maintainer can change a sandbox's network fence");
            return await egressOwnerKeysRead(services, context.headers);
        }),
        // One named CLI action on a connected device (e.g. the Devices tab's Stop-mirroring button).
        // `sync-install` needs no extra gate for its mode: this floor is the same maintainer-equivalent one
        // /system/sync/pair applies to the one-liner it enrolls with (auth/owner-gates.ts).
        runDeviceCommand: i.runDeviceCommand.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only a sandbox maintainer can act on connected devices");
            return await runDeviceCommand(services, input, context.identity?.email);
        }),
        // Updates or restarts the agent on a connected device; maintainer-floored, since this replaces the binary
        // everything else on that machine runs through.
        runDeviceAgentFlow: i.runDeviceAgentFlow.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, "only a sandbox maintainer can update a connected device's agent");
            yield* runDeviceAgentFlow(services, input.id, { op: input.op });
        }),
        ...createDeviceStackRoutes(services),
        ...createDeviceCiRunnerRoutes(services),
    };
};

// Docker compose stacks on a connected device, for the Deployments board (stacks/device-stacks.ts). No requireMaintainer here,
// unlike the doors above: the board's backend calls with its extension token, which the grant middleware admits by the
// routes its manifest declares and which a bearer gate would refuse whatever it declared. A person still meets each
// route's maintainer floor there, and the computer checks its own switches on every call.
const createDeviceStackRoutes = (services: Services) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        deviceStacks: i.deviceStacks.handler(async ({ input }) => await deviceStacks(services, input.id)),
        deviceStackOp: i.deviceStackOp.handler(async ({ input }) => await deviceStackOp(services, input)),
        deviceStackLogs: i.deviceStackLogs.handler(async ({ input }) => await deviceStackLogs(services, input)),
        deviceStackStats: i.deviceStackStats.handler(async ({ input }) => await deviceStackStats(services, input)),
        deviceStackConfig: i.deviceStackConfig.handler(async ({ input }) => await deviceStackConfig(services, input)),
        deviceStackFiles: i.deviceStackFiles.handler(async ({ input }) => await deviceStackFiles(services, input)),
        deviceStackFile: i.deviceStackFile.handler(async ({ input }) => await deviceStackFile(services, input)),
        deviceStackDiff: i.deviceStackDiff.handler(async ({ input }) => await deviceStackDiff(services, input)),
        deployDeviceStack: i.deployDeviceStack.handler(async ({ input }) => await deployDeviceStack(services, input)),
        // (2026-11-25) The Deployments extension's managed deploy, its secrets filled here under the stack's grant
        // (stacks/managed-deploy.ts), and how full the computer is, for its monitor.
        deployManagedDeviceStack: i.deployManagedDeviceStack.handler(async ({ input }) => {
            noteAudit({ target: `${input.repo}:${input.name}@${input.id}` });
            return await deployManaged(managedDeployDeps(services), input);
        }),
        deviceHostStats: i.deviceHostStats.handler(async ({ input }) => await deviceHostStats(services, input.id)),
    };
};

// The self-hosted CI runners on a connected device, for the Pipelines view (ci-fleet/device-ci-fleet.ts; adding and
// removing one, which takes a GitHub token, is ../ci/fleet/runner-registration.ts). Gated as the
// stack routes are, by the routes' own floor and the computer's switches, so an extension's backend can call them.
// Registering one runs on the device for minutes, so it serves the record its request names: a window that reloaded
// meanwhile reads how it ended.
const createDeviceCiRunnerRoutes = (services: Services) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        deviceCiFleet: i.deviceCiFleet.handler(async ({ input }) => await deviceCiFleet(services, input.id)),
        deviceCiRunnerOp: i.deviceCiRunnerOp.handler(async ({ input }) => await deviceCiRunnerOp(services, input)),
        deviceCiRunnerLogs: i.deviceCiRunnerLogs.handler(async ({ input }) => await deviceCiRunnerLogs(services, input)),
        registerDeviceCiRunner: i.registerDeviceCiRunner.handler(
            async ({ input, context }) => await servingUndertaking(services, context, () => registerDeviceCiRunner(services, input)),
        ),
        removeDeviceCiRunner: i.removeDeviceCiRunner.handler(async ({ input }) => await removeDeviceCiRunner(services, input)),
    };
};
