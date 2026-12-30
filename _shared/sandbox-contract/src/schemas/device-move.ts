import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";

/* THE STEPS OF A MOVE BETWEEN COMPUTERS (2026-11-11, the `move-prepare`/`move-out`/`move-in` ops): the flow field the daemon
fills, and the lines both ics print, read by the daemon's move gate (sandboxes/move-gate.ts). */

// The plan is ic's own (`ic sandbox move-out --plan-only`), read here only for what the owner's card says: loose, so
// everything ic put in it reaches the target's ic unchanged, and the target's ic checks it whole.
export const DeviceMovePlanSchema = z.looseObject({
    v: z.number().int(),
    slug: z.string().min(1),
    // Every byte the copy carries: the volumes, and an image the target cannot pull or build.
    bytes: z.number().nonnegative(),
    running: z.boolean().optional(),
});
export type DeviceMovePlan = z.infer<typeof DeviceMovePlanSchema>;
// One `intentic-move: {json}` line either ic prints during a move: its step, and the fields the daemon reads. Loose,
// since each step carries fields of its own (a volume's `done`/`total`) that are only relayed.
export const DeviceMoveStepSchema = z.looseObject({
    step: z.string().min(1),
    plan: DeviceMovePlanSchema.optional(),
    publicKey: z.string().optional(),
    listen: z.array(z.string()).optional(),
    port: z.number().int().positive().optional(),
    reason: z.string().optional(),
    // On the source's `failed`: everything was sent and the connection broke before the target's verdict, so the source
    // stays stopped rather than risk two copies running; the daemon starts it again only if the target failed.
    ambiguous: z.boolean().optional(),
});
export type DeviceMoveStep = z.infer<typeof DeviceMoveStepSchema>;
const DEVICE_MOVE_LINE_PREFIX = "intentic-move: ";
// The step a printed line carries, or undefined for narration (and for a marker that is not one, printed as it came).
export const deviceMoveStepOf = (text: string): DeviceMoveStep | undefined => {
    if (!text.startsWith(DEVICE_MOVE_LINE_PREFIX)) {
        return undefined;
    }
    return parseJsonWith(text.slice(DEVICE_MOVE_LINE_PREFIX.length), DeviceMoveStepSchema);
};
// The move ops' own fields, daemon-filled and never the caller's. `id` names the move on both computers (ic's journal
// and the file `move-in` hands the key through). `stage` says which half of `move-out` runs: the read-only `plan`
// before the owner's card, or the `send`. `plan` is the source ic's own answer, carried verbatim to the target, which
// checks it again. `peer` is the other side's public key for this move (hkem/1, 1600 bytes as base64url, since
// `sandbox-move-pq`), which only the daemon carries between the flows;
// marked secret so no log or view prints it, though it is no secret (the move's keys never leave either process).
// `connect` is where the target listens, `listen` lets the source fall back to a loopback port the daemon relays.
export const DeviceSandboxMoveSchema = z.strictObject({
    id: z.string().regex(/^[0-9a-f]{8,64}$/),
    stage: z.enum(["plan", "send"]).optional(),
    plan: DeviceMovePlanSchema.optional(),
    peer: z.string().min(1).optional().meta({ secret: true }),
    connect: z.array(z.string().min(1)).optional(),
    listen: z.boolean().optional(),
    manager: z.enum(["ic", "compose"]).optional(),
    // (2026-12-09) `move-out`'s send only, and only to an agent advertising `sandbox-move-warm`: hold the stop (after the
    // warm pass, before the final changes) until the sandbox says no turn is running (`ic sandbox move-out --when-idle`,
    // read off the heartbeat ic's sleep already reads). ic prints `waiting-idle` while it holds.
    whenIdle: z.boolean().optional(),
});
export type DeviceSandboxMove = z.infer<typeof DeviceSandboxMoveSchema>;

/* THE STEPS A MOVE SAYS (`intentic-move: {json}` lines), as the editor reads them. A newer ic may say more; a page shows
an unknown step's `text` or nothing. Target: `checking`, `pulling`, `building`, `listening`, `receiving` (done/total),
`starting`, `waiting-tunnel`, `moved`, `failed`. Source: `plan`, `connected`, `warm` (done/total: the copy while it still
runs, 2026-12-09), `waiting-idle`, `stopping` (the sandbox goes offline here), `sending` (done/total: the changes since the
warm pass, or everything on a cold move), `verdict`, `moved`, `failed`. `handover` is the daemon's own (never ic's): the
sandbox serving the page is about to stop, so the stream will end without a verdict and the page should wait for it to
come back. */
export const SANDBOX_MOVE_OFFLINE_STEPS: ReadonlySet<string> = new Set(["stopping", "sending", "receiving", "verdict", "starting", "waiting-tunnel"]);

// (2026-12-09) THE EDITOR'S MOVE (sandboxMoves.plan / sandboxMoves.start, contracts/sandbox-moves.contract.ts): a person who owns both computers pressing
// "Move it" on the placement board or a sandbox's "Move to…". Their press is the consent, so no owner card is raised; the
// daemon still resolves and refuses exactly as `sandboxes move` does, in the same sentences. `to` is the target
// device's `hostId` (the connection, as the Devices list keys it); `slug` the sandbox as the machine lists it.
export const SandboxMoveAskSchema = z.strictObject({
    slug: z.string().min(1),
    to: z.string().min(1),
});
export type SandboxMoveAsk = z.infer<typeof SandboxMoveAskSchema>;

// What a move would be, read before anything stops: the source's read-only plan plus what the daemon knows about the
// pair. `warm` both computers advertise `sandbox-move-warm`; `base` the target still keeps this sandbox's copy from an
// earlier move, so only the changes since cross; `self` it is the sandbox answering this call (the page will go
// quiet and come back). `offlineMs` the daemon's estimate of the stop-to-start window, when it has one to give.
export const SandboxMovePlanAnswerSchema = z.discriminatedUnion("ok", [
    z.object({
        ok: z.literal(true),
        slug: z.string(),
        label: z.string(),
        from: z.object({ hostId: z.string(), name: z.string() }),
        to: z.object({ hostId: z.string(), name: z.string() }),
        bytes: z.number().nonnegative(),
        running: z.boolean(),
        warm: z.boolean(),
        base: z.boolean(),
        self: z.boolean(),
        offlineMs: z.number().nonnegative().optional(),
    }),
    // The refusal in the gate's own words, and when there is one switch or update to fix it, which computer and what.
    z.object({
        ok: z.literal(false),
        message: z.string(),
        fix: z.object({ hostId: z.string(), kind: z.enum(["manage-sandboxes", "update-agent", "link-device"]) }).optional(),
    }),
]);
export type SandboxMovePlanAnswer = z.infer<typeof SandboxMovePlanAnswerSchema>;

export const SandboxMoveStartSchema = z.strictObject({
    slug: z.string().min(1),
    to: z.string().min(1),
    // Hold the stop until no turn is running (the default the board offers). Ignored, and said so in a `text` line, when
    // either computer lacks `sandbox-move-warm`.
    whenIdle: z.boolean().optional(),
    manager: z.enum(["ic", "compose"]).optional(),
});
export type SandboxMoveStart = z.infer<typeof SandboxMoveStartSchema>;

// One line of a running move as the editor reads it: progress from either side (an ic step with its relayed fields, or
// narration), then one `result` or `error`. Keys and addresses never appear (the daemon drops the private steps). A
// move of the sandbox serving the page ends after `handover` with neither.
export const SandboxMoveLineSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("progress"),
        side: z.enum(["source", "target", "daemon"]),
        step: z.string().optional(),
        text: z.string().optional(),
        done: z.number().nonnegative().optional(),
        total: z.number().nonnegative().optional(),
        reason: z.string().optional(),
    }),
    z.object({ kind: z.literal("result"), message: z.string(), to: z.string() }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type SandboxMoveLine = z.infer<typeof SandboxMoveLineSchema>;

// (2026-12-15) EMPTYING A COMPUTER: every sandbox on `from` moved to `to`, one after another (`slugs` narrows it). The
// plan is each one's own move plan, what they hold together, and the room the target's engine has for it.
export const SandboxEvacuateAskSchema = z.strictObject({
    from: z.string().min(1),
    to: z.string().min(1),
    slugs: z.array(z.string().min(1)).max(200).optional(),
});
export type SandboxEvacuateAsk = z.infer<typeof SandboxEvacuateAskSchema>;

export const SandboxEvacuatePlanSchema = z.object({
    from: z.object({ hostId: z.string(), name: z.string() }),
    to: z.object({ hostId: z.string(), name: z.string() }),
    sandboxes: z.array(z.object({ slug: z.string(), label: z.string(), plan: SandboxMovePlanAnswerSchema })),
    // The bytes of the sandboxes that can go; the target engine's free bytes when it said them.
    totalBytes: z.number().nonnegative(),
    freeBytes: z.number().nonnegative().optional(),
    // False only when the target said its room and the total does not fit in it (with a tenth of its disk kept free).
    fits: z.boolean(),
});
export type SandboxEvacuatePlan = z.infer<typeof SandboxEvacuatePlanSchema>;

/** The share of the target's whole disk that emptying a computer onto it leaves free: an engine run to its last byte stops working. */
export const EVACUATION_KEEP_FREE = 0.1;

/**
 * What may arrive on a disk with `free` of its `total` bytes free: the free room less a tenth of the whole disk (of the
 * free room, where the disk's size is unsaid), never below nothing. (2026-12-15: a tenth of the free room alone let 18 GB
 * onto a disk with 20 GB free, and left it 2 GB.) Pure.
 */
export const evacuationRoom = (free: number, total: number | undefined): number => Math.max(0, free - EVACUATION_KEEP_FREE * (total ?? free));

/** Whether `need` bytes fit in `evacuationRoom`; room nobody said is no refusal. Pure. */
export const evacuationFits = (need: number, free: number | undefined, total: number | undefined): boolean =>
    free === undefined || need <= evacuationRoom(free, total);

// One line of emptying a computer: which sandbox goes now, a line of its own move, and the summary at the end. The
// sandbox serving the page goes last, and its move ends the stream at its handover, with no summary.
export const SandboxEvacuateLineSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("sandbox"), slug: z.string(), label: z.string(), index: z.number().int().nonnegative(), count: z.number().int().positive() }),
    z.object({ kind: z.literal("move"), slug: z.string(), line: SandboxMoveLineSchema }),
    z.object({
        kind: z.literal("done"),
        moved: z.array(z.string()),
        failed: z.array(z.object({ slug: z.string(), message: z.string() })),
    }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type SandboxEvacuateLine = z.infer<typeof SandboxEvacuateLineSchema>;

// (2026-12-09) What a sandbox actually uses (`DeviceSandbox.usage`), as distinct from the share it may use (`resources`):
// memory in use now (the container's own cgroup reading), and the bytes its volumes hold on disk, which is what a move
// would copy. Measured by ic and cached between listings, since sizing volumes is slow; absent from an older ic and
// before the first measurement. `measuredAt` says how fresh the disk figure is.
export const DeviceSandboxUsageSchema = z.object({
    memoryBytes: z.number().nonnegative().optional(),
    diskBytes: z.number().nonnegative().optional(),
    measuredAt: z.number().optional(),
});
export type DeviceSandboxUsage = z.infer<typeof DeviceSandboxUsageSchema>;

// (2026-12-09) `Device.movedAway`: A sandbox that moved away from this computer and whose stopped copy (`<container>.moved`) it still keeps,
// for KEEP_DAYS (ic's engine/moves.blood): what "Move back" offers, and what makes moving back fast, since the copy kept here
// is the base only the changes since are sent onto. `to` is the computer it went to as ic recorded it, when it did.
export const MovedAwaySchema = z.object({
    slug: z.string(),
    name: z.string().optional(),
    to: z.string().optional(),
    movedAt: z.number(),
    keepUntil: z.number(),
    diskBytes: z.number().nonnegative().optional(),
});
export type MovedAway = z.infer<typeof MovedAwaySchema>;
