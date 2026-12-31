import { oc } from "@orpc/contract";
import { streamOf } from "../protocol/routes.js";
import { z } from "zod";
import { DeviceAgentFlowSchema, DeviceFlowLineSchema, DeviceReportSchema, DeviceSandboxFlowSchema } from "../schemas/devices.js";
import { DeviceScopesSchema } from "../schemas/capabilities.js";
import { DeviceFactsSchema, DevicePingSchema } from "../schemas/hosts.js";
import { LoopbackCatchEventSchema, LoopbackCatchSchema } from "../schemas/loopback-catch.js";
import { OkSchema } from "../schemas/shared.js";
import { ProjectDeliveryResultSchema, ProjectDeliverySchema } from "../schemas/project-delivery.js";
import { DialLoopbackSchema, StageArtifactResultSchema, StageArtifactSchema } from "../schemas/device-artifacts.js";
import { FindFilesSchema, FolderListingSchema, FoundFilesSchema, ListFolderSchema } from "../schemas/computer-files.js";
import { CopyFileResultSchema, CopyFileSchema } from "../schemas/device-files.js";
import { StackOperationAnswerSchema, StackOperationAskSchema } from "../schemas/device-stacks.js";
import { RemoteServiceInputSchema, RemoteServiceResultSchema, RemoteStartInputSchema, RemoteStartResultSchema } from "../schemas/device-remote.js";
import { ReachFixInputSchema, ReachFixResultSchema, ReachPlanInputSchema, ReachPlanSchema } from "../schemas/host-reach.js";
import { PhoneLeaseAnswerSchema, PhoneLeaseAskSchema, RoomLedgerAnswerSchema, RoomLedgerAskSchema } from "../schemas/room-ledger.js";
import {
    KeyringCaptureItemSchema,
    KeyringCaptureResultSchema,
    KeyringCopiesSchema,
    KeyringInboxItemSchema,
    KeyringInboxResultSchema,
    KeyringNeedResultSchema,
    KeyringNeedSchema,
    KeyringPhoneFillResultSchema,
    KeyringPhoneKeysSchema,
    KeyringPhonePairResultSchema,
    KeyringReleaseResultSchema,
    KeyringSharesSchema,
    KeyringSyncDeliverResultSchema,
    KeyringSyncDeliverSchema,
    KeyringSyncOutboxSchema,
    KeyringSyncPairResultSchema,
    KeyringSyncPairSchema,
    KeyringSyncStateSchema,
    KeyringTypeInputSchema,
    KeyringTypeResultSchema,
    SignedKeyringGrantSchema,
    SignedKeyringPhoneFillSchema,
} from "../schemas/keyring.js";

// What a connected device can be asked, over the socket it opened; the machine is the oRPC server, the daemon the
// client. No `.route()`: the procedure path is the address, not HTTP. Every input is strict (devices.ts says why). `mcp` stays opaque (`z.unknown()`) so a machine
// can add tools without a daemon release; validated on the machine and by the agent's MCP client.
export const deviceContract = {
    // Device facts, refreshed on connect and on demand; the agent's skill pack is written against this shape.
    describe: oc.output(DeviceFactsSchema),
    // The machine's folders, ports and agent health, answered by the agent itself; refused (FORBIDDEN) with "Run commands" off.
    report: oc.output(DeviceReportSchema),
    // Pushed on connect and on edit; the machine enforces the grant, nothing on the sandbox side checks a scope. Strict,
    // like every input here: a switch this agent does not know is refused rather than silently not enforced. The daemon
    // sends the card's whole config, so the card's `platform` is accepted and ignored.
    setScopes: oc.input(DeviceScopesSchema.extend({ platform: z.string().optional() }).strict()).output(OkSchema),
    // Daemon-driven liveness; doubles as keepalive against an idle tunnel and the gone-vs-quiet probe. (2026-11-02) The
    // Windows side also answers with what memory Windows has (DevicePingSchema), which the sandbox's room gate reads.
    ping: oc.output(DevicePingSchema),
    // One MCP JSON-RPC message forwarded verbatim in both directions, unmodified.
    mcp: oc.input(z.unknown()).output(z.unknown()),
    // Streamed for a person watching progress; the scope is checked on the machine, this only adds visibility.
    runSandboxFlow: oc.input(DeviceSandboxFlowSchema).output(streamOf(DeviceFlowLineSchema)),
    // Spawns the work detached from the socket, so restarting the agent process cannot brick a swap in progress.
    runAgentFlow: oc.input(DeviceAgentFlowSchema).output(streamOf(DeviceFlowLineSchema)),
    // Watches one loopback address on this machine for a sign-in's redirect (schemas/loopback-catch.ts); only the
    // daemon arms it, never a tool, and aborting the stream is how it stops. Sent only to an agent advertising
    // `loopback-catch`.
    catchLoopback: oc.input(LoopbackCatchSchema).output(streamOf(LoopbackCatchEventSchema)),
    // Landed work written into the owner's folder that `/work/<name>` copies (schemas/project-delivery.ts). Only the
    // daemon calls it, after a land, and only on an agent advertising `project-delivery`; the machine refuses a folder
    // that did not opt into delivery, takes a restore point first, and never writes over an edit of the owner's own.
    deliverProject: oc.input(ProjectDeliverySchema).output(ProjectDeliveryResultSchema),
    // A program this sandbox built, carried in chunks into the machine's own runs folder (schemas/device-artifacts.ts).
    // Only the daemon calls it, for the agent's `devices push`, and only on an agent advertising `programs`; the machine
    // refuses every op unless "Run programs this sandbox sends" is on.
    stageArtifact: oc.input(StageArtifactSchema).output(StageArtifactResultSchema),
    // A file or a folder copied to or from a path the agent names (schemas/device-files.ts), in chunks. Only the daemon
    // calls it, for the agent's `devices copy`, and only on an agent advertising `file-copy`; the machine holds every op
    // to its folders, and a copy onto it to "Create and change files" as well, as its file tools are.
    copyFile: oc.input(CopyFileSchema).output(CopyFileResultSchema),
    // The folders this computer allows, looked through by a person in the editor (schemas/computer-files.ts): one listed,
    // and files found by name under all of them. Only the daemon calls them, for a person with Full access, never a tool,
    // and only on an agent advertising `file-browse`; the machine holds both to the file tools' folders and protected
    // places. Aborting the call ends the search.
    listFolder: oc.input(ListFolderSchema).output(FolderListingSchema),
    findFiles: oc.input(FindFilesSchema).output(FoundFilesSchema),
    // A connection to the sandbox side of a `devices reach` tunnel: the machine dials its own 127.0.0.1:<port> and, once
    // that answered, opens a WebSocket back to /system/hosts/tunnel with the ticket. Answers once the local port took
    // the connection, or throws (nothing listening there, the switch is off). Advertised with `programs`; the machine
    // allows it when "Run commands" or "Run programs this sandbox sends" is on, either of which already reaches it.
    dialLoopback: oc.input(DialLoopbackSchema).output(z.object({ ok: z.literal(true) })),
    // The keyring on this computer (schemas/keyring.ts), relayed: the machine passes each call to intentic-keyring over its
    // local pipe and carries the answer back, ciphertext both ways where a value rides. Only the daemon calls these,
    // never a tool, so no turn can reach the keyring by naming a procedure; sent only to an agent advertising `keyring`.
    // `keyringShares` answers for the asking sandbox alone: the machine names it from the link the call came in on.
    keyringShares: oc.output(KeyringSharesSchema),
    keyringRelease: oc.input(SignedKeyringGrantSchema).output(KeyringReleaseResultSchema),
    keyringType: oc.input(KeyringTypeInputSchema).output(KeyringTypeResultSchema),
    keyringInbox: oc.input(KeyringInboxItemSchema).output(KeyringInboxResultSchema),
    keyringCopies: oc.output(KeyringCopiesSchema),
    // Keeping two of the owner's keyrings in step through this sandbox, which carries only what is sealed between them.
    keyringSyncState: oc.output(KeyringSyncStateSchema),
    keyringSyncPair: oc.input(KeyringSyncPairSchema).output(KeyringSyncPairResultSchema),
    keyringSyncOutbox: oc.output(KeyringSyncOutboxSchema),
    keyringSyncDeliver: oc.input(KeyringSyncDeliverSchema).output(KeyringSyncDeliverResultSchema),
    // The Passwords app (2026-10-19). A credential seen in this sandbox (a terminal prompt the person typed into) or on
    // the owner's phone, sealed to the keyring's inbox key: kept when remembering is on for its source.
    keyringCapture: oc.input(KeyringCaptureItemSchema).output(KeyringCaptureResultSchema),
    // An agent's need, by where the credential is to be used: the keyring matches, asks the person, and shares.
    keyringNeed: oc.input(KeyringNeedSchema).output(KeyringNeedResultSchema),
    // The owner's phone, paired with this computer's keyring and filling its autofill, carried by this sandbox.
    keyringPhonePair: oc.input(KeyringPhoneKeysSchema).output(KeyringPhonePairResultSchema),
    keyringPhoneFill: oc.input(SignedKeyringPhoneFillSchema).output(KeyringPhoneFillResultSchema),
    // People's remote desktop and terminals on this computer (2026-11-20, schemas/device-remote.ts), served by
    // intentic-remoted, which the machine starts and keeps. Only the daemon calls these, never a tool, and only on an agent
    // advertising `remote`. `remoteStart` hands over this link's uplink token and media key and answers once remoted's
    // uplink to this sandbox is up; the machine refuses it (FORBIDDEN, naming the switches) while "Let people see the
    // screen", "Let people use the mouse and keyboard" and "Let people open terminals" are all off on this link.
    // `remoteStop` drops this link's uplink, and remoted with it when no other link holds one.
    remoteStart: oc.input(RemoteStartInputSchema).output(RemoteStartResultSchema),
    remoteStop: oc.output(OkSchema),
    // Windows' lock screen and administrator prompts for people's remote access (2026-11-20, schemas/device-remote.ts):
    // intentic-remoted's own Windows service read, installed or removed, the last two through one UAC prompt on the
    // computer, which this call waits on (ten minutes at most). Only the daemon calls it, for a person with Full access,
    // and only on an agent advertising `remote-service`; the machine refuses an install (FORBIDDEN) while all three people
    // switches are off on this link.
    remoteService: oc.input(RemoteServiceInputSchema).output(RemoteServiceResultSchema),
    // Whether a person away can still reach this computer (2026-12-06, schemas/host-reach.ts): `reachPlan` decides what
    // the agent would change for the checks named and answers the exact command its administrator part runs, which the
    // daemon signs a grant over; `reachFix` does it, the administrator part through the lock-screen service on that
    // grant or through one UAC prompt (which this call waits on, ten minutes at most). Only the daemon calls them, for a
    // person with Full access, and only on an agent advertising `reach`.
    reachPlan: oc.input(ReachPlanInputSchema).output(ReachPlanSchema),
    reachFix: oc.input(ReachFixInputSchema).output(ReachFixResultSchema),
    // What the sandboxes on this computer share, kept by the computer's daemon (2026-12-26, schemas/room-ledger.ts): the
    // memory each sandbox's gate holds for work it admitted, answered with what the others on its memory pool hold, and
    // whose turn it is at a phone attached here. Only the sandbox's own gate and phone line call them, never a tool, and
    // only where the computer's daemon advertises `room-ledger` and `phone-lease`; each is keyed by the link it came in on.
    roomLedger: oc.input(RoomLedgerAskSchema).output(RoomLedgerAnswerSchema),
    phoneLease: oc.input(PhoneLeaseAskSchema).output(PhoneLeaseAnswerSchema),
    // A compose stack's deploy handed over whole (2026-12-31, schemas/device-stacks.ts): begun, read while it goes, and
    // collected once the sandbox has kept how it ended. Only the daemon calls it, for a managed deploy, never a tool, and
    // only on an agent advertising `stacks-operations`; the machine holds a begin to the switches deploy_stack needs, and
    // answers for the operations of the link it came in on alone. A begin carries rendered secrets, as deploy_stack does.
    stackOperation: oc.input(StackOperationAskSchema).output(StackOperationAnswerSchema),
};
