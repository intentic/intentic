// What one of the user's own machines is running.
import { z } from "zod";
import { DEVICE_BACKUP_GENERATION_OP_NAMES, DEVICE_BACKUP_OP_NAMES, DeviceBackupsSchema, DeviceLastBackupSchema, DeviceSandboxBackupSchema } from "./device-backups.js";
import {
    SandboxResourcesAskSchema,
    SandboxResourcesSchema,
    SandboxShapeSchema,
    SandboxShapeWhenSchema,
    type SandboxShape,
    type SandboxShapeWhen,
} from "./device-resources.js";
import { PortNumberSchema } from "./device-commands.js";
import { DeviceSandboxMoveSchema, MovedAwaySchema, DeviceSandboxUsageSchema } from "./device-move.js";
import { DeviceSyncSchema } from "./device-enrollment.js";
import { DeviceBridgeHoldSchema, DeviceConflictSchema, DeviceCopySchema, DeviceLowDiskSchema } from "./device-folder.js";
import { parseHostConnection, type DeviceFacts, DeviceFactsSchema, MachineIdSchema, userDistrosOf, WslEnvironmentSchema } from "./hosts.js";
import { SecondStepSchema } from "./second-host.js";
import { EgressOwnerKeysSchema, EgressPolicySchema, EgressProofSchema, EgressStatusSchema } from "./egress.js";
import { RollbackTargetSchema, UpdateOutcomeSchema } from "./updates.js";
import { DEV_VERSION } from "../state/versions.js";
import { DeviceStateCopySchema, StateCopyStatusSchema, SyncStateCopySchema } from "../sync/state-copy.js";

export {
    SandboxResourcesAskFieldsSchema,
    SandboxResourcesAskSchema,
    SandboxResourcesSchema,
    SandboxShapeSchema,
    SandboxShapeWhenSchema,
    type SandboxResources,
    type SandboxResourcesAsk,
    type SandboxShape,
    type SandboxShapeWhen,
} from "./device-resources.js";
// Desktop-sync report shape shared by the agent, daemon and browser, produced only by the agent's own `deviceReport`.
// The agent never reports `sandboxes`; the docker half is filled in by whoever reads the report, scoped to the reader's
// own pairing.

// One sandbox container on the machine, the docker half, filled in by the reader, never by the sync agent.
export const DeviceSandboxSchema = z.object({
    slug: z.string(),
    container: z.string(),
    // The display name, when the machine has one recorded. Docker knows only the container name.
    name: z.string().optional(),
    running: z.boolean(),
    image: z.string(),
    // Absent when there is no cloudflared sidecar at all; that is not the same as a sidecar that is down.
    tunnelRunning: z.boolean().optional(),
    // Absent when the reader only ran a cheap `docker ps` listing without inspecting the container.
    resources: SandboxResourcesSchema.optional(),
    // The update `ic sandbox prepare` built and left waiting for this sandbox; absent when nothing is staged.
    staged: z.object({ image: z.string(), version: z.string().optional(), channel: z.string().optional() }).optional(),
    // (2026-10-27) What ic holds and enforces for the sandbox's outbound traffic (egress.ts). Absent from an ic older
    // than `ic sandbox egress`, and from a row whose container docker would not inspect.
    egress: EgressStatusSchema.optional(),
    // Everything below is read off an `ic` new enough to know it; an older ic's listing simply lacks it.
    // What the running image says it is.
    version: z.string().optional(),
    // An interrupted swap left the old container set aside with no replacement: the sandbox is down, and `start` (or
    // any swap) puts it back. `running` is false while this is true.
    parked: z.boolean().optional(),
    // A swap has just happened and the previous version is still parked and ready: until this moment the host watches
    // the new one and goes back by itself if it keeps crashing, never becomes ready, or loses its tunnel.
    probationUntil: z.number().optional(),
    // What the host last did about this sandbox's version (the same record the sandbox reads as `lastUpdate`).
    lastUpdate: UpdateOutcomeSchema.optional(),
    // Newest first: what `rollback` would return to, then the older versions kept on this machine for `rollback --to`.
    rollbackTargets: z.array(RollbackTargetSchema).optional(),
    // The other side of this computer that keeps it (`windows`, `linux`; from 2026-10-05 `platform/env`, e.g.
    // `linux/archlinux`, so two WSL distros are told apart). On Windows, ic on Windows and ic in WSL drive one Docker
    // engine and each lists every sandbox on it, but only the side whose ic created a sandbox runs its background rounds
    // (keeper, updates, backups, probation); absent for this side's own, and from an older ic.
    keptElsewhere: z.string().optional(),
    // How a person reads that side ("WSL (archlinux)", "Windows").
    keptElsewhereName: z.string().optional(),
    // The side that keeps it has gone silent (its keeper stopped writing `/history/.ic/keeper.json` for half an hour),
    // so this side adopted it for its rounds: `keptElsewhere` is left out, and these say whose it was and since when.
    adoptedFrom: z.string().optional(),
    keeperSilentSince: z.number().optional(),
    // (2026-10-10) Stopped by the machine's keeper after a stretch nobody needed it (`ic sandbox sleep`), and started
    // again by itself when somebody opens it. `running` is false while this is true.
    asleep: z.boolean().optional(),
    // (2026-10-16) How this machine reaches it with no network (ic's sandbox/loopback.blood): its 12-hex id from its connect
    // token (null without one), the host port its loopback listener is published on (null when it publishes none), and
    // the platform's own id for its row as its last announce said (null before one did). Absent from an older ic, and
    // from a row whose container docker would not inspect.
    sandboxId: z.string().nullable().optional(),
    localPort: z.number().int().nullable().optional(),
    platformId: z.string().nullable().optional(),
    // (2026-11-21) Whose runner this container is: its parent sandbox's address (the RUNNER_PARENT_URL it was made with)
    // and that sandbox's name as the parent last told it (runnerContract.present). Null for a person's sandbox; absent
    // from an older ic.
    runnerOf: z.object({ url: z.string(), name: z.string().nullable().optional() }).nullable().optional(),
    usage: DeviceSandboxUsageSchema.optional(), // (2026-12-09) what it actually uses (device-move.ts)
    lastBackup: DeviceLastBackupSchema.nullable().optional(), // (2026-12-15) its newest full backup (device-backups.ts)
    // (2026-12-15) What the backups that computer keeps of it take on its own disk together, as ic last measured them (after
    // each backup, and daily); null with none there, or not measured yet. Absent from an ic without `backup-delete`.
    backupBytes: z.number().nullable().optional(),
    // (2026-12-31) Its generations, when they were last checked and tried, and the copy outside that computer
    // (device-backups.ts). Absent from an ic without `backup-generations`.
    backups: DeviceBackupsSchema.optional(),
});
export type DeviceSandbox = z.infer<typeof DeviceSandboxSchema>;
// One operation on one sandbox, streamed as lines ending in a `result` or `error` frame. `prepare` builds the pending
// update without touching the container. `set-shape` sets its resources and privileges, now or for the next restart;
// `forget-shape` drops a shape saved for the next restart. `start`/`restart` apply a saved shape (all through `ic`).
// `reshape` is `set-shape`'s older spelling, kept one release. `runner-up`/`runner-remove` act on a runner (this
// sandbox's own container); gated by the `sandboxes` switch, not removal, as a runner holds no workspace to lose.
export const DeviceSandboxOpSchema = z.enum([
    "start",
    "stop",
    "restart",
    "sleep",
    "prepare",
    // `prepare` under the unattended rules (`ic sandbox prepare --auto`): nobody pressed anything, so low disk is "not
    // now" and a pinned sandbox or the version it went back from is left alone. What the update card sends by itself
    // when it opens; sent only to an agent advertising `background-prepare`.
    "prepare-background",
    "update",
    "rebuild",
    "apply", // (2026-12-09) `ic sandbox apply`: the approved overlay into the RUNNING sandbox, to agents with `live-apply`.
    "rollback",
    "reshape",
    "set-shape",
    "forget-shape",
    // (2026-10-27) Sets the sandbox's whole egress policy through `ic sandbox egress` (egress.ts). A change that only
    // tightens is carried out as it comes; any other needs `egressProof`, the owner's passkey over it, which the machine
    // agent checks against the passkeys it pinned for this sandbox. Sent only to an agent advertising `egress`.
    "set-egress",
    "remove",
    "logs",
    // The two ops that redeem a fresh setup code; every other one recreates a container from its own existing env.
    // They differ only in which row the claim names — an existing sandbox on this machine, or one that has never run
    // anywhere — which is why each checks the opposite thing about the slug before spending the code.
    "reconnect",
    "create",
    "runner-up",
    "runner-remove",
    // (2026-11-11) A sandbox carried to another of the owner's computers (`sandboxes move`, the daemon's move-gate.ts),
    // each through `ic` with the flow's `move` object: `move-out` on the computer that runs it (its plan, then the send),
    // `move-prepare` on the one it goes to (checks, image, then the receive, one long run), and `move-in` there to hand
    // the waiting receive the sender's public key. Sent only to an agent advertising `sandbox-move` and `sandbox-move-pq`.
    "move-prepare",
    "move-out",
    "move-in",
    ...DEVICE_BACKUP_OP_NAMES, // (2026-12-15) backups onto a drive and back (device-backups.ts)
    ...DEVICE_BACKUP_GENERATION_OP_NAMES, // (2026-12-31) several kept, looked after, copied outside the computer
    "second", // (2026-12-31) a step of naming a second computer (second-host.ts), to agents with `second-computer`
]);
export type DeviceSandboxOp = z.infer<typeof DeviceSandboxOpSchema>;
// STRICT, like every input a device is sent: an agent rejects a field it does not know instead of dropping it and doing
// something else (an older agent once dropped `later` and restarted a sandbox it had been asked to leave running). New
// behaviour is a new `op`, which an older agent refuses by name, and the daemon refuses an op the agent has not
// advertised before sending it (device-reports.ts).
export const DeviceSandboxFlowSchema = z.strictObject({
    op: DeviceSandboxOpSchema,
    // Sandbox slug, the runner's name for the runner ops (as `/system/runners`/`ic runner list` know it), or for
    // `create` the name the claim is about to produce — the one op where the slug is an expectation rather than a
    // lookup, and the device refuses if anything already answers to it.
    slug: z.string().min(1),
    // Approved overlay's sha256, required by `rebuild` and `apply`; only content matching it is ever built.
    hash: z.string().optional(),
    // `rollback` only: a version or pinned image from the sandbox's `rollbackTargets` to go back to instead of the
    // previous one. Sent only to an agent that advertises `rollback-to`: an older one refuses the field.
    to: z.string().min(1).optional(),
    // `set-shape` only, both required by it: the whole shape, and when it takes effect.
    // Strict too, unlike the same shape read off a report (where a newer ic's extra field must not fail an older
    // reader): an order carrying a field this agent does not know is refused rather than carried out without it. So the
    // shape's `swapGib` (2026-11-05) is sent only to a machine whose report carried it, which an older agent's never does.
    shape: z.strictObject(SandboxShapeSchema.shape).optional(),
    when: SandboxShapeWhenSchema.optional(),
    // `set-egress` only: the whole policy (required), the owner's passkey over a change that loosens it, and,
    // daemon-filled and never the caller's, the owner's passkeys the agent pins on the first `set-egress` and replaces
    // only under a proof signed by a key it already pins.
    egress: EgressPolicySchema.optional(),
    egressProof: EgressProofSchema.optional(),
    egressOwnerKeys: EgressOwnerKeysSchema.optional(),
    // READ-ONLY for one release, from pages served by sandboxes older than `set-shape`: the old `reshape` op's delta,
    // and `later` to save it for the next restart instead. Nothing new sends either.
    resources: SandboxResourcesAskSchema.optional(),
    later: z.boolean().optional(),
    // `runner-up` only, daemon-filled, never by the caller: the browser never holds the pairing credential.
    parentUrl: z.string().optional(),
    pair: z.string().optional().meta({ secret: true }),
    // Required by `reconnect` and `create`; single-sandbox and short-lived, so a leak only buys one recreate.
    setupCode: z.string().optional().meta({ secret: true }),
    // `reconnect`/`create` only, daemon-filled: the platform that minted `setupCode`, the only one that redeems it.
    platformUrl: z.string().optional(),
    // `runner-up` only, daemon-filled: `definition` carries no capabilities or secrets; `overlay`/`overlayHash` are
    // re-verified by hash before build.
    definition: z.string().optional(),
    overlay: z.string().optional(),
    overlayHash: z.string().optional(),
    // The three move ops only, daemon-filled (DeviceSandboxMoveSchema).
    move: DeviceSandboxMoveSchema.optional(),
    backup: DeviceSandboxBackupSchema.optional(), // the backup ops only (device-backups.ts)
    second: SecondStepSchema.optional(), // `second` only (second-host.ts)
});
export type DeviceSandboxFlow = z.infer<typeof DeviceSandboxFlowSchema>;
// The `ic` argv for the shape and power ops, the one place any caller spells them: the machine agent runs it and the
// Devices view prints it for a person to type when the app's route to the machine is shut. The shape travels as the
// contract's own object, one `--set <field>=<JSON value>` per field, so no caller maps a field onto a flag of its own:
// ic reads the pairs back into the contract's shape and refuses a field it does not know, as every device input does.
// `when` is the contract's own word too. A field left out keeps what ic already has for it (the shape saved for the
// next restart, else what runs): the Devices view always sends the whole shape, a model's tool call may name one
// field. Nothing is judged here; ic checks the shape against the image's run contract. Needs an ic that takes `--set`
// (the `set-shape` feature is advertised only then).
export type SandboxShapeFields = { readonly [K in keyof SandboxShape]?: SandboxShape[K] | undefined };
export const icShapeArgs = (slug: string, fields: SandboxShapeFields, when: SandboxShapeWhen): string[] => [
    "sandbox",
    "shape",
    slug,
    ...Object.entries(fields).flatMap(([field, value]) => (value === undefined ? [] : ["--set", `${field}=${JSON.stringify(value)}`])),
    "--when",
    when,
];
export const icForgetShapeArgs = (slug: string): string[] => ["sandbox", "shape", slug, "--forget"];
// Power goes through ic too, so a Start or Restart from any door applies the shape saved for the next restart.
export const icPowerArgs = (op: "start" | "stop" | "restart" | "sleep", slug: string): string[] => ["sandbox", op, slug];
// Adds the device id to the flow input; the daemon looks up machines by id. `resumeTurns` is the owner saying, as they
// restart the sandbox relaying this, that the turns it cuts should run again once it is back; the daemon keeps it for
// its next boot and never forwards it to the machine. A sandbox older than it ignores it, and the cut turns wait.
export const DeviceSandboxFlowInputSchema = DeviceSandboxFlowSchema.extend({ id: z.string().min(1), resumeTurns: z.boolean().optional() });
export type DeviceSandboxFlowInput = z.infer<typeof DeviceSandboxFlowInputSchema>;
// Streamed output, as `IntenticLineSchema`: `line` frames, then one `result` or `error` with the machine's own message, not a
// code. (2026-12-21) `event` is the line as ic's own event (sandbox-run's `IcEvent`, open-ended), absent from an older one.
export const DeviceFlowLineSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("line"), text: z.string(), event: z.looseObject({ event: z.string() }).optional() }),
    z.object({ kind: z.literal("result"), message: z.string() }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type DeviceFlowLine = z.infer<typeof DeviceFlowLineSchema>;
// Every op stops the resident process mid-command; a stream ending with no terminal frame is normal, not a failure, and
// confirmation is the version moving on the next poll. `restart` is just a bare `intentic-machine run`.
// `forget-unreachable` drops the machine's links to sandboxes the platform has said no longer exist (the edge's final
// `unknown-sandbox`, which the machine's link marks as `goneSince`) — never one that is merely down, since it is offered
// on every sandbox's page and a sibling restarting or asleep must keep this machine, and never the link carrying the
// request, which is by definition answering. Before 2026-11-17 it took any link that had failed twenty dials (about
// eight minutes), and one sandbox's button disconnected the machine from another.
// `power-stay-on` (2026-11-22) changes the power settings that would sleep the computer through scheduled work, on mains
// power only (`intentic-machine power stay-on`, `DeviceFacts.power`); only an agent advertising DEVICE_FEATURE_POWER has it.
// `update-pause` and `before-sign-in` (2026-11-27) answer Windows Update's night restarts (`update-restart` in
// host-power.ts): Windows Update paused until `until`, and Windows' boot task that starts the agent, and with it intentic's
// engine, before anyone signs in (Windows asks for permission on that PC's screen); only an agent advertising
// DEVICE_FEATURE_POWER_RESTART has them.
export const DeviceAgentOpSchema = z.enum(["upgrade", "restart", "forget-unreachable", "power-stay-on", "wsl-memory", "update-pause", "before-sign-in"]);
export type DeviceAgentOp = z.infer<typeof DeviceAgentOpSchema>;
// (2026-11-26) `memoryGb` goes with `wsl-memory` alone, the size the owner approved; sent only to an agent that advertises
// `wsl-memory`, since the input is strict and an older agent refuses a field it does not know. (2026-11-27) `until` goes
// with `update-pause` alone, the moment (epoch ms) Windows Update stays paused until.
export const DeviceAgentFlowSchema = z.strictObject({
    op: DeviceAgentOpSchema,
    memoryGb: z.number().int().min(1).max(1024).optional(),
    until: z.number().int().positive().optional(),
});
export type DeviceAgentFlow = z.infer<typeof DeviceAgentFlowSchema>;
// Adds the device id to the flow input.
export const DeviceAgentFlowInputSchema = DeviceAgentFlowSchema.extend({ id: z.string().min(1) });
export type DeviceAgentFlowInput = z.infer<typeof DeviceAgentFlowInputSchema>;
export * from "./device-commands.js";
export * from "./device-enrollment.js";
export * from "./device-move.js";

// What a synced folder reports beyond Mutagen's word, its conflicts and what the device holds back (device-folder.ts).
export * from "./device-folder.js";

// One paired sandbox as the local agent holds it; `localDir` is which folder on that device holds this sandbox's /work.
export const DevicePairingSchema = z.object({
    sandboxId: z.string(),
    // The account's name for the sandbox, stamped by the editor that reads the report (withSandboxNames); never a machine's.
    name: z.string().optional(),
    mode: z.enum(["sync", "mirror"]),
    // Set only for mode "sync", and only for the sandbox being reported to.
    localDir: z.string().optional(),
    // Which sandbox folder `localDir` holds when it is not /work itself: a project pairing's `/work/<name>`, the
    // owner's own folder, which carries no copy of the sandbox's state and no git bridge. Absent means /work.
    remoteDir: z.string().optional(),
    // Whether landed work in this project folder is delivered to `localDir` by itself (`deliverProject`). A project
    // sandbox's folder says "auto"; absent means Bring back by hand, as before. (2026-10-21) The folderless
    // `projectsHost` pairing of the one sandbox per computer went with it; an older report carrying it parses, key dropped.
    deliver: z.enum(["auto", "off"]).optional(),
    // (2026-10-20) The slug this machine's ic knows the sandbox by: how the desktop app starts or forgets a folder's sandbox.
    slug: z.string().optional(),
    // Machine-owned switch (agent's own `sync mirror off`); absent reads as "on", not merely unknown.
    mirroring: z.enum(["on", "off"]).optional(),
    // Mutagen's own status word, kept verbatim rather than reduced to a traffic light, and how far its copy is.
    mutagenStatus: z.string().optional(),
    copy: DeviceCopySchema.optional(),
    // Whole conflict count, including any Mutagen's own state truncates (`excludedConflicts`).
    conflicts: z.number().int().nonnegative().optional(),
    // Conflicted paths, capped at `CONFLICT_PATHS_MAX`; `conflicts` above is the true, uncapped count.
    conflictedPaths: z.array(DeviceConflictSchema).optional(),
    // Mutagen's word, and why the agent holds it still, owner first (DeviceSyncHoldSchema); agreeing by its next pass.
    paused: z.boolean().optional(),
    heldBy: z.array(z.string()).optional(),
    // The copy of the sandbox's own state folder kept in `localDir` (sync/state-copy.ts), from an agent that makes it
    // only when told to: always said for a folder holding /work, wanted or not. `backupStatus` is an agent's from before
    // 2026-12-26, which copies by itself whatever the sandbox's setting says until it is updated.
    stateCopy: DeviceStateCopySchema.optional(),
    backupStatus: z.string().optional(),
    // (2026-10-18) While the drive holding `localDir` is nearly full, the reading that paused its sync and git bridge; and the
    // repos whose git history stopped following for a while (device-folder.ts). Each absent while it does not hold.
    lowDisk: DeviceLowDiskSchema.optional(),
    bridgeHolds: z.array(DeviceBridgeHoldSchema).optional(),
});
export type DevicePairing = z.infer<typeof DevicePairingSchema>;
// One sandbox port and what became of it on this machine's localhost; carries a state rather than just live forwards,
// since two sandboxes can claim the same port and the loser needs a reason shown.
export const DevicePortStateSchema = z.enum([
    // Forwarded: the sandbox's listener answers on this machine's localhost at the same number.
    "mirrored",
    // Another paired sandbox already holds the port (first paired wins); `heldBy` names it.
    "held-by-sandbox",
    // Something outside this product already binds the port; not ours to name or take.
    "busy",
    // The owner told this device to leave this number alone (`sync mirror ignore`); nothing was attempted.
    "ignored",
]);
export type DevicePortState = z.infer<typeof DevicePortStateSchema>;

// Why a port the sandbox serves is not on this machine's localhost: the state minus its one success. Named here
// because the machine decides it and the browser renders it, so a new reason has to reach both at once.
export const PortSkipReasonSchema = DevicePortStateSchema.exclude(["mirrored"]);
export type PortSkipReason = z.infer<typeof PortSkipReasonSchema>;

export const DevicePortSchema = z.object({
    port: PortNumberSchema,
    host: z.enum(["127.0.0.1", "::1"]),
    // The sandbox serving the port, whose /ports listed it, not whoever ended up holding the local bind.
    sandboxId: z.string(),
    state: DevicePortStateSchema,
    // Set only for "held-by-sandbox": the sandbox id that owns the local bind instead.
    heldBy: z.string().optional(),
    // What is listening on the sandbox side (e.g. `node …/vite`), so the user can recognise it.
    command: z.string().optional(),
});
export type DevicePort = z.infer<typeof DevicePortSchema>;
// The device's one agent process; `running` gates whether the rest of a report is current (a dead loop freezes it).
export const DeviceAgentSchema = z.object({
    running: z.boolean(),
    pid: z.number().int().optional(),
    // Build on disk at `~/.intentic/bin/intentic-machine`; absent means no installed agent at all.
    installed: z.string().optional(),
    // Build actually serving, stamped in the pidfile; can lag `installed` indefinitely (see `agentBuildSkew`).
    build: z.string().optional(),
    // When the sync loop last moved; absent while nothing is paired (no loop runs). A live process can have a dead loop.
    lastTickAt: z.number().optional(),
});
export type DeviceAgent = z.infer<typeof DeviceAgentSchema>;
// Stalled only once the agent's own restart of a loop that stopped moving (machine sync/mirror.ts) is overdue.
export const WATCHER_STALL_MS = 20 * 60_000;
export const AGENT_STALL_AFTER_MS = WATCHER_STALL_MS + 2 * 60_000;
export const agentStalled = (agent: DeviceAgent, now: number): boolean =>
    agent.running && agent.lastTickAt !== undefined && now - agent.lastTickAt > AGENT_STALL_AFTER_MS;
export const DeviceReportSchema = z.object({
    // The computer this reading is from (MachineIdSchema): what a sync enrollment is stamped with when its agent posts,
    // and so what joins a machine seen through sync to the same machine seen through its card. Absent from an older agent.
    machineId: MachineIdSchema.optional(),
    // OS hostname, for the owner to read; not a join key (a WSL distro inherits the Windows machine's name).
    hostname: z.string(),
    os: z.string(),
    // Present only inside a WSL distro; the same fact rides the connect-time facts, which no scope can withhold.
    wsl: WslEnvironmentSchema.optional(),
    pairings: z.array(DevicePairingSchema),
    ports: z.array(DevicePortSchema),
    // The one agent this device runs, on disk and in flight, in one block.
    agent: DeviceAgentSchema,
    // When the machine took this reading, not when the daemon received it; the UI ages the report against this.
    capturedAt: z.number(),
});
export type DeviceReport = z.infer<typeof DeviceReportSchema>;

// Past this, a reading stops speaking for the machine and only says when it was taken. Read against the moment the
// reading was received, never the wall clock: a copy nobody has re-read is old, not evidence the machine went quiet.
export const REPORT_QUIET_AFTER_MS = 60_000;
export const reportQuiet = (report: DeviceReport, receivedAt: number): boolean => receivedAt - report.capturedAt > REPORT_QUIET_AFTER_MS;

// The environment a device's evidence describes, as opposed to the machine hosting it: `wsl:<distro>` inside a
// distro, `native` for an install on the metal. Connect-time facts are read first, since no scope can withhold them;
// facts from an agent too old to carry `hostname` say nothing, and a report without `wsl` is native, as it always
// was. Undefined is an absence of evidence, never read as agreement.
export const environmentOf = (facts: Pick<DeviceFacts, "hostname" | "wsl"> | undefined, report: DeviceReport | undefined): string | undefined => {
    const wsl = facts?.wsl ?? report?.wsl;
    if (wsl !== undefined) {
        return `wsl:${wsl.distro}`;
    }
    return facts?.hostname !== undefined || report !== undefined ? "native" : undefined;
};

// Compares running build against installed; silent when the loop is stopped, nothing installed, or installed is a dev
// build. An unstamped `running` still counts as skew.
export const agentBuildSkew = (agent: DeviceAgent): { readonly running: string | undefined; readonly installed: string } | undefined => {
    const { build: running, installed } = agent;
    if (!agent.running || installed === undefined || installed === DEV_VERSION || running === installed) {
        return undefined;
    }
    return { running, installed };
};

// Why a device that is present has no report; each value is a distinct thing for the reader to do about it.
export const DeviceGapSchema = z.enum([
    // A host capability that is enrolled but has no socket right now. Laptops sleep; this is not a fault.
    "offline",
    // Connected, but "Run commands" is off on its capability card, so it won't describe itself: no folders, no
    // ports, no agent health. Says nothing about its containers, which ride their own switch (`Device.sandboxes`).
    "scope-off",
    // The agent is there but gave no report: never posted since enrolling, or refused `report` other than by its switch.
    "unreported",
]);
export type DeviceGap = z.infer<typeof DeviceGapSchema>;
export const DeviceSchema = z.object({
    // Stable row key: the reported hostname when either door produced one, else the name that door knows it by.
    key: z.string(),
    // What to call it on screen, the user's own name for the machine wherever one exists.
    label: z.string(),
    // Desktop-sync enrollment with this sandbox; absent when reached only via a host capability.
    sync: DeviceSyncSchema.optional(),
    // The host connection's key, when this machine is also a connected device. Absent otherwise.
    hostId: z.string().optional(),
    // The card that connection is of, beside the key rather than parsed out of it: the machine's name, a label. Absent
    // with `hostId`.
    card: z.string().optional(),
    // The computer this row is an environment of, from whichever door has said (MachineIdSchema): what `machinesOf`
    // groups by. Absent when no door has, which leaves the row a computer of its own.
    machineId: MachineIdSchema.optional(),
    // Host-capability liveness; absent when there is no host capability, not the same as offline.
    online: z.boolean().optional(),
    // Carried beside the report so a device with no report still has an OS; `platform` is the normalised slug, `facts`
    // its connect-time self-description.
    platform: z.string().optional(),
    facts: DeviceFactsSchema.optional(),
    // Announced at connect; matches `report.agent.build` when known, the only version a report-less device has.
    agentVersion: z.string().optional(),
    lastSeen: z.number().optional(),
    report: DeviceReportSchema.optional(),
    silentFor: z.number().optional(), // (2026-12-16) ms the machine has left the daemon's asks unanswered (hosts/device-listing.ts)
    // The containers this machine holds, read through the host door's own `list_sandboxes` and so behind its own
    // switch ("Manage sandboxes on this device", or "Run commands"). Beside the report rather than inside it because
    // the two ride different switches: a card granting sandbox management and nothing else answers this and no
    // report at all. Absent means nobody could look — a sync-only machine, a refusal, an unread device — never that
    // the machine holds none.
    sandboxes: z.array(DeviceSandboxSchema).optional(),
    // Why `sandboxes` is absent, in the machine's own words, when it answered the listing with a refusal or a failure
    // (a switch that is off, an `ic` too old to list). Absent when it listed, or when nothing answered at all. What a
    // card falling back to a command says instead of "connect the computer": that computer IS connected (2026-10-07).
    sandboxesUnread: z.string().optional(),
    movedAway: z.array(MovedAwaySchema).optional(), // (2026-12-09) the copies it keeps of sandboxes moved away (device-move.ts)
    // Whether its card's "Manage sandboxes on this device" switch is on (HostSummary.manages). Not the same fact as
    // `sandboxes`: "Run commands" alone lists the containers, and only this switch lets one be made, started or removed,
    // so a screen offering such a press asks here first. Absent on a sync-only row and from a daemon older than it.
    manages: z.boolean().optional(),
    gap: DeviceGapSchema.optional(),
});
export type Device = z.infer<typeof DeviceSchema>;
// Device keys no machine is drawn for, each list absent when empty: enrollments no card holds, which only the owner withdraws (a land can rewrite
// the card manifest for a moment), and connections live at once that report one machine id, kept rather than deduped (hosts/host-dedupe.ts).
export const CardlessHostSchema = z.object({ id: z.string(), card: z.string(), environment: z.string() });
export type CardlessHost = z.infer<typeof CardlessHostSchema>;
export const SharedIdentitySchema = z.object({ machineId: z.string(), connections: z.array(CardlessHostSchema) });
export type SharedIdentity = z.infer<typeof SharedIdentitySchema>;
const deviceKeyNotes = { cardlessHosts: z.array(CardlessHostSchema).optional(), sharedIdentities: z.array(SharedIdentitySchema).optional() };
export const DevicesListSchema = z.object({ devices: z.array(DeviceSchema), ...deviceKeyNotes });
export type DevicesList = z.infer<typeof DevicesListSchema>;
// (2026-12-22) A reader that only needs which computers are connected and what each last said asks for `held`, and no
// computer is called for it: a backend that looks every minute, all day, would otherwise make every connected computer
// describe itself and list its containers every minute. A sandbox from before it ignores the key and reads as always.
export const DevicesReadSchema = z.object({
    held: z
        .stringbool()
        .optional()
        .describe(
            "Answer from what the sandbox already holds, without asking any computer: which are connected is as of now, what each says about itself and its sandboxes is as it last said.",
        ),
});

// The physical computer a device is an environment of. Windows and every WSL distro on it are one machine with one
// Docker engine, one screen and one set of disks, each environment holding its own agent and its own door.
export interface Machine {
    /** The card its doors hang off, else the hostname they share, else a lone uncarded device's own key. */
    readonly key: string;
    readonly label: string;
    /** Windows first, then distros by the name WSL registered: the side that owns the screen leads. */
    readonly environments: readonly Device[];
}

// Which side of a machine a device is. Its door id names the environment it connected under (`<card>::wsl:<distro>`),
// and that is all an environment nobody has reached since this daemon booted can say about itself: liveness resets on
// restart, so facts and reports are absent on a side that is merely asleep.
export const deviceEnvironment = (device: Device): string | undefined =>
    environmentOf(device.facts, device.report) ?? (device.hostId === undefined ? undefined : parseHostConnection(device.hostId).environment);

const WSL_PREFIX = "wsl:";
export const isWslDevice = (device: Device): boolean => deviceEnvironment(device)?.startsWith(WSL_PREFIX) === true;
// The distro a device runs, by whatever evidence it holds; absent on a native install and on one that has said nothing.
export const deviceDistro = (device: Device): string | undefined => {
    const environment = deviceEnvironment(device);
    return environment?.startsWith(WSL_PREFIX) === true ? environment.slice(WSL_PREFIX.length) : undefined;
};

// Native first, then distros by the name WSL registered them under rather than by their door id, which is that same
// name behind a card's and so would order a PC's distros by which card each was connected through.
const byEnvironment = (a: Device, b: Device): number =>
    Number(isWslDevice(a)) - Number(isWslDevice(b)) || (deviceDistro(a) ?? a.label).localeCompare(deviceDistro(b) ?? b.label);

// The computer a device is on, by whichever door said: its row, its connect-time facts, its report, its sync enrollment.
export const deviceMachineId = (device: Device): string | undefined =>
    device.machineId ?? device.facts?.machineId ?? device.report?.machineId ?? device.sync?.machineId;

// What makes two devices one computer: a shared card (the row's own `card`, never parsed back out of its key: one card
// is one computer, whatever either door has said about itself), or a shared machine id. Nothing else: a hostname is
// shared by a PC and its WSL distros and by two unrelated machines with the same name, so it joined things by accident.
const tokensOf = (device: Device): string[] => {
    const { card } = device;
    const machine = deviceMachineId(device);
    return [...(card === undefined ? [] : [`card:${card.toLowerCase()}`]), ...(machine === undefined ? [] : [`machine:${machine}`])];
};

// Components over both joins at once: a device holding a card token and a machine token is the evidence that merges
// the machines those tokens named, so a distro connected under a card of its own still lands on the PC it runs on.
interface Component {
    readonly tokens: Set<string>;
    readonly devices: Device[];
}

const componentsOf = (devices: readonly Device[]): Component[] => {
    const components: Component[] = [];
    for (const device of devices) {
        const tokens = tokensOf(device);
        const [head, ...merged] = components.filter((component) => tokens.some((token) => component.tokens.has(token)));
        if (head === undefined) {
            components.push({ tokens: new Set(tokens), devices: [device] });
            continue;
        }
        for (const other of merged) {
            other.tokens.forEach((token) => head.tokens.add(token));
            head.devices.push(...other.devices);
            components.splice(components.indexOf(other), 1);
        }
        for (const token of tokens) {
            head.tokens.add(token);
        }
        head.devices.push(device);
    }
    return components;
};

// Addressed by the card of the side that owns the screen, an address that does not change when a second environment
// connects — unlike a row key, which is a hostname another environment can take first. An uncarded fold has only the
// machine id its doors share, and an uncarded lone device its own key. Called what the owner calls it: the name the
// leading environment carries, unless that is nothing but its door id, which reads as a PC named after one of its
// own sides.
const machineOf = (environments: readonly Device[]): Machine => {
    const [first, ...rest] = environments;
    // A component holds the device that made it; the empty case only keeps the type honest.
    if (first === undefined) {
        return { key: "", label: "", environments };
    }
    const named =
        environments.map((device) => device.card).find((key) => key !== undefined) ?? (rest.length === 0 ? undefined : deviceMachineId(first));
    const label = first.label === first.hostId ? (first.card ?? first.label) : first.label;
    return { key: named ?? first.key, label, environments };
};

export const machinesOf = (devices: readonly Device[]): Machine[] =>
    componentsOf(devices).map((component) => machineOf(component.devices.toSorted(byEnvironment)));

// Every door whose docker reports a given sandbox slug, in list order. More than one is the ordinary case, not a
// conflict: Windows and the WSL distros on it share one engine, so each door answers for the same containers.
const doorsRunningSandbox = (devices: readonly Device[], slug: string | undefined): Device[] =>
    slug === undefined || slug === ""
        ? []
        : devices.filter((device) => device.hostId !== undefined && device.online === true && (device.sandboxes ?? []).some((box) => box.slug === slug));

// The connected, online device whose docker reports a given sandbox slug: the machine that sandbox RUNS ON, not any
// machine merely paired with it, and `undefined` for a sync-only agent, which reports no containers. Read off the row's
// own container list, not the report's: a card granting sandbox management without "Run commands" refuses to describe
// itself yet runs every swap this answer leads to, so judging it on the report printed a command one click could do.
// Answers with a door, any of which a container verb may take; a command written for a PATH may not (`hostHoldingPath`).
export const hostRunningSandbox = (devices: readonly Device[], slug: string | undefined): string | undefined =>
    doorsRunningSandbox(devices, slug)[0]?.hostId;

// A drive letter or a UNC share is a Windows path, everything else a unix one. Not a claim about where the folder is
// on disk: a path only exists in the dialect of the shell that wrote it, and a distro's checkout has no Windows name
// the line naming it would work under.
const windowsPath = (path: string): boolean => /^([A-Za-z]:[\\/]|\\\\)/.test(path);

// How a line written for a host path reaches the environment that holds it, through one door. `none` carries the
// distros that were candidates, since "this PC has two and nothing says which" is a different answer for the reader
// than "there is no way in".
export type PathReach =
    | { readonly kind: "direct" }
    | { readonly kind: "wsl"; readonly distro: string }
    | { readonly kind: "none"; readonly distros: readonly string[] };

// How this door runs a line written for this path. A door whose own shell speaks the path's dialect runs it directly;
// a Windows door onto the PC whose distro holds it CROSSES, because `run_command` takes the crossing as an argument
// (`in: "wsl:<distro>"`) and builds the argv on the machine. One connected machine is therefore enough, whichever side
// of it the owner connected.
// `wslDistros` is the gate on purpose: it and `in` shipped in the same agent release, so a machine that lists its
// distros is a machine that understands the crossing, and an older one is left to the refusal instead of being sent
// an argument it would reject. Two real distros stay a refusal that names them — nothing here knows which one has the
// folder, and the distro's own door, once connected, answers directly.
// A platform that never said what it is stays a candidate, as every other reading of device evidence does.
export const pathReach = (platform: string | undefined, facts: DeviceFacts | undefined, path: string): PathReach => {
    if (platform === undefined || (platform === "windows") === windowsPath(path)) {
        return { kind: "direct" };
    }
    const distros = platform === "windows" ? userDistrosOf(facts) : [];
    const only = distros.length === 1 ? distros[0] : undefined;
    return only === undefined ? { kind: "none", distros } : { kind: "wsl", distro: only };
};

// A path under a door's own home belongs to that door: the one thing that tells two distros of one PC apart, since
// both run sh and both answer for the same containers.
const homeHolds = (device: Device, path: string): boolean => {
    const home = device.facts?.home;
    return home !== undefined && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`));
};

// The door for a command written for a path out there — a `cd` into the dev checkout, a script inside it, the log
// beside it. One PC answers through several doors, so "which device runs this sandbox" has more than one true answer
// and only the path says which environment can open it: a sh line aimed at /home/… is a parse error on the Windows
// side of the very machine the build runs on.
// A door that runs the line itself wins over one that has to cross — the same PC, one hop fewer, and no distro to
// guess at — and among direct doors, the one whose own home holds the path, which is what tells two distros apart.
// A door that lists the sandbox answers first; where none that reaches the path does, one that could not list at all may
// (`silentDoorHolding`). Undefined only when no connected door reaches that environment, which is the state the copyable
// command exists for.
export const hostHoldingPath = (devices: readonly Device[], slug: string | undefined, path: string | undefined): string | undefined => {
    if (slug === undefined || slug === "" || path === undefined || path === "") {
        return undefined;
    }
    const listing = doorsRunningSandbox(devices, slug);
    return (doorTo(doorsReaching(listing, path), path) ?? silentDoorHolding(devices, listing, path))?.hostId;
};

interface ReachingDoor {
    readonly device: Device;
    readonly reach: PathReach;
}

const doorsReaching = (devices: readonly Device[], path: string): ReachingDoor[] =>
    devices.map((device) => ({ device, reach: pathReach(device.platform, device.facts, path) })).filter((door) => door.reach.kind !== "none");

const doorTo = (doors: readonly ReachingDoor[], path: string): Device | undefined => {
    const direct = doors.filter((door) => door.reach.kind === "direct").map((door) => door.device);
    return direct.find((device) => homeHolds(device, path)) ?? direct[0] ?? doors.find((door) => door.reach.kind === "wsl")?.device;
};

// WHOSE SILENCE IT IS. A connected machine that did not list its containers (its Docker too loaded to answer `ic`, an `ic`
// too old) has not said it lacks this sandbox, and every machine that did list has. So where one computer's silence is
// all that is left, the sandbox is there: rog at load 70 failed every listing for hours, and "Rebuild from checkout" was a
// command to paste for as long (2026-12-27). Two silent computers are a guess, and stay the command. Harmless where it is
// wrong, since each of these lines names the sandbox and a machine without it refuses. A door with commands switched off
// would refuse too, so it is never one of them; and once a door lists the sandbox, only that computer's other doors are.
const silentDoorHolding = (devices: readonly Device[], listing: readonly Device[], path: string): Device | undefined => {
    const silent = devices.filter(
        (device) => device.hostId !== undefined && device.online === true && device.sandboxes === undefined && device.gap !== "scope-off",
    );
    const beside =
        listing.length === 0
            ? silent
            : machinesOf(devices)
                  .filter((machine) => machine.environments.some((device) => listing.includes(device)))
                  .flatMap((machine) => machine.environments.filter((device) => silent.includes(device)));
    const doors = doorsReaching(beside, path);
    // A home elsewhere is evidence against a door that runs the line itself; a crossing's home is the other side's.
    const likely = doors.filter(({ device, reach }) => reach.kind === "wsl" || device.facts?.home === undefined || homeHolds(device, path));
    const pool = likely.length > 0 ? likely : doors;
    return machinesOf(pool.map((door) => door.device)).length === 1 ? doorTo(pool, path) : undefined;
};

// GET /system/sync: sandbox-level facts only, whether sync is possible, whether anything is enrolled, and raw device
// reports. Cheap: the sidebar badge reads this and must never fan out to a device.
export const SyncStatusSchema = z.object({
    enrolled: z.boolean(),
    // Whether any machine holds this sandbox's FILES, as opposed to only mirroring its ports — the difference
    // between "a copy of this work exists elsewhere" and "it does not". Absent means the daemon cannot say, which
    // readers must take as "do not claim there is no copy", the same way `available` is read.
    syncing: z.boolean().optional(),
    // Whether this sandbox can do desktop sync at all; absent means a daemon too old to say, so don't offer it.
    available: z.boolean().optional(),
    machines: z.array(DeviceReportSchema).optional(),
    // What the sandbox itself knows of the state copy (sync/state-copy.ts); absent from a sandbox older than the
    // choice, whose computers copy or not as their own agents do.
    stateCopy: StateCopyStatusSchema.optional(),
});
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

// GET /system/sync/changes: the workspace's change signal, held open by the daemon until something file sync carries has
// changed (2026-11-24). A device asks with the generation it last saw (`?after=`, beside `?epoch=`) and is answered at
// once when the daemon has moved past it or restarted since, else when a change comes or the hold runs out. A device that
// gets this answer at all knows the sandbox pushes, and lets its own scan of the sandbox fall back to a backstop.
export const SyncChangesSchema = z.object({
    // This daemon run: a restart starts the count over, so a generation is only comparable within one epoch.
    epoch: z.string(),
    // How many coalesced batches of carried changes this run has seen.
    generation: z.number().int().nonnegative(),
    // (2026-12-26) What this sandbox asks of the copy of its own state (sync/state-copy.ts); a sandbox that says
    // nothing is older than the choice, and nobody made it there.
    stateCopy: SyncStateCopySchema.optional(),
});
export type SyncChanges = z.infer<typeof SyncChangesSchema>;
