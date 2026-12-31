import { GrantedTierSchema, MemberTierSchema } from "@intentic/sandbox-contract/schemas/shared";
import { PushNotificationSchema } from "@intentic/sandbox-contract/schemas/push";
import { ManageRightSchema } from "@intentic/sandbox-contract/schemas/members";
import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { PasskeyCosignSchema } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { WalletApprovalSubjectSchema } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { z } from "zod";
import { BootReportSchema, HostReportSchema, SetupReportSchema } from "./ingress/ingress-schemas.js";
import { SecondHostSchema, TakenOverSchema } from "./ingress/second-schemas.js";
import { WalletSignerStatusSchema } from "./ingress/wallet-schemas.js";
import { HOSTED_OVERLAY_MAX_BYTES } from "./ingress/hosted-self-schemas.js";

// Where the oRPC handler is mounted; the client link uses the same base so request URLs line up.
export const API_BASE_PATH = "/rpc";

// What machines send the platform outside /rpc (the setup claim and report, announce, boot and host reports), which the
// editor reads back off a sandbox's summary: declared with the ingress routes that carry them.
export * from "./ingress/index.js";
export * from "./hosted-offer.js";
export * from "./minted-tickets.js";

// ---- platform-native shapes. A daemon wire shape is imported from @intentic/sandbox-contract, never through here ----

// How an account can prove its address: a Google sign-in, or a code mailed to it. An account holds one or both, and
// the editor picks the proof it spends on a daemon from this (an identity assertion only for an `email` account).
export const SignInMethodSchema = z.enum(["google", "email"]);
export type SignInMethod = z.infer<typeof SignInMethodSchema>;

export const UserSchema = z.object({
    id: z.string(),
    email: z.email(),
    name: z.string(),
    image: z.string().nullable(),
    // Absent from a platform from before email sign-in, where every account is a Google one.
    signInMethods: z.array(SignInMethodSchema).optional(),
    // When the account was made. The app reads it to tell a sign-up from a return (analytics.ts `signed_up`); absent
    // from a platform from before 2026-10-15.
    createdAt: z.iso.datetime().optional(),
    // The team's own account, by the deployment's lists (api internal-accounts.ts): the editor and the desktop app tag
    // its analytics `internal: true`. Only this account's answer, never the list; absent from a platform from before
    // 2026-11-23, which reads as not internal.
    internal: z.boolean().optional(),
});
export type User = z.infer<typeof UserSchema>;

// What this platform lets a person sign in with, read by the login page before anyone has. `email` is off on a platform
// that cannot send mail.
export const SignInOptionsSchema = z.object({ google: z.boolean(), email: z.boolean() });
export type SignInOptions = z.infer<typeof SignInOptionsSchema>;

// The caller's hosted-plan billing state; `enabled: false` means the page doesn't exist at all.
// `cancelAtPeriodEnd` turns "renews" into "ends": a cancel leaves `status` active until the period runs out.
// A machine's own shape, as the row records it rather than as its rung would imply: the two differ mid-migration
// and after any edit to the ladder, and this is the one a person's machine actually is.
export const HostedShapeSchema = z.object({
    cpuKind: z.enum(["shared", "performance"]),
    cpus: z.number().int().positive(),
    memoryMb: z.number().int().positive(),
    volumeGb: z.number().int().positive(),
});

/* ONE KIND OF HOSTED HOURS, and this month of it. There are two kinds (api hosted-usage.ts), and every awake minute of
 * a hosted machine is charged to exactly one: the ACCOUNT's free hours, spent by every machine that does not stand on
 * a paid slot (released ones included), and ONE MACHINE's own month at the rung of the paid slot it stands on. A
 * sandbox on the owner's own computer spends neither: nothing of the platform's runs, so nothing is counted. */
export const HostedHoursMeterSchema = z.object({
    kind: z.enum(["free", "slot"]),
    // Awake minutes spent from these hours this month, live: a machine that is up right now counts since it woke.
    usedMinutes: z.number().int().nonnegative(),
    // The ceiling in minutes; null when nothing is counted against one (a comped account, a platform with no ceiling).
    allowanceMinutes: z.number().int().nonnegative().nullable(),
    // When the month rolls over (the first of next month, UTC).
    resetsAt: z.iso.datetime(),
    // Present while the free hours are a new account's ramp rather than the month's figure: when the full one applies.
    rampUntil: z.iso.datetime().optional(),
});
export type HostedHoursMeter = z.infer<typeof HostedHoursMeterSchema>;

export const HostedPlanMachineSchema = z.object({
    sandboxId: z.string(),
    name: z.string(),
    region: z.string(),
    // Awake since (or stopped with its stretch not yet settled). Null when asleep and settled.
    wokeAt: z.iso.datetime().nullable(),
    // Which rung sold this machine, and what it actually is.
    tier: z.string(),
    shape: HostedShapeSchema,
    // The hours this machine spends: its own month while it stands on a paid slot, otherwise the account's free hours,
    // in which case these are the same figures as `freeHours` below.
    hours: HostedHoursMeterSchema,
    // Times the kernel killed this machine for memory in the last week. A fact, and the only honest reason to put a
    // bigger machine in front of somebody; 0 says nothing and shows nothing.
    oomsThisWeek: z.number().int().nonnegative(),
    // EVERY CLOUD SANDBOX HAS A PLAN, and these three say where it stands. Optional, so an editor newer than its
    // platform reads a plan the old way. `paid`: its plan is paid for this month on the account's live subscription
    // (false on Free, and on a paid-size machine whose plan lapsed, which then spends the free hours).
    paid: z.boolean().optional(),
    // A plan change waiting: to `tier` at `at`. `at` in the future is a downgrade the owner scheduled for renewal;
    // `at` now or past is due, either an upgrade paid for and being applied, or a downgrade waiting for its machine.
    change: z.object({ tier: z.string(), at: z.iso.datetime() }).optional(),
    // The machine's latest change of size while it runs, or one that ended unfinished in the last day, so the sandbox
    // can show the restart in progress or why an upgrade has not landed yet.
    migration: z
        .object({
            state: z.enum(["planned", "snapshotting", "applying", "verifying", "done", "failed", "rolledBack"]),
            toTier: z.string(),
            startedAt: z.iso.datetime(),
            error: z.string().optional(),
        })
        .optional(),
});
export type HostedPlanMachine = z.infer<typeof HostedPlanMachineSchema>;

export const HostedPlanHostedSchema = z.object({
    // Hosted sandboxes this account may have in total, and how many at each rung; a machine occupies one slot at
    // its own rung, so the page can say "1 of 2 Standard" as well as "2 of 3".
    slots: z.number().int().nonnegative(),
    slotsByTier: z.record(z.string(), z.number().int().nonnegative()),
    machines: z.array(HostedPlanMachineSchema),
    // The account's free hours (`kind` is always `free`): what every machine off a paid slot spends, and what a new
    // hosted sandbox starts on. Present with no machine at all, since a released machine's minutes stay in it.
    freeHours: HostedHoursMeterSchema,
    // The rung a machine lands on with nothing bought, in this deployment's shape (an operator may size free its own way).
    freeTier: z.object({ id: z.string(), shape: HostedShapeSchema, monthlyHours: z.number().int().nonnegative() }),
    // Paid plans the account is billed for that no sandbox is on, by tier: a slot bought before plans belonged to
    // sandboxes, or a sandbox deleted or not made yet. The page asks which sandbox each goes on, or ends it at renewal.
    openSeats: z.record(z.string(), z.number().int().nonnegative()).optional(),
    // Free sandboxes this account can still have, counting a paid one already scheduled to become free.
    freeLeft: z.number().int().nonnegative().optional(),
});
export type HostedPlanHosted = z.infer<typeof HostedPlanHostedSchema>;

export const HostedPlanStateSchema = z.object({
    enabled: z.boolean(),
    onPlan: z.boolean(),
    comped: z.boolean().optional(),
    status: z.string().optional(),
    renewsAt: z.iso.datetime().optional(),
    cancelAtPeriodEnd: z.boolean().optional(),
    priceUsd: z.number(),
    onSale: z.array(z.string()).optional(), // Paid rungs with a Stripe price, cheapest first; absent = only `priceUsd`'s.
    hosted: HostedPlanHostedSchema.optional(),
});
export type HostedPlanState = z.infer<typeof HostedPlanStateSchema>;

// Most hosted sandboxes one plan sells; reachable by pressing a button, absorbable without review.
export const HOSTED_PLAN_MAX_SLOTS = 10;

/* ONE ATTEMPT TO MOVE A SANDBOX BETWEEN MACHINES, as the Billing page watches it. `state` walks
 * planned → snapshotting → applying → verifying → done, or ends at failed/rolledBack; `rolledBack` means the
 * machine was changed and put back, `failed` that nothing was changed at all. */
export const HostedMigrationSchema = z.object({
    id: z.string(),
    sandboxId: z.string(),
    kind: z.enum(["resize", "move"]),
    state: z.enum(["planned", "snapshotting", "applying", "verifying", "done", "failed", "rolledBack"]),
    fromTier: z.string(),
    toTier: z.string(),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().optional(),
    // Why it ended where it did, in words a person can act on; absent while it is still going or once done.
    error: z.string().optional(),
});
export type HostedMigration = z.infer<typeof HostedMigrationSchema>;

// Avatars/logos as inline data URLs, client-downscaled; caps what the API persists in a row.
export const ImageDataUrlSchema = z.string().startsWith("data:image/").max(150_000);

// A sandbox's own colour, as `#rrggbb` (lower-case or upper). The editor snaps it onto its swatch ladder when it paints.
export const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/iu);

// ---- sandboxes: the user's workspaces + shared access ----

// Two copies of one sandbox seen announcing side by side, on the owner's summary: what each copy named itself as
// (`rog (windows)`, `rog (linux)`), and since when. The tunnel keeps only one of them at a time, so the other is an
// agent and a disk nobody can reach; the owner is the one who decides which copy goes. `active` (2026-11-11) names the
// copy the platform holds to be the one that runs it, in the same words as `hosts`, when one of the two is; the other
// copy is on standby (api active-host.ts). Absent from an older platform, and while neither copy is the active one.
export const DuplicateCopiesSchema = z.object({ hosts: z.array(z.string()), since: z.string(), active: z.string().optional() });
export type DuplicateCopies = z.infer<typeof DuplicateCopiesSchema>;

// A short-lived code the recovery panel puts in the command it hands out, so the run can report back to the page that
// asked for it without a credential in the shell's history. Owner-only, own-machine sandboxes only.
export const FixCodeSchema = z.object({ code: z.string(), expiresAt: z.string() });
export type FixCode = z.infer<typeof FixCodeSchema>;

// A check-in the platform turned away, kept so the refusal isn't silent to every screen.
// Carries both the announced and expected address, since the browser can't derive the expected one itself.
export const AnnounceRefusalSchema = z.object({ announced: z.string(), expected: z.string() });
export type AnnounceRefusal = z.infer<typeof AnnounceRefusalSchema>;

// The hosted machine's power state, asked of the provider; its own route so a list avoids one call per row.
// `unknown` means keep waiting; `gone` means stop, the machine or app no longer exists.
export const HostedStatusSchema = z.object({
    machine: z.enum([
        "unknown",
        "gone",
        "created",
        "starting",
        "started",
        "stopping",
        "stopped",
        "suspended",
        "replacing",
        "destroying",
        "destroyed",
        "failed",
    ]),
});
export type HostedStatus = z.infer<typeof HostedStatusSchema>;

// A hosted sandbox's overlay build and the largest overlay the platform builds, declared beside the routes a hosted
// sandbox follows its own build by (ingress/hosted-self-schemas.ts).
export { HOSTED_OVERLAY_MAX_BYTES, HostedBuildStateSchema, HostedBuildStatusSchema } from "./ingress/hosted-self-schemas.js";
export type { HostedBuildState, HostedBuildStatus } from "./ingress/hosted-self-schemas.js";
// What the browser sends to build an overlay: content and hash, read off the daemon's /environment route.
// The platform re-hashes it, so only bytes matching what the owner reviewed get built.
export const HostedRebuildInputSchema = z.object({
    sandboxId: z.string(),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    content: z.string().min(1).max(HOSTED_OVERLAY_MAX_BYTES),
});

// The hosted machine as the browser sees it; its presence means "call wake", never "it's gone".
// State is a placement hint; only a daemon answer proves reachability. Older platforms omit it.
export const SandboxHostedSchema = z.object({
    state: z.enum(["awake", "asleep", "starting", "down", "unknown"]).optional(),
    region: z.string(),
    // Whether the machine came warm from the pool (seconds) or was built to order (a cold image pull, minutes).
    warm: z.boolean(),
    // The platform kept the image the machine ran before its last image change, so `hostedRollback` can go back to it.
    // Absent from a platform older than the field, and false until a machine has changed image once.
    canRollBack: z.boolean().optional(),
});
export type SandboxHosted = z.infer<typeof SandboxHostedSchema>;

/* A SANDBOX ASLEEP ON ITS OWN MACHINE (2026-10-29), on every tier's row. `ic`'s keeper stops a quiet sandbox and says so
 * in a host report, which only the owner's row carries (`hostReport`), so a member, and every surface reading the
 * account's other sandboxes, took a sleeping box for a broken one. While anything sleeps on a machine, that machine's
 * keeper asks the platform every few seconds whether somebody wants it back (POST /host-report/wakes), and that ask is
 * what proves the machine is up and can start it. Null while awake and for a hosted sandbox, whose `hosted.state` says
 * the same; absent from an older platform. */
export const SandboxSleepSchema = z.object({
    // When its machine last said anything about it while it slept: the report that it went to sleep, or an ask for wakes.
    heardAt: z.string(),
    // Whether that was within SLEEP_CHECK_FRESH_MS of this answer, judged on the platform's clock, not the reader's:
    // true, opening it starts it; false, its machine is off or cannot reach the platform, so nothing can start it now.
    wakeable: z.boolean(),
});
export type SandboxSleep = z.infer<typeof SandboxSleepSchema>;

// How recent a keeper's ask must be for its machine to count as up. The keeper asks every few seconds, each ask held
// up to 25 s, and the platform stamps at most once a minute (api host-report.ts), so three minutes is two missed stamps.
export const SLEEP_CHECK_FRESH_MS = 3 * 60_000;

// The `data.reason` a refusal carries when the free hosted lane (or Repair) needs a Google sign-in linked to an account
// that signs in only by email.
export const GOOGLE_REQUIRED_REASON = "google-required";

// Whether this platform can give a sandbox its own address, the tunnel fabric behind `setupCode`.
// A platform with none mints no codes; the wizard must say so before drawing the pasted-command lane.
export const AddressOfferSchema = z.object({ enabled: z.boolean() });
export type AddressOffer = z.infer<typeof AddressOfferSchema>;

// What the registry holds of a sandbox named by its 12-hex id (the `sandboxId` its daemon's /health reports), for the
// editor's recovery: `yours` the caller's own row, `other` another account's (a share that left the list included),
// `deleted` a deletion record, `unknown` neither, which is how a registry that forgot a sandbox answers. Only an
// `unknown` sandbox can be adopted.
export const SandboxStandingSchema = z.enum(["yours", "other", "deleted", "unknown"]);
export type SandboxStanding = z.infer<typeof SandboxStandingSchema>;

export const SandboxLookupSchema = z.object({
    // In the order asked, ids that are not 12-hex dropped; `id` is the caller's row id, on `yours` only.
    sandboxes: z.array(z.object({ sandboxId: z.string(), standing: SandboxStandingSchema, id: z.string().optional() })),
});
export type SandboxLookup = z.infer<typeof SandboxLookupSchema>;

// What the owner of a silent sandbox was told, for a page to say it where no push reaches (the desktop app's window, an
// open tab). `tag` is the push's own, so the two never both show.
export const SandboxSilenceSchema = z.object({
    since: z.string(),
    toldAt: z.string(),
    tag: z.string(),
    title: z.string(),
    body: z.string(),
});
export type SandboxSilence = z.infer<typeof SandboxSilenceSchema>;

export const SandboxSummarySchema = z.object({
    id: z.string(),
    name: z.string(),
    image: z.string().nullable(),
    // The owner's pick of the sandbox's colour (2026-11-24), null until one is made; absent from a platform from before,
    // which reads the same. The editor no longer reads or writes it (2026-12-04); kept until the column is dropped.
    color: z.string().nullable().optional(),
    daemonUrl: z.string().nullable(),
    lastSeenAt: z.string().nullable(),
    setupCodeClaimedAt: z.string().nullable(),
    // The machine-side setup run's last word, null until a report lands, cleared on every mint.
    setupReport: SetupReportSchema.nullable(),
    // The daemon's own last word on its boot, null until it reports; every lane, not only hosted.
    bootReport: BootReportSchema.nullable(),
    // The last check-in refused, and why; null in the common case, cleared once an announce succeeds.
    announceRefusal: AnnounceRefusalSchema.nullable(),
    /* WHEN THE CONTAINER WAS DELETED, and by which machine — reported by the removal itself, null for every sandbox that was not removed. */
    removedAt: z.string().nullable(),
    removedBy: z.string().nullable(),
    /* THE CONNECT TOKEN, on the OWNER's row only; null on a member's. */
    token: z.string().nullable(),
    // The caller's trust tier on this sandbox: `owner` for their own, the invite's granted tier for a shared
    // one. What the web gates its affordances on; the daemon independently enforces the same tier as route
    // floors, so this is a rendering fact, never the security boundary.
    tier: MemberTierSchema,
    // 2026-11-18: the tier's name before personas were renamed roles, sent beside it for one release so an
    // editor from before still reads it. Read `tier`.
    role: MemberTierSchema.optional().describe("Deprecated: the same value as `tier`, for an editor from before the rename. Read `tier`."),
    providedAddress: z.boolean(),
    // Loopback listener's certified name, or null; server-computed, since it's a different zone from the sandbox.
    localHostname: z.string().nullable(),
    // The hosted lane's machine placement, null off-platform. An asleep machine wakes when selected or retried.
    hosted: SandboxHostedSchema.nullable(),
    // (2026-10-29) Asleep on its own machine, and whether that machine can wake it (`SandboxSleepSchema`), on every tier's
    // row; null while awake and for a hosted sandbox, absent from an older platform.
    sleep: SandboxSleepSchema.nullable().optional(),
    // The version the sandbox's daemon named in its last check-in, which is what the platform knows it runs even
    // while it is down. Null until a daemon that names its version checks in; absent from an older platform.
    daemonVersion: z.string().nullable().optional(),
    // What the edge in front of `daemonUrl` DECLARES it serves beyond HTTPS over TCP (`quic`, `h3`, `webtransport`,
    // browser-wire.ts `EdgeTransport`), read off the edge's own /health. Absent from an older platform, off-platform and
    // wherever the edge declares nothing, and absent means not served: the editor opens WebTransport only where it is
    // named. Strings, not an enum, so a token a later edge adds never fails an older editor's parse.
    edgeTransports: z.array(z.string()).optional(),
    // What the machine this sandbox runs on last reported of it (`HostReportSchema`), on the owner's row of an
    // own-machine sandbox only; null until one lands, absent from an older platform. Its `at` says how old it is: the
    // editor reads one older than the outage it is explaining as silence, never as the machine's word.
    hostReport: HostReportSchema.nullable().optional(),
    // (2026-10-05) The newest report of each machine and environment that reported (at most three), newest first, on
    // the same rows as `hostReport`, which is the first of them. Absent from an older platform.
    hostReporters: z.array(HostReportSchema).optional(),
    // (2026-10-05) Two copies of this sandbox announcing side by side (`DuplicateCopiesSchema`), on the owner's row;
    // null while one copy announces alone, absent from an older platform.
    duplicateCopies: DuplicateCopiesSchema.nullable().optional(),
    // (2026-12-14) True on a row pinned to the s2s identity of a sandbox whose home is another platform (sandbox.pinIdentity),
    // so this platform's directory takes its card with no connect token; absent from an older platform and on every
    // other row, which reads the same as false.
    identityPinned: z.boolean().optional(),
    // (2026-12-24) The domain of its owner's it answers at besides `daemonUrl` (sandbox-domain.ts), once it does; absent
    // without one and from an older platform. For showing, opening and copying addresses only: the editor still talks to
    // `daemonUrl`, which no DNS change of the owner's can take away.
    ownDomain: z.string().optional(),
    // (2026-12-26) The organisation it belongs to, whose admins run it; absent on a personal one and from an older platform.
    org: z.object({ id: z.string(), name: z.string() }).optional(),
    // (2026-12-31) On its owner's row, the computer named to take it over (second-schemas.ts), null while none is; and, from
    // when its owner was told that it cannot be reached until it is back, what they were told. Absent from an older platform.
    secondHost: SecondHostSchema.nullable().optional(),
    // The last takeover by a second computer, null when none happened or the sandbox was moved since.
    takenOver: TakenOverSchema.nullable().optional(),
    silence: SandboxSilenceSchema.nullable().optional(),
});
export type SandboxSummary = z.infer<typeof SandboxSummarySchema>;

// The words of a message the platform sent by a push that carries none (the Android app's), by its tag, and where it opens.
export const SilenceNoticeSchema = z.object({ title: z.string(), body: z.string(), url: z.string(), quiet: z.boolean() });

// Days a deleted sandbox stays recoverable, platform and machine alike; `ic` (trash.blood) compiles in this integer literal.
export const SANDBOX_RECOVERY_DAYS = 7;

/* A sandbox the owner deleted, for as long as the delete can still be taken back. Carries no address, token or
 * role: a row here is not a sandbox anyone can reach, only one they can have again. */
export const TrashedSandboxSchema = z.object({
    /** The trash row's own id — NOT the deleted sandbox's, which died with it and is never reissued. */
    id: z.string(),
    name: z.string(),
    image: z.string().nullable(),
    deletedAt: z.string(),
    /** When the data behind this goes for good. */
    purgeAfter: z.string(),
    /** Whether restoring brings a machine and its disk back, or only the name and a setup to re-run. */
    hosted: z.boolean(),
});

export type TrashedSandbox = z.infer<typeof TrashedSandboxSchema>;

/* THE OWNER'S SPENDING CAPS on the platform's wallet signer (api wallet/), written over a SESSION and nowhere else. */
const WalletUsdSchema = z.string().regex(/^\d+(\.\d{1,6})?$/);
const WalletHostListSchema = z.array(z.string().min(1).max(253)).max(200);
export const WalletPolicySchema = z.object({
    network: WalletNetworkSchema,
    perPaymentMaxUsd: WalletUsdSchema,
    dailyCapUsd: WalletUsdSchema,
    // (2026-12-21) What the signer enforces itself rather than trusting the sandbox to: the largest payment it signs with
    // no approval of the owner's (default the per-payment ceiling, which keeps a wallet set up before this as it was),
    // the hosts it pays unasked (empty: any) and the hosts it never pays, and whether an approval must carry a passkey.
    // Absent fields leave the stored value as it is.
    unaskedMaxUsd: WalletUsdSchema.optional(),
    allowHosts: WalletHostListSchema.optional(),
    denyHosts: WalletHostListSchema.optional(),
    requirePasskey: z.boolean().optional(),
});
export type WalletPolicy = z.infer<typeof WalletPolicySchema>;
export const WalletPolicyStoredSchema = WalletPolicySchema.required();
export type WalletPolicyStored = z.infer<typeof WalletPolicyStoredSchema>;

// A passkey the owner pinned as an approver of their wallet: its public key as registered, so the platform can check a
// co-signature (sandbox-contract s2s/passkey-cosign.ts) without asking any sandbox. Pinning proves possession with a
// co-signature over the `pin` subject (sandbox-contract protocol/wallet/wallet-approval.ts).
export const WalletApproverSchema = z.object({
    credentialId: z.string().min(1).max(512),
    publicKey: PasskeyCosignSchema.shape.publicKey,
    rpId: z.string().min(1).max(253),
    label: z.string().max(200).optional(),
    createdAt: z.string(),
});
export type WalletApprover = z.infer<typeof WalletApproverSchema>;
export const WalletPinApproverSchema = WalletApproverSchema.omit({ createdAt: true }).extend({ cosign: PasskeyCosignSchema });

// The owner's yes on one subject (a payment a sandbox's card or need showed, or a withdrawal), made here over their
// session and, where the wallet asks for one, a passkey co-signature whose digest is the subject's. `sandboxId` and `item`
// say where the yes was given (the card's request id, the need's id; "platform" and the form's own id for a withdrawal);
// they are the co-signature's `sandbox` and `item`. An approval is good for ten minutes and for one signature.
export const WalletApproveSchema = z.object({
    sandboxId: z.string().min(1).max(200),
    item: z.string().min(1).max(200),
    subject: WalletApprovalSubjectSchema,
    cosign: PasskeyCosignSchema.optional(),
});
export const WalletApprovalSchema = z.object({
    approvalId: z.string(),
    expiresAt: z.string(),
    method: z.enum(["session", "passkey"]),
});
export type WalletApproval = z.infer<typeof WalletApprovalSchema>;

// The owner's view of one wallet: the signer's (ingress WalletSignerStatusSchema) and the approvers pinned to it.
export const WalletOwnerStatusSchema = WalletSignerStatusSchema.extend({ approvers: z.array(WalletApproverSchema) });
export type WalletOwnerStatus = z.infer<typeof WalletOwnerStatusSchema>;

// Money leaving the wallet for an address of the owner's, released by an approval of the `withdraw` subject.
export const WalletWithdrawSchema = z.object({
    network: WalletNetworkSchema,
    to: z.string().min(1).max(200),
    amountUsd: WalletUsdSchema,
    approvalId: z.string().min(1).max(64),
});

// Where the owner adds money: an on-ramp page for this wallet's address (mainnet), or a test-money faucet (testnets).
export const WalletFundSchema = z.object({ url: z.string().url(), kind: z.enum(["onramp", "faucet"]) });

// The sandbox's public base URL as the OWNER asserts it (sandbox.attach) instead of the daemon announcing it,
// the "I already run my sandbox behind a domain that works" path, where nothing ever phones home. https only:
// the web app is served over HTTPS, so a browser blocks every call to an http:// daemon as mixed content.
// Trailing slashes are dropped because each daemon call appends an absolute path (`${daemonUrl}/health`); a
// path prefix is kept, so a sandbox served under `https://example.com/sandbox` works behind the user's proxy.
export const DaemonUrlSchema = z
    .string()
    .max(255)
    .transform((value) => value.trim().replace(/\/+$/, ``))
    .refine((value) => {
        try {
            return new URL(value).protocol === "https:";
        } catch {
            return false;
        }
    }, "must be an https:// URL");

// ---- invites: sharing a sandbox with teammates by email ----

// A row in the sandbox's access roster: an email plus its derived state.
//   pending invited, link not yet accepted
//   accepted an active member
//   expired the link lapsed unaccepted (whoever manages the roster can resend)
// `expiresAt` is absent once accepted, or when there is none.
export const InviteStatusSchema = z.enum(["pending", "accepted", "expired"]);
export const InviteRecordSchema = z.object({
    email: z.string(),
    // The trust tier granted (never owner); the daemon's list is the enforced copy, this is what re-grades from.
    tier: GrantedTierSchema,
    // Sent beside `tier` for one release (2026-11-18), for an editor from before the rename.
    role: GrantedTierSchema.optional().describe("Deprecated: the same value as `tier`, for an editor from before the rename. Read `tier`."),
    // The parts of the sandbox the person runs besides their own work; absent is none.
    manages: z.array(ManageRightSchema).optional(),
    status: InviteStatusSchema,
    invitedAt: z.string(),
    expiresAt: z.string().optional(),
});
export type InviteRecord = z.infer<typeof InviteRecordSchema>;
export const InviteListSchema = z.object({ members: z.array(InviteRecordSchema) });

// How the invite link travelled; the grant is already made, so delivery never decides the mutation's verdict.
// The rest are this platform declining or failing to send, so `link` always comes back to hand over.
export const InviteDeliverySchema = z.enum(["sent", "unconfigured", "local-link", "refused"]);
export type InviteDelivery = z.infer<typeof InviteDeliverySchema>;
export const InviteSentSchema = z.object({
    members: z.array(InviteRecordSchema),
    // The accept link just minted, for the owner to hand over when mail didn't carry it.
    link: z.string(),
    delivery: InviteDeliverySchema,
    // What the mail provider said on refusal, verbatim-ish; `refused` only, fixable by whoever reads the card.
    reason: z.string().optional(),
});

// What the public accept page renders from a token, no session needed.
// `invalid` means no such token; name/email are included otherwise, so the page can prompt the right account.
export const InvitePreviewStatusSchema = z.enum(["pending", "accepted", "expired", "invalid"]);
export const InvitePreviewSchema = z.object({
    status: InvitePreviewStatusSchema,
    sandboxName: z.string().optional(),
    invitedEmail: z.string().optional(),
    // The tier the link carries, so the accept page can say what's being accepted; absent on an invalid token.
    tier: GrantedTierSchema.optional(),
    // Sent beside `tier` for one release (2026-11-18), for an accept page from before the rename.
    role: GrantedTierSchema.optional().describe("Deprecated: the same value as `tier`, for a page from before the rename. Read `tier`."),
});
export type InvitePreview = z.infer<typeof InvitePreviewSchema>;

// Zone discovery for the setup picker; a token can see multiple zones, so the user picks one first.
// Request-scoped: used for one Cloudflare listing call (the browser can't, no CORS) and then discarded.
export const CfTokenSchema = z.object({ token: z.string().min(1) });
export const CfZonesSchema = z.object({ zones: z.array(z.string()) });

// One short-lived value the install command carries, so no raw token lands in shell history.
// Redeemed at /setup/claim for a connect token and reachability grant; the address is derived, not chosen.
export const SetupCodeSchema = z.object({ code: z.string(), hostname: z.string(), expiresAt: z.string() });
export type SetupCode = z.infer<typeof SetupCodeSchema>;

// Push relay: Apple and Firebase only accept pushes from the app's own vendor, so a native install can't be posted to
// directly. The daemon posts sessionless, proven by its per-device secret; each side holds only the half it needs.

// ios: the editor's iPhone app, notified through APNs. android: an app on a phone, reached through FCM with a data-only
// message that never carries the title or the body; which app says what that message is (PushAppSchema).
export const PushPlatformSchema = z.enum(["ios", "android"]);
export type PushPlatform = z.infer<typeof PushPlatformSchema>;

// Which Android app holds the token. device: the Intentic Device app, WOKEN (`kind: "wake"`, it dials its sandbox and
// shows nothing). editor: the native editor app (dev.intentic.app), told `kind: "notify"` with only the tag, the in-app
// path and the sandbox, and it fetches the words from the daemon itself. iOS has one app, the editor, and ignores this.
export const PushAppSchema = z.enum(["device", "editor"]);
export type PushApp = z.infer<typeof PushAppSchema>;

export const PushDeviceInputSchema = z.object({
    platform: PushPlatformSchema,
    // The APNs device token as the shell reports it (hex), or the phone app's FCM registration token; opaque here, only
    // the forwarder interprets it.
    token: z.string().min(1).max(400),
    // Absent is `device`, what every Android registration meant before the editor app existed.
    app: PushAppSchema.optional(),
    // Which sandbox this registration is for, handed back in every notify so the app knows which daemon to ask; the relay
    // stores it and never interprets it. One row per (token, sandbox), so re-registering for one sandbox rotates only that
    // sandbox's secret. Absent, the token has a single row that every sandbox it is subscribed on shares, as iOS and the
    // Device app have.
    sandbox: z.string().min(1).max(200).optional(),
    // (2026-12-31) True from an app that asks the platform for the words of a message whose tag begins `silence-`
    // (`sandbox.silenceNotice`), since the sandbox it is about cannot be asked. Absent from a build from before, which is
    // sent no such message.
    platformWords: z.boolean().optional(),
});

// What a registration answers: the relay channel the web app stores on the daemon.
// `secret` is returned once and persisted only as a hash; `url` is absolute, so grants always point home.
export const PushDeviceGrantSchema = z.object({
    deviceId: z.string(),
    secret: z.string(),
    url: z.url(),
});

// A daemon's send; the notification is the daemon's own wire shape, forwarded unchanged.
export const PushSendSchema = z.object({
    deviceId: z.string().min(1),
    secret: z.string().min(1),
    notification: PushNotificationSchema,
});

// Whether APNs or FCM took the send; lets the settings page's test button prove the chain end-to-end.
export const PushSentSchema = z.object({ delivered: z.boolean() });

/* ACCOUNT-LEVEL API TOKENS (api tokens/): the credential that acts for a person outside a browser. */

// The scopes a token may carry. `provision` is held by a sandbox's `fleet` capability so an agent in it can create
// sandboxes for the owner; it cannot read a sandbox, spend the hosted plan, or mint another token.
export const ApiTokenScopeSchema = z.enum([`provision`]);
export type ApiTokenScope = z.infer<typeof ApiTokenScopeSchema>;

// A token as the Tokens page lists it. No value and no digest: the raw one was shown once at mint, and the digest is
// a lookup key, not something a reader can do anything with.
export const ApiTokenSchema = z.object({
    id: z.string(),
    label: z.string(),
    scope: ApiTokenScopeSchema,
    createdAt: z.string(),
    // Absent until something presents it; coarse to the minute, so it answers "is this one in use" and nothing finer.
    lastUsedAt: z.string().optional(),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

// The mint's answer, and the only time `token` exists anywhere but the holder's hands: it is stored as a digest, so a
// value not copied now is replaced rather than recovered.
export const ApiTokenMintedSchema = ApiTokenSchema.extend({ token: z.string() });
export type ApiTokenMinted = z.infer<typeof ApiTokenMintedSchema>;
