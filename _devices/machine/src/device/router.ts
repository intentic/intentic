import { narrate } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceFlowLine, DeviceSandboxFlow, DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import type { CiDisk } from "@intentic/sandbox-contract/schemas/ci-disk";
import type { HostCrashEvent, HostMemory } from "@intentic/sandbox-contract/schemas/hosts";
import type { ProjectDelivery, ProjectDeliveryResult } from "@intentic/sandbox-contract/schemas/project-delivery";
import type { FindFiles, FolderListing, FoundFiles, ListFolder } from "@intentic/sandbox-contract/schemas/computer-files";
import type { CopyFile, CopyFileResult } from "@intentic/sandbox-contract/schemas/device-files";
import type { StageArtifact, StageArtifactResult } from "@intentic/sandbox-contract/schemas/device-artifacts";
import type { StackOperationAnswer, StackOperationAsk } from "@intentic/sandbox-contract/schemas/device-stacks";
import { implement, ORPCError } from "@orpc/server";
import { audit } from "./audit.js";
import { ciDisk } from "./ci-disk/ci-disk.js";
import { setEgress } from "./egress/set-egress.js";
import { readGrant, tolerantDeviceContract } from "./grant.js";
import { calling } from "./indicator.js";
import { catchLoopback } from "./loopback-catch.js";
import { handleMcpMessage } from "./mcp.js";
import { ScopeError } from "./policy.js";
import { machineRemote } from "./remote/remote.js";
import { machineRemotedService } from "./remote/remoted-service.js";
import { forgetAdminReadiness } from "./tools/admin/admin-ready.js";
import { stageArtifact } from "./tools/programs/artifacts.js";
import { findFiles } from "./tools/browse/find-files.js";
import { listFolder } from "./tools/browse/list-folder.js";
import { copyFile } from "./tools/copy/file-copy.js";
import { dialLoopback } from "./tools/programs/device-tunnel.js";
import { hostFacts } from "./tools/describe.js";
import { hostMemoryReading } from "../environments/host-memory-reading.js";
import { windowsCrashEvents } from "../environments/windows-crash-events.js";
import { reachFix, reachPlan } from "../reach/fix.js";
import { forgetHostSettings } from "../reach/host-reach.js";
import { DeliveryRefused, deliverProject } from "../sync/project/project-delivery.js";
import {
    keyringCapture,
    keyringCopies,
    keyringInbox,
    type KeyringLink,
    keyringNeed,
    keyringPhoneFill,
    keyringPhonePair,
    keyringRelease,
    keyringShares,
    keyringSyncDeliver,
    keyringSyncOutbox,
    keyringSyncPair,
    keyringSyncState,
    keyringType,
} from "../keyring/relay.js";
import { machineReport } from "../sync/report.js";
import { machinePhoneLeases } from "./sandbox-rounds/room-ledger/phone-leases.js";
import { roomLedger } from "./sandbox-rounds/room-ledger/room-ledger.js";
import { runAgentOp } from "./tools/agent.js";
import { backupFlow, isBackupOp } from "./tools/backup/sandbox-backup.js";
import { moveSandbox } from "./tools/move/sandbox-move.js";
import { machineStackOperations } from "./tools/stacks/operations/operations.js";
import { secondStep } from "./tools/second/second-host.js";
import type { LineSink } from "./tools/ic-run.js";
import {
    createSandbox,
    forgetShape,
    manageSandbox,
    prepareInBackground,
    reconnectSandbox,
    removeSandbox,
    reshapeSandbox,
    runnerFlow,
    type SandboxSwap,
    shapeSandbox,
    swapSandbox,
    tailSandboxLogs,
} from "./tools/sandboxes.js";

// What this device answers, as the oRPC server on the socket it dialled out; the peer that dials and the peer
// that serves are independent, oRPC's websocket adapter attaches to any socket-like object. `scopes` is a live
// reference: `setScopes` takes effect on the very next tool call, not at the next reconnect.
export interface HostRuntime {
    // The sandbox this socket answers, which names it on this machine's screen while it drives the desktop.
    readonly sandboxUrl: string;
    readonly scopes: () => DeviceScopes;
    readonly setScopes: (scopes: DeviceScopes) => void;
    readonly log: (message: string) => void;
    // The daemon address this link dialled (its loopback shortcut, or the public one), for a connection the sandbox asks
    // this machine to open back to it (a `devices reach` tunnel). Undefined while it is not connected.
    readonly linkBase?: () => string | undefined;
    // Where this computer's keyring answers; absent, its own pipe (keyring/relay.ts). A test's socket otherwise.
    readonly keyringAddress?: string;
}

// A flow's callback-reported lines as the stream the browser reads (@intentic/base's `narrate`); this is only
// this wire's terminal frame.
const streamFlow = (run: Flow): AsyncGenerator<DeviceFlowLine> =>
    narrate(run, (outcome): DeviceFlowLine => (outcome.ok ? { kind: "result", message: outcome.value } : { kind: "error", message: outcome.error }));

type Flow = (onLine: LineSink) => Promise<string>;
// `via` is the link the order came over (its sandbox URL), for the ops that record who asked.
type FlowFor = (flow: DeviceSandboxFlow, scopes: DeviceScopes, via: string) => Flow;

// A container that belongs to the asking sandbox rather than to a person; `slug` is the runner's name. The parent's
// shape rides to `ic` as files, so the runner starts as its twin instead of a bare base image.
const runnerFlowFor: FlowFor =
    ({ op, slug, parentUrl, pair, definition, overlay, overlayHash }, scopes) =>
    (onLine) =>
        runnerFlow(
            op === "runner-remove" ? op : "runner-up",
            slug,
            parentUrl,
            pair,
            {
                ...(definition === undefined ? {} : { definition }),
                ...(overlay === undefined ? {} : { overlay }),
                ...(overlayHash === undefined ? {} : { overlayHash }),
            },
            scopes,
            onLine,
        );

// The ones that move a sandbox between images, or put a built one into it (`apply`), all one `ic` flow; `hash` pins which overlay, and a
// rollback's `to` which of the versions kept on the machine it goes back to.
const swapFlowFor =
    (swap: SandboxSwap): FlowFor =>
    ({ slug, hash, to }, scopes) =>
    (onLine) =>
        swapSandbox(swap, slug, hash, scopes, onLine, to);

const moveFlowFor =
    (op: Parameters<typeof moveSandbox>[0]): FlowFor =>
    (flow, scopes) =>
    (onLine) =>
        moveSandbox(op, flow, scopes, onLine);

const backupFlowFor =
    (op: Parameters<typeof backupFlow>[0]): FlowFor =>
    (flow, scopes) =>
    (onLine) =>
        backupFlow(op, flow, scopes, onLine);

// Which function each op is, total over the op enum so a new op cannot be added without one: `logs` is a read, and every
// other op runs `ic` and narrates itself (start and restart for minutes, when a shape is saved for the next restart).
const FLOWS: Record<DeviceSandboxOp, FlowFor> = {
    start:
        ({ slug }, scopes) =>
        async (onLine) =>
            await manageSandbox("start", slug, scopes, onLine),
    stop:
        ({ slug }, scopes) =>
        async () =>
            await manageSandbox("stop", slug, scopes),
    // The same stop, recorded as asleep: the machine starts it again when somebody opens it.
    sleep:
        ({ slug }, scopes) =>
        async () =>
            await manageSandbox("sleep", slug, scopes),
    restart:
        ({ slug }, scopes) =>
        async (onLine) =>
            await manageSandbox("restart", slug, scopes, onLine),
    prepare: swapFlowFor("prepare"),
    // The same download under the background tick's rules, sent by the update card when it opens.
    "prepare-background":
        ({ slug }, scopes) =>
        (onLine) =>
            prepareInBackground(slug, scopes, onLine),
    update: swapFlowFor("update"),
    rebuild: swapFlowFor("rebuild"),
    apply: swapFlowFor("apply"),
    rollback: swapFlowFor("rollback"),
    // The same image with a different shape: whole, and when it takes effect. Refused without either, before ic runs.
    "set-shape":
        ({ slug, shape, when }, scopes) =>
        (onLine) => {
            if (shape === undefined || when === undefined) {
                throw new ORPCError("BAD_REQUEST", {
                    message: "A shape is set whole, with when it takes effect: `shape` and `when` are both required.",
                });
            }
            return shapeSandbox(slug, shape, when, scopes, onLine);
        },
    // The whole egress policy (egress/set-egress.ts): a tightening as it comes, anything else under the owner's passkey.
    "set-egress":
        ({ slug, egress, egressProof, egressOwnerKeys }, scopes, via) =>
        (onLine) => {
            if (egress === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: "An egress policy is set whole: `egress` is required." });
            }
            return setEgress({ slug, policy: egress, proof: egressProof, ownerKeys: egressOwnerKeys, via }, scopes, onLine);
        },
    "forget-shape":
        ({ slug }, scopes) =>
        (onLine) =>
            forgetShape(slug, scopes, onLine),
    // The old spelling of `set-shape`, for one release: a delta, with `later` for the next restart.
    reshape:
        ({ slug, resources, later }, scopes) =>
        (onLine) =>
            reshapeSandbox(slug, resources, scopes, onLine, { later }),
    remove:
        ({ slug }, scopes) =>
        (onLine) =>
            removeSandbox(slug, scopes, onLine),
    logs:
        ({ slug }, scopes) =>
        (onLine) =>
            tailSandboxLogs(slug, scopes, onLine),
    // setupCode carries the values a drifted sandbox is missing; nothing on this machine can supply them.
    reconnect:
        ({ slug, setupCode, platformUrl }, scopes) =>
        (onLine) =>
            reconnectSandbox(slug, setupCode, platformUrl, scopes, onLine),
    // The same claim, for a row that has never run anywhere: `slug` is what the claim will produce, not what is here.
    create:
        ({ slug, setupCode, platformUrl }, scopes) =>
        (onLine) =>
            createSandbox(slug, setupCode, platformUrl, scopes, onLine),
    "runner-up": runnerFlowFor,
    "runner-remove": runnerFlowFor,
    // One sandbox carried to another computer, a step at a time (tools/move/sandbox-move.ts); `move` is daemon-filled.
    "move-prepare": moveFlowFor("move-prepare"),
    "move-out": moveFlowFor("move-out"),
    "move-in": moveFlowFor("move-in"),
    // Backups onto a drive and back, and the daily round's switch (tools/backup/sandbox-backup.ts).
    "backup-to": backupFlowFor("backup-to"),
    "backups-in": backupFlowFor("backups-in"),
    "backup-kit": backupFlowFor("backup-kit"),
    "backup-kit-open": backupFlowFor("backup-kit-open"),
    "set-daily-backups": backupFlowFor("set-daily-backups"),
    "restore-create": backupFlowFor("restore-create"),
    "backup-delete": backupFlowFor("backup-delete"),
    "set-outside-backups": backupFlowFor("set-outside-backups"),
    "backup-outside": backupFlowFor("backup-outside"),
    "backup-look": backupFlowFor("backup-look"),
    "restore-files": backupFlowFor("restore-files"),
    "restore-into": backupFlowFor("restore-into"),
    "backup-accept": backupFlowFor("backup-accept"),
    "backup-check": backupFlowFor("backup-check"),
    // A step of naming a second computer for a sandbox (tools/second/second-host.ts).
    second:
        ({ slug, second }, scopes) =>
        (onLine) =>
            secondStep(slug, second, scopes, onLine),
};

const refusedFlow =
    (message: string): Flow =>
    () => {
        throw new ORPCError("BAD_REQUEST", { message });
    };

// The flow an order asks for. `to` belongs to a rollback alone, and the egress fields to `set-egress`: an order carrying
// one for anything else is refused rather than carried out without it, like every field this agent does not expect.
const flowFor: FlowFor = (input, scopes, via) => {
    if (input.to !== undefined && input.op !== "rollback") {
        return refusedFlow(`"to" names a version to go back to, which only a rollback takes, not ${input.op}.`);
    }
    if ((input.egress !== undefined || input.egressProof !== undefined || input.egressOwnerKeys !== undefined) && input.op !== "set-egress") {
        return refusedFlow(`An egress policy, its proof and the owner's passkeys belong to set-egress, not ${input.op}.`);
    }
    if (input.backup !== undefined && !isBackupOp(input.op)) {
        return refusedFlow(`"backup" belongs to the backup ops, not ${input.op}.`);
    }
    if (input.second !== undefined && input.op !== "second") {
        return refusedFlow(`"second" belongs to naming a second computer, not ${input.op}.`);
    }
    if (input.move !== undefined && input.op !== "move-prepare" && input.op !== "move-out" && input.op !== "move-in") {
        return refusedFlow(`"move" belongs to the steps of a move between computers, not ${input.op}.`);
    }
    return FLOWS[input.op](input, scopes, via);
};

// LANDED WORK INTO A PROJECT FOLDER (sync/project/project-delivery.ts). Behind no switch of the
// grant: the folder's own opt-in (`deliver: "auto"`, which `sync setup --project` records) is the permission, and only a folder of
// the sandbox on this link's other end is ever found. Not a tool either, so no agent can call it; the daemon does, after
// a land. Logged and audited like every call, and a refusal travels as its own sentence for the land's card.
const deliverOverLink = async (runtime: HostRuntime, delivery: ProjectDelivery): Promise<ProjectDeliveryResult> => {
    const asked = `${delivery.remoteDir} ← ${delivery.landing.agentId}${delivery.landing.title === undefined ? "" : ` (${delivery.landing.title})`}, ${delivery.files.length} file(s)`;
    try {
        const result = await deliverProject(delivery, runtime.sandboxUrl);
        const said = `${asked}: ${result.applied.length} applied, ${result.merged.length} merged, ${result.already.length} already there, ${result.conflicts.length} kept as the owner has them${result.point === undefined ? "" : `, restore point ${result.point}`}`;
        void audit({ tool: "deliverProject", ok: true, detail: `${result.folder}: ${said}` });
        runtime.log(`${runtime.sandboxUrl}: delivered ${said}`);
        return result;
    } catch (error) {
        void audit({
            tool: "deliverProject",
            ok: false,
            detail: `${asked}: ${error instanceof DeliveryRefused ? "refused" : "failed"}: ${errorMessage(error)}`,
        });
        runtime.log(`${runtime.sandboxUrl}: did not deliver ${asked}: ${errorMessage(error)}`);
        throw error instanceof DeliveryRefused
            ? new ORPCError(error.code, { message: error.message })
            : new ORPCError("INTERNAL_SERVER_ERROR", { message: errorMessage(error) });
    }
};

// What a failed call over the link answers: a refusal as FORBIDDEN, anything else as the caller's.
const linkError = (error: unknown): ORPCError<"FORBIDDEN" | "BAD_REQUEST", unknown> =>
    new ORPCError(error instanceof ScopeError ? "FORBIDDEN" : "BAD_REQUEST", { message: errorMessage(error) });

// A program the sandbox built, carried in pieces into this sandbox's runs folder (tools/programs/artifacts.ts). Behind
// "Run programs this sandbox sends", read per piece; only a commit is audited, since a build is fifty pieces.
const stageOverLink = async (runtime: HostRuntime, input: StageArtifact): Promise<StageArtifactResult> => {
    try {
        const result = await stageArtifact(input, runtime.scopes(), runtime.sandboxUrl);
        if (input.op === "commit" || (input.op === "have" && result.path !== undefined)) {
            void audit({ tool: "stageArtifact", ok: true, detail: `${input.op} ${input.name} → ${result.path ?? ""}` });
        }
        return result;
    } catch (error) {
        void audit({ tool: "stageArtifact", ok: false, detail: `${input.op}: ${error instanceof ScopeError ? "refused" : "failed"}: ${errorMessage(error)}` });
        throw linkError(error);
    }
};

// (2026-12-31) A STACK'S DEPLOY HANDED OVER WHOLE (tools/stacks/operations/): this computer finishes or undoes it whatever
// becomes of the link. Not a tool, so no agent can call it; the daemon does, for a managed deploy. Begun behind the switches
// deploy_stack needs, for the sandbox on this link's other end. Audited where one begins and is collected, never what it
// carries: its `.env` and its logins are secrets.
const operateOverLink = async (runtime: HostRuntime, input: StackOperationAsk): Promise<StackOperationAnswer> => {
    const name = input.op === "begin" ? input.deploy.name : input.name;
    const said = `${input.op} ${name} ${input.id}${input.op === "begin" ? ` at ${input.deploy.commit.slice(0, 12)}` : ""}`;
    try {
        const answer = await machineStackOperations(runtime.log).ask(input, runtime.scopes(), runtime.sandboxUrl);
        if (input.op !== "read") {
            void audit({ tool: "stackOperation", ok: true, detail: said });
        }
        return answer;
    } catch (error) {
        void audit({ tool: "stackOperation", ok: false, detail: `${said}: ${error instanceof ScopeError ? "refused" : "failed"}: ${errorMessage(error)}` });
        throw linkError(error);
    }
};

// A FILE OR A FOLDER COPIED TO OR FROM A PATH THE SANDBOX NAMES (tools/copy/file-copy.ts, `devices copy`), a chunk per call.
// Behind the file tools' own rules, read per chunk; audited where a copy opens and where it lands, and wherever one fails,
// since a copy is a thousand pieces.
const copyOverLink = async (runtime: HostRuntime, input: CopyFile): Promise<CopyFileResult> => {
    try {
        const result = await copyFile(input, runtime.scopes());
        if (input.op === "put-commit" || input.op === "get-open") {
            const what = input.op === "put-commit" ? "landed" : `read (${result.kind ?? "file"}, ${result.size ?? 0} bytes)`;
            void audit({ tool: "copyFile", ok: true, detail: `${input.op} ${result.path ?? ""} ${what}` });
        }
        return result;
    } catch (error) {
        void audit({ tool: "copyFile", ok: false, detail: `${input.op}: ${error instanceof ScopeError ? "refused" : "failed"}: ${errorMessage(error)}` });
        throw linkError(error);
    }
};

// A PERSON LOOKING FOR A FILE HERE, from the editor (tools/browse/): a folder listed, a name searched for. Behind the file
// tools' own rules and no switch, as reading is; not tools, so no agent can call them. Audited like every call, with what
// was looked at.
const browseOverLink = async <T>(tool: "listFolder" | "findFiles", detail: string, browse: () => Promise<T>, came: (answer: T) => string): Promise<T> => {
    try {
        const answer = await browse();
        void audit({ tool, ok: true, detail: `${detail}: ${came(answer)}` });
        return answer;
    } catch (error) {
        void audit({ tool, ok: false, detail: `${detail}: ${error instanceof ScopeError ? "refused" : "failed"}: ${errorMessage(error)}` });
        throw linkError(error);
    }
};

const browseProcedures = (os: DeviceImplementer, runtime: HostRuntime) => ({
    listFolder: os.listFolder.handler(
        async ({ input }: { readonly input: ListFolder }): Promise<FolderListing> =>
            await browseOverLink("listFolder", input.path ?? "the first allowed folder", async () => await listFolder(input, runtime.scopes()), (listing) => `${listing.path}, ${listing.total} in it`),
    ),
    findFiles: os.findFiles.handler(
        async ({ input, signal }: { readonly input: FindFiles; readonly signal?: AbortSignal | undefined }): Promise<FoundFiles> =>
            await browseOverLink("findFiles", JSON.stringify(input.query), async () => await findFiles(input, runtime.scopes(), { signal }), (found) => `${found.hits.length} found`),
    ),
});

type DeviceImplementer = ReturnType<typeof implement<typeof tolerantDeviceContract>>;

// The keyring on this computer, relayed (keyring/relay.ts). Behind no switch of the grant: the keyring answers to its
// own (a grant the sandbox signed, a person's yes), and this link names which sandbox asks. Not tools, so no agent can
// call them; only the daemon does, and only on an agent advertising `keyring`.
const keyringProcedures = (os: DeviceImplementer, keyring: KeyringLink) => ({
    keyringShares: os.keyringShares.handler(async () => await keyringShares(keyring)),
    keyringRelease: os.keyringRelease.handler(async ({ input }) => await keyringRelease(keyring, input)),
    keyringType: os.keyringType.handler(async ({ input }) => await keyringType(keyring, input)),
    keyringInbox: os.keyringInbox.handler(async ({ input }) => await keyringInbox(keyring, input)),
    keyringCopies: os.keyringCopies.handler(async () => await keyringCopies(keyring)),
    keyringSyncState: os.keyringSyncState.handler(async () => await keyringSyncState(keyring)),
    keyringSyncPair: os.keyringSyncPair.handler(async ({ input }) => await keyringSyncPair(keyring, input)),
    keyringSyncOutbox: os.keyringSyncOutbox.handler(async () => await keyringSyncOutbox(keyring)),
    keyringSyncDeliver: os.keyringSyncDeliver.handler(async ({ input }) => await keyringSyncDeliver(keyring, input)),
    keyringCapture: os.keyringCapture.handler(async ({ input }) => await keyringCapture(keyring, input)),
    keyringNeed: os.keyringNeed.handler(async ({ input }) => await keyringNeed(keyring, input)),
    keyringPhonePair: os.keyringPhonePair.handler(async ({ input }) => await keyringPhonePair(keyring, input)),
    keyringPhoneFill: os.keyringPhoneFill.handler(async ({ input }) => await keyringPhoneFill(keyring, input)),
});

// PEOPLE'S REMOTE DESKTOP AND TERMINALS (remote/remote.ts): this link's uplink in intentic-remoted, started or dropped.
// Behind the link's own three people switches, two hearing switches and its camera switch (the sandbox hearing this
// computer and seeing through its cameras over the same uplink), read as each call arrives; not tools, so no agent can call them, and
// audited without the token or the key. And WINDOWS' LOCK SCREEN AND ADMINISTRATOR PROMPTS (remote/remoted-service.ts):
// remoted's own Windows service read, or installed or removed through one UAC prompt the person at this computer
// answers; the daemon calls it for a person with Full access.
const remoteProcedures = (os: DeviceImplementer, runtime: HostRuntime) => ({
    remoteStart: os.remoteStart.handler(
        async ({ input }) => await machineRemote(runtime.log).start({ sandboxUrl: runtime.sandboxUrl, scopes: runtime.scopes(), log: runtime.log }, input),
    ),
    remoteStop: os.remoteStop.handler(async () => {
        await machineRemote(runtime.log).stop({ sandboxUrl: runtime.sandboxUrl, log: runtime.log });
        return { ok: true as const };
    }),
    remoteService: os.remoteService.handler(
        async ({ input }) => {
            try {
                return await machineRemotedService().run(input.action, { sandboxUrl: runtime.sandboxUrl, log: runtime.log });
            } finally {
                if (input.action !== "status") {
                    forgetHostSettings();
                    forgetAdminReadiness();
                }
            }
        },
    ),
});

const reachProcedures = (os: DeviceImplementer, runtime: HostRuntime) => {
    const link = { sandboxUrl: runtime.sandboxUrl, log: runtime.log };
    return {
        reachPlan: os.reachPlan.handler(async ({ input }) => await reachPlan(input, link)),
        reachFix: os.reachFix.handler(async ({ input }) => await reachFix(input, link)),
    };
};

// The heartbeat's answer as this agent builds it (the contract's DevicePingSchema).
interface HeartbeatAnswer {
    ok: true;
    memory?: HostMemory;
    crashes?: HostCrashEvent[];
    ciDisk?: CiDisk;
}

// (2026-11-02) The Windows side says what memory Windows has with every heartbeat, which the sandbox's room gate
// holds heavy work back on (schemas/hosts.ts, HostMemorySchema); every other side answers as before.
// (2026-11-03) It also says which GPU resets and crashes Windows logged in the last day
// (environments/windows-crash-events.ts), which the sandbox explains its restarts with and pauses GPU work on.
// (2026-11-26) And beside Windows' figures, the WSL VM's footprint and the free memory it cannot give back
// (environments/host-memory-reading.ts).
// (2026-12-22) And from a computer that hosts CI runners, how the disk they fill stands and when its upkeep last
// reported (ci-disk/ci-disk.ts).
const heartbeat = (runtime: HostRuntime): HeartbeatAnswer => {
    const memory = hostMemoryReading();
    const crashes = windowsCrashEvents(runtime.log);
    const disk = ciDisk(runtime.log);
    const answer: HeartbeatAnswer = { ok: true };
    if (memory !== undefined) {
        answer.memory = memory;
    }
    if (crashes !== undefined && crashes.length > 0) {
        answer.crashes = crashes;
    }
    if (disk !== undefined) {
        answer.ciDisk = disk;
    }
    return answer;
};

export const createHostRouter = (runtime: HostRuntime) => {
    const os = implement(tolerantDeviceContract);
    // Switches a grant carried that this agent does not know, each said once per link rather than on every reconnect.
    const unknownSaid = new Set<string>();
    // The keyring is asked for the sandbox on this link's other end, never one a call names.
    const keyring = { sandboxUrl: runtime.sandboxUrl, address: runtime.keyringAddress };
    return os.router({
        // The link's log hears a failed read of the power settings (power/host-power.ts), once until one works again.
        describe: os.describe.handler(async () => await hostFacts(runtime.scopes(), runtime.log, runtime.sandboxUrl)),
        // Behind "Run commands" like `status`; FORBIDDEN is the one refusal the sandbox reads as that switch.
        report: os.report.handler(async () => {
            if (runtime.scopes().shell !== "on") {
                throw new ORPCError("FORBIDDEN", {
                    message: `"Run commands" is switched off for this device, so it does not describe its folders and ports.`,
                });
            }
            return await machineReport();
        }),
        // Read tolerantly (grant.ts): a switch a newer sandbox added is left off rather than refused, since a refusal
        // here drops the link and the sandbox redials it forever.
        setScopes: os.setScopes.handler(({ input }) => {
            const { scopes, unknown } = readGrant(input);
            runtime.setScopes(scopes);
            runtime.log(
                `permissions updated: commands ${scopes.shell}, writes ${scopes.write}, screen ${scopes.screen}; people may view ${scopes.remoteView}, control ${scopes.remoteControl}, open terminals ${scopes.remoteTerminal}; the sandbox may hear output ${scopes.hearOutput}, the microphone ${scopes.hearMic}, see through its cameras ${scopes.seeCamera}`,
            );
            // People's, the hearing and the camera switches reach remoted at once, without waiting for its next remoteStart
            // (remote/remote.ts).
            void machineRemote(runtime.log)
                .scopesChanged(runtime.sandboxUrl, scopes)
                .catch((cause: unknown) => runtime.log(`${runtime.sandboxUrl}: could not pass people's switches on to remoted (${errorMessage(cause)})`));
            const news = unknown.filter((name) => !unknownSaid.has(name));
            if (news.length > 0) {
                for (const name of news) {
                    unknownSaid.add(name);
                }
                runtime.log(
                    `${runtime.sandboxUrl}: the permissions it pushed include ${news.join(", ")}, which this agent does not know; they stay off here until the agent is updated.`,
                );
            }
            // Caching it on disk belongs to the connection (see connection.ts), not this router: a device answers to a
            // list of sandboxes now, and the connection owns this one's entry in it.
            return { ok: true };
        }),
        ping: os.ping.handler(() => heartbeat(runtime)),
        // The one opaque procedure. Its payload is MCP, understood by handleMcpMessage and the tool it names, not by
        // this contract or the daemon. Run as this link's call, so what it does to the desktop is shown under its name.
        mcp: os.mcp.handler(async ({ input }) => await calling.run(runtime, async () => await handleMcpMessage(input, runtime.scopes()))),
        // Read here, per call, exactly as the MCP handler reads them: a stream opened before the owner flipped a
        // switch must not outlive the decision.
        runSandboxFlow: os.runSandboxFlow.handler(({ input }) => streamFlow(flowFor(input, runtime.scopes(), runtime.sandboxUrl))),
        // The agent's own update/restart, through the same adapter, and the one stream whose ending is not its answer:
        // both ops kill the process serving this socket. The work is detached first (tools/agent.ts); the reader
        // confirms by the version.
        runAgentFlow: os.runAgentFlow.handler(({ input }) => streamFlow((onLine) => runAgentOp(input.op, onLine, input))),
        // A sign-in's loopback redirect, caught here for the sandbox that started it (loopback-catch.ts). Behind no
        // switch: only the sandbox's own sign-in arms it, never a tool, it binds loopback alone, and what it catches is
        // worthless without the verifier the sandbox keeps.
        catchLoopback: os.catchLoopback.handler(({ input, signal }) =>
            catchLoopback(input, signal, (message) => runtime.log(`${runtime.sandboxUrl}: ${message}`)),
        ),
        deliverProject: os.deliverProject.handler(async ({ input }) => await deliverOverLink(runtime, input)),
        // One connection of a `devices reach` tunnel: dial this machine's own port, or a host its network reaches, then back
        // to the sandbox (device-tunnel.ts).
        dialLoopback: os.dialLoopback.handler(async ({ input }) => {
            try {
                return await dialLoopback(input, runtime.scopes(), runtime.linkBase?.());
            } catch (error) {
                throw linkError(error);
            }
        }),
        // The keyring on this computer, relayed (keyringProcedures below).
        ...keyringProcedures(os, keyring),
        stageArtifact: os.stageArtifact.handler(async ({ input }) => await stageOverLink(runtime, input)),
        copyFile: os.copyFile.handler(async ({ input }) => await copyOverLink(runtime, input)),
        ...browseProcedures(os, runtime),
        // People's remote desktop and terminals (remoteProcedures above).
        ...remoteProcedures(os, runtime),
        ...reachProcedures(os, runtime),
        // WHAT THE SANDBOXES ON THIS COMPUTER SHARE (sandbox-rounds/room-ledger/): the memory each one's gate holds on its
        // pool, and whose turn it is at a phone attached here, both keyed by this link's sandbox and never by what the
        // call says. Behind no switch: neither reaches anything on this computer, and each answers in totals alone.
        roomLedger: os.roomLedger.handler(({ input }) => roomLedger().exchange(runtime.sandboxUrl, input)),
        phoneLease: os.phoneLease.handler(({ input }) => machinePhoneLeases().ask(runtime.sandboxUrl, input)),
        stackOperation: os.stackOperation.handler(async ({ input }) => await operateOverLink(runtime, input)),
    });
};
