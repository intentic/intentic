import { HOSTED_TIER_IDS, PROFILE_IDS, SANDBOX_MODES, SANDBOX_NAME_MAX } from "@intentic/constants";
import { GrantedTierSchema } from "@intentic/sandbox-contract/schemas/shared";
import { ManageRightSchema } from "@intentic/sandbox-contract/schemas/members";
import { isProjectDirName } from "@intentic/sandbox-contract/ids/project-dir";
import { SANDBOX_ID } from "@intentic/sandbox-contract/ids/sandbox-id";
import { SandboxIdentityV2Schema } from "@intentic/sandbox-contract/schemas/s2s-identity";
import { S2sListingStatementSchema } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { oc } from "@orpc/contract";
import { z } from "zod";
import { orgContract } from "./organisations.js";
import { googleConnectContract } from "./google-connect.js";
import { AccountPreferencesPatchSchema, AccountPreferencesSchema } from "./account-preferences.js";
import { MessageReportSchema } from "./message-report.js";
import { sandboxDomainContract } from "./sandbox-domain.js";
import {
    AddressOfferSchema,
    AdoptionTicketSchema,
    MintedIdentityAssertionSchema,
    MintedOwnerTicketSchema,
    ApiTokenMintedSchema,
    ApiTokenSchema,
    ApiTokenScopeSchema,
    CfTokenSchema,
    CfZonesSchema,
    DaemonUrlSchema,
    FixCodeSchema,
    HostedBuildStateSchema,
    HostedBuildStatusSchema,
    HOSTED_PLAN_MAX_SLOTS,
    HostedOfferSchema,
    HostedMigrationSchema,
    HostedPlanStateSchema,
    HostedRebuildInputSchema,
    HostedStatusSchema,
    HexColorSchema,
    ImageDataUrlSchema,
    InviteListSchema,
    InvitePreviewSchema,
    InviteSentSchema,
    PushDeviceGrantSchema,
    PushDeviceInputSchema,
    PushSendSchema,
    PushSentSchema,
    SandboxLookupSchema,
    SandboxSummarySchema,
    SilenceNoticeSchema,
    TrashedSandboxSchema,
    SetupCodeSchema,
    SignInOptionsSchema,
    UserSchema,
    WalletApprovalSchema,
    WalletApproveSchema,
    WalletApproverSchema,
    WalletFundSchema,
    WalletOwnerStatusSchema,
    WalletPinApproverSchema,
    WalletPolicySchema,
    WalletPolicyStoredSchema,
    WalletWithdrawSchema,
} from "./schemas.js";
import { WalletPaymentRowSchema, WalletPaymentsSchema } from "./ingress/wallet-schemas.js";
import { WalletCardIdBodySchema, WalletCardRowSchema } from "./ingress/wallet-card-schemas.js";
import { WalletCardholderInputSchema, WalletCardholderSchema, WalletCardsOwnerSchema, WalletLinkStateSchema } from "./wallet-cards.js";
import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    AdminActionResultSchema,
    AdminAttentionSchema,
    AdminCostsSchema,
    AdminDirectoryListSchema,
    AdminFunnelSchema,
    AdminOverviewSchema,
    AdminReportedSharesSchema,
    AdminTrendsSchema,
    AdminUserDetailSchema,
    AdminUserListSchema,
    AdminVersionsSchema,
} from "./admin.js";

export * from "./schemas.js";
export * from "./sandbox-domain.js";
export * from "./wallet-cards.js";
export * from "./account-preferences.js";
export * from "./admin.js";
export * from "./organisations.js";
export * from "./device-accounts.js";
export * from "./google-connect.js";
export * from "./message-report.js";

// Current authenticated user, or null with no session. `export` is the caller's GDPR data export as JSON; credentials
// (session/OAuth/connect tokens, setup payloads) are excluded.
export const meContract = {
    get: oc.route({ method: "GET", path: "/me" }).output(UserSchema.nullable()),
    export: oc.route({ method: "GET", path: "/me/export" }).output(z.record(z.string(), z.unknown())),
    // Which ways in this platform offers; sessionless, read by the login page.
    signInOptions: oc.route({ method: "GET", path: "/me/sign-in-options" }).output(SignInOptionsSchema),
    // The person's own look and reading preferences, kept with the account so every browser, device and sandbox they open
    // shows them the same (the editor's accountPreferences.ts). Only the editor's own strings, never interpreted here.
    preferences: oc.route({ method: "GET", path: "/me/preferences" }).output(AccountPreferencesSchema),
    // A patch: each named preference set, or removed with null; every other one stands. Answers the whole set after it.
    setPreferences: oc.route({ method: "POST", path: "/me/preferences" }).input(AccountPreferencesPatchSchema).output(AccountPreferencesSchema),
    // A message, an agent's or a person's, reported to the platform's operators by mail and kept nowhere; a few an hour per account.
    reportMessage: oc
        .route({ method: "POST", path: "/me/message-report" })
        .input(MessageReportSchema)
        .output(z.object({ ok: z.boolean() })),
};

// Owner and shared sandboxes; every route takes `sandboxId`, owner-only ones reject non-owners. `attach` records an
// address the owner already runs; the platform never calls into it.
const sandboxIdInput = z.object({ sandboxId: z.string() });

// How the new sandbox runs, on the two calls that compose a new machine's environment: its maker's answer to "Who
// handles the code here?" (@intentic/constants sandbox-mode.ts), seeded into the machine's settings at its first boot.
// `profile` is the older spelling of the same answer (desk meant hands-off), still sent by desktop apps from before the
// question, which re-mint a setup code with whatever the setup link carried. Both optional: a caller that names neither
// gets a hands-on sandbox with nothing applied to it.
const profileInput = z.object({ profile: z.enum(PROFILE_IDS).optional(), mode: z.enum(SANDBOX_MODES).optional() });
// The folder a project sandbox is made for, as `/work/<project>` names it, held to the rule `ic` and the desktop app
// hold it to (sandbox-contract's `isProjectDirName`). Optional: any other sandbox names none, and a platform from before
// hosted projects drops it unread, which is why the editor sends it only where `hostedOffer` answers `projects`.
const projectInput = z.object({ project: z.string().refine(isProjectDirName, `not a project folder name`).optional() });
const hostedTierInput = z.object({ tier: z.enum(HOSTED_TIER_IDS).optional() });
export const sandboxRegistryContract = {
    list: oc.route({ method: "GET", path: "/sandbox/list" }).output(z.object({ sandboxes: z.array(SandboxSummarySchema) })),
    create: oc
        .route({ method: "POST", path: "/sandbox/create" })
        .input(z.object({ name: z.string().min(1).max(SANDBOX_NAME_MAX), requestId: z.uuid().optional() }))
        .output(SandboxSummarySchema),
    update: oc
        .route({ method: "POST", path: "/sandbox/update" })
        // `image: null` clears the logo and `color: null` the colour; absent leaves either alone, so each field must be both
        // nullable and optional.
        .input(
            z.object({
                sandboxId: z.string(),
                name: z.string().min(1).max(SANDBOX_NAME_MAX).optional(),
                image: ImageDataUrlSchema.nullable().optional(),
                color: HexColorSchema.nullable().optional(),
            }),
        )
        .output(SandboxSummarySchema),
    delete: oc
        .route({ method: "POST", path: "/sandbox/delete" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean() })),
    // What a delete can still be taken back from, newest first; owner's own rows only.
    trash: oc.route({ method: "GET", path: "/sandbox/trash" }).output(z.object({ sandboxes: z.array(TrashedSandboxSchema) })),
    // Takes one delete back. The sandbox comes back on its old disk under a NEW identity, so every setup link and
    // bookmark from before the delete is dead — which is why the summary is returned rather than an ok.
    restore: oc
        .route({ method: "POST", path: "/sandbox/restore" })
        .input(z.object({ trashId: z.string() }))
        .output(SandboxSummarySchema),
    // Zones a pasted Cloudflare token can see, for the in-app capability; the token is used once and discarded.
    zones: oc.route({ method: "POST", path: "/sandbox/zones" }).input(CfTokenSchema).output(CfZonesSchema),
    // Provision requests are bound to the identity that release revokes.
    hostedOffer: oc.route({ method: "GET", path: "/sandbox/hosted-offer" }).input(hostedTierInput.optional()).output(HostedOfferSchema),
    hostedProvision: oc
        .route({ method: "POST", path: "/sandbox/hosted-provision" })
        .input(
            z
                .object({ sandboxId: z.string(), token: z.string().min(1) })
                .extend(profileInput.shape)
                .extend(projectInput.shape)
                .extend(hostedTierInput.shape),
        )
        .output(SandboxSummarySchema),
    hostedRelease: oc.route({ method: "POST", path: "/sandbox/hosted-release" }).input(sandboxIdInput).output(SandboxSummarySchema),
    // What the machine is doing, asked of the provider; polled only during a hosted wait, never from `list`.
    hostedStatus: oc.route({ method: "POST", path: "/sandbox/hosted-status" }).input(sandboxIdInput).output(HostedStatusSchema),
    // Reboots a hosted machine to recover a daemon or tunnel that never came up, without destroying anything.
    hostedRestart: oc
        .route({ method: "POST", path: "/sandbox/hosted-restart" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean() })),
    // Back onto the image the machine ran before its last image change, through the same state gate as any other
    // change; CONFLICT when the platform kept none. Served by the platform, so it works while the daemon is down.
    hostedRollback: oc
        .route({ method: "POST", path: "/sandbox/hosted-rollback" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean() })),
    // Builds the approved overlay into the image and reboots; re-hashed against what the owner approved.
    hostedRebuild: oc.route({ method: "POST", path: "/sandbox/hosted-rebuild" }).input(HostedRebuildInputSchema).output(HostedBuildStateSchema),
    hostedBuildStatus: oc.route({ method: "POST", path: "/sandbox/hosted-build-status" }).input(sandboxIdInput).output(HostedBuildStatusSchema),
    // `asleep` is whether it slept (or was still on its way up) as this ask arrived. A page asks whenever its stream breaks,
    // and one whose daemon is only busy never slept, so without this word every stall read as a wake (2026-12-27). Absent
    // from an older platform, and where a hosted machine's provider could not be asked.
    wake: oc
        .route({ method: "POST", path: "/sandbox/wake" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean(), asleep: z.boolean().optional() })),
    // (2026-12-31) The owner's press for the computer named second to take a sandbox over that cannot be reached, which that
    // computer hears within half a minute; CONFLICT, saying why, while the sandbox answers, none is named, it was not heard
    // lately or it has no backup it can restore. And their "no longer" to that computer. An older platform knows neither.
    takeOver: oc.route({ method: "POST", path: "/sandbox/take-over" }).input(sandboxIdInput).output(z.object({ ok: z.literal(true) })),
    dropSecond: oc.route({ method: "POST", path: "/sandbox/drop-second" }).input(sandboxIdInput).output(z.object({ ok: z.literal(true) })),
    // (2026-12-31) The words of a push about a silent sandbox, by its tag: its own daemon cannot be asked for them.
    silenceNotice: oc.route({ method: "GET", path: "/sandbox/silence-notice" }).input(z.object({ tag: z.string().min(1).max(200) })).output(SilenceNoticeSchema),
    // Whether this platform hands out addresses at all, read beside `hostedOffer` before lanes are drawn.
    addressOffer: oc.route({ method: "GET", path: "/sandbox/address-offer" }).output(AddressOfferSchema),
    // Signed way into a hosted sandbox for its owner; owner-only, hosted-only, 404 elsewhere.
    ownerTicket: oc.route({ method: "POST", path: "/sandbox/owner-ticket" }).input(sandboxIdInput).output(MintedOwnerTicketSchema),
    // The platform's word that the caller controls their address, for a sandbox they own or were invited to; FORBIDDEN for
    // an address no code or Google confirmed, NOT_FOUND on a platform with no identity key or no email sign-in.
    identityAssertion: oc.route({ method: "POST", path: "/sandbox/identity-assertion" }).input(sandboxIdInput).output(MintedIdentityAssertionSchema),
    // What the registry holds of sandboxes the editor remembers but the list lacks, by their 12-hex ids.
    lookup: oc
        .route({ method: "POST", path: "/sandbox/lookup" })
        .input(z.object({ sandboxIds: z.array(z.string()).max(50) }))
        .output(SandboxLookupSchema),
    // A ticket for adopting one sandbox the registry has no record of; CONFLICT when it holds one (anyone's), NOT_FOUND
    // when it was deleted, PRECONDITION_FAILED on a platform that hands out no addresses and so cannot vouch.
    adoptionTicket: oc
        .route({ method: "POST", path: "/sandbox/adoption-ticket" })
        .input(z.object({ sandboxId: z.string().regex(SANDBOX_ID) }))
        .output(AdoptionTicketSchema),
    setupCode: oc.route({ method: "POST", path: "/sandbox/setup-code" }).input(sandboxIdInput.extend(profileInput.shape)).output(SetupCodeSchema),
    // A code for the recovery command (`FixCodeSchema`); minting one replaces the last. NOT_FOUND for a hosted sandbox.
    fixCode: oc.route({ method: "POST", path: "/sandbox/fix-code" }).input(sandboxIdInput).output(FixCodeSchema),
    emailSetupLink: oc
        .route({ method: "POST", path: "/sandbox/email-setup-link" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean() })),
    attach: oc
        .route({ method: "POST", path: "/sandbox/attach" })
        .input(z.object({ sandboxId: z.string(), daemonUrl: DaemonUrlSchema }))
        .output(SandboxSummarySchema),
    // (2026-12-14) Pins the owner's row to the s2s identity of a sandbox whose home is another platform, on that sandbox's
    // signed consent for this platform and this account (sandbox-contract schemas/s2s-listing.ts), so its directory card
    // is taken here with no connect token (ingress listedAnnounce). BAD_REQUEST for a consent or document that does not
    // check out or a document whose host is not the row's address, CONFLICT when this platform is the sandbox's home.
    pinIdentity: oc
        .route({ method: "POST", path: "/sandbox/pin-identity" })
        .input(z.object({ sandboxId: z.string(), identity: SandboxIdentityV2Schema, consent: S2sListingStatementSchema }))
        .output(SandboxSummarySchema),
    leave: oc
        .route({ method: "POST", path: "/sandbox/leave" })
        .input(sandboxIdInput)
        .output(z.object({ ok: z.boolean() })),
};

// Sharing a sandbox by email: roster routes are for the owner, Full access, and People & access (bounded by
// sandbox-contract `peopleChangeRefusal`); invitee routes are token-facing.
// Delivery is separate from the grant, already in place; the daemon's list is pushed by the manager's own browser.
// `manages` on a grant replaces the row's rights; absent keeps what it has (none for a new invite).
const sandboxEmailInput = z.object({ sandboxId: z.string(), email: z.email() });
const grantFields = {
    sandboxId: z.string(),
    email: z.email(),
    manages: z.array(ManageRightSchema).max(10).optional(),
};
// The tier a grant makes. An editor from before 2026-11-18 sends it as `role` (its name until "role" came to mean a
// role card), which reads as `tier` for one release.
const sandboxGrantInput = z.union([
    z.object({ ...grantFields, tier: GrantedTierSchema }),
    z.object({ ...grantFields, role: GrantedTierSchema }).transform(({ role, ...rest }) => ({ ...rest, tier: role })),
]);
const tokenInput = z.object({ token: z.string() });
export const inviteContract = {
    list: oc.route({ method: "POST", path: "/invite/list" }).input(sandboxIdInput).output(InviteListSchema),
    create: oc.route({ method: "POST", path: "/invite/create" }).input(sandboxGrantInput).output(InviteSentSchema),
    resend: oc.route({ method: "POST", path: "/invite/resend" }).input(sandboxEmailInput).output(InviteSentSchema),
    setTier: oc.route({ method: "POST", path: "/invite/tier" }).input(sandboxGrantInput).output(InviteListSchema),
    // The same as setTier under its name before 2026-11-18, kept for one release for an editor from before.
    setRole: oc.route({ method: "POST", path: "/invite/role" }).input(sandboxGrantInput).output(InviteListSchema),
    revoke: oc.route({ method: "POST", path: "/invite/revoke" }).input(sandboxEmailInput).output(InviteListSchema),
    preview: oc.route({ method: "POST", path: "/invite/preview" }).input(tokenInput).output(InvitePreviewSchema),
    accept: oc
        .route({ method: "POST", path: "/invite/accept" })
        .input(tokenInput)
        .output(z.object({ sandboxId: z.string() })),
};

// Carries one sign-in from the real browser into the desktop webview, since Google refuses OAuth (and FedCM) there.
// `redeem` is sessionless by design; the row is deleted on first redeem, so a replayed link finds nothing. `idToken` is
// the Google proof the webview spends on daemons, absent for an account that signs in by email: that webview asks the
// platform for identity assertions with the session the one-time token gives it.
export const desktopContract = {
    handoff: oc
        .route({ method: "POST", path: "/desktop/handoff" })
        .input(z.object({ idToken: z.string().min(1).optional(), challenge: z.string().min(43).max(64) }))
        .output(z.object({ handoff: z.string() })),
    redeem: oc
        .route({ method: "POST", path: "/desktop/redeem" })
        .input(z.object({ handoff: z.string().min(1), verifier: z.string().min(43).max(128) }))
        .output(z.object({ ott: z.string(), idToken: z.string().optional() })),
    // The app's own road to a sign-in its `intentic://auth` link never brought (a browser that refused to launch the
    // app without a fresh click, a link that reached a process not waiting): it asks, by the verifier only it holds,
    // whether the browser parked a hand-off for its attempt. Sessionless, and it spends nothing: `redeem` still does.
    pending: oc
        .route({ method: "POST", path: "/desktop/pending" })
        .input(z.object({ verifier: z.string().min(43).max(128) }))
        .output(z.object({ handoff: z.string().optional() })),

    // The Google ID token this platform already holds, so the desktop hand-off need not ask Google again.
    googleIdToken: oc.route({ method: "POST", path: "/desktop/google-id-token" }).output(z.object({ idToken: z.string().optional() })),
};

// Billing state and actions. EVERY CLOUD SANDBOX HAS A PLAN (2026-11-26): `changePlan` is the one way a sandbox moves
// between Free, Standard and Max, paying and resizing as one act; upgrades start at once and are prorated, downgrades
// wait for the renewal date. One Stripe subscription per account carries them all, a quantity per paid tier.
// `setSlots`/`changeTier` are the earlier two-step form (buy a slot, then move onto it), kept for editors that still
// send them. `checkout`/`portal` return Stripe-hosted URLs; all of them 404 on a platform with no plan configured.
export const hostedPlanContract = {
    state: oc.route({ method: "GET", path: "/hosted-plan" }).output(HostedPlanStateSchema),
    checkout: oc
        .route({ method: "POST", path: "/hosted-plan/checkout" })
        // Which tier the first plan is bought at; omitted — as a field or as the whole body — buys the cheapest on sale.
        // `sandboxId` names the sandbox it is for, upgraded as soon as the payment lands; without one it is for a new
        // sandbox, made on return (`returnTo`).
        .input(z.object({ tier: z.string().optional(), returnTo: z.literal(`/start/hosted`).optional(), sandboxId: z.string().optional() }).optional())
        .output(z.object({ url: z.url() })),
    portal: oc.route({ method: "POST", path: "/hosted-plan/portal" }).output(z.object({ url: z.url() })),
    // Puts one sandbox on a plan, for a subscriber (a first purchase is `checkout`). Up: paid for the rest of the month
    // now, and the machine restarts on the bigger size in the background (watch the machine's `change`/`migration`).
    // Down: from the renewal date, kept until then. Its own current tier withdraws a change still waiting.
    changePlan: oc
        .route({ method: "POST", path: "/hosted-plan/plan" })
        .input(z.object({ sandboxId: z.string(), tier: z.string() }))
        .output(HostedPlanStateSchema),
    // A plan for a sandbox about to be made at `tier`, for a subscriber: reuses an open one there, else adds one, paid
    // for the rest of the month. Provisioning at that tier then lands on it.
    reserve: oc.route({ method: "POST", path: "/hosted-plan/reserve" }).input(z.object({ tier: z.string() })).output(HostedPlanStateSchema),
    // Ends one open plan at `tier` (one no sandbox is on) at the renewal date.
    release: oc.route({ method: "POST", path: "/hosted-plan/release" }).input(z.object({ tier: z.string() })).output(HostedPlanStateSchema),
    setSlots: oc
        .route({ method: "POST", path: "/hosted-plan/slots" })
        // 0 gives the rung's last slot back; refused while a machine still stands on one.
        .input(z.object({ tier: z.string(), quantity: z.number().int().min(0).max(HOSTED_PLAN_MAX_SLOTS) }))
        .output(HostedPlanStateSchema),
    // Moves one sandbox's machine onto a slot at another rung. Answers the migration, which the page then watches.
    changeTier: oc
        .route({ method: "POST", path: "/hosted-plan/tier" })
        .input(z.object({ sandboxId: z.string(), tier: z.string() }))
        .output(HostedMigrationSchema),
};

/* THE WALLET'S OWNER-SIDE HALF: the spending caps the signer enforces (schemas.ts WalletPolicySchema). */
export const walletContract = {
    setPolicy: oc.route({ method: "POST", path: "/wallet/policy" }).input(WalletPolicySchema).output(WalletPolicyStoredSchema),
    // (2026-12-21) The owner's side of the signer: the wallet as it stands, its payments, its approvers, a yes on one
    // payment or withdrawal, the withdrawal itself, and where to add money.
    status: oc.route({ method: "POST", path: "/wallet/status" }).input(z.object({ network: WalletNetworkSchema })).output(WalletOwnerStatusSchema),
    history: oc
        .route({ method: "POST", path: "/wallet/history" })
        .input(z.object({ network: WalletNetworkSchema, limit: z.number().int().min(1).max(500).optional() }))
        .output(WalletPaymentsSchema),
    pinApprover: oc.route({ method: "POST", path: "/wallet/approvers/pin" }).input(WalletPinApproverSchema).output(WalletApproverSchema),
    unpinApprover: oc
        .route({ method: "POST", path: "/wallet/approvers/unpin" })
        .input(z.object({ credentialId: z.string().min(1).max(512) }))
        .output(z.object({ ok: z.literal(true) })),
    approve: oc.route({ method: "POST", path: "/wallet/approve" }).input(WalletApproveSchema).output(WalletApprovalSchema),
    withdraw: oc.route({ method: "POST", path: "/wallet/withdraw" }).input(WalletWithdrawSchema).output(WalletPaymentRowSchema),
    fund: oc.route({ method: "POST", path: "/wallet/fund" }).input(z.object({ network: WalletNetworkSchema })).output(WalletFundSchema),
    // (2026-12-21) Cards for one purchase each (wallet-cards.ts): the rails and the cards made, the Issuing cardholder, the
    // Link wallet's device sign-in (start, poll, disconnect), and a live card cancelled by hand.
    cards: oc
        .route({ method: "POST", path: "/wallet/cards" })
        .input(z.object({ limit: z.number().int().min(1).max(200).optional() }))
        .output(WalletCardsOwnerSchema),
    setCardholder: oc.route({ method: "POST", path: "/wallet/cards/cardholder" }).input(WalletCardholderInputSchema).output(WalletCardholderSchema),
    linkConnect: oc.route({ method: "POST", path: "/wallet/cards/link/connect" }).input(z.object({})).output(WalletLinkStateSchema),
    linkPoll: oc.route({ method: "POST", path: "/wallet/cards/link/poll" }).input(z.object({})).output(WalletLinkStateSchema),
    linkDisconnect: oc.route({ method: "POST", path: "/wallet/cards/link/disconnect" }).input(z.object({})).output(WalletLinkStateSchema),
    cancelCard: oc.route({ method: "POST", path: "/wallet/cards/cancel" }).input(WalletCardIdBodySchema).output(WalletCardRowSchema),
};

/* PROJECT CLAIMS: which of the owner's sandboxes answers for a project, the directory behind account-level report
 * routing (ingress `projectResolve`). Written only by the signed-in owner: a daemon may propose a claim (the `claim`
 * need's card, whose press sends `claim` from the owner's browser), never make one. */
export const ProjectClaimSchema = z.object({
    project: z.string(),
    sandboxId: z.string(),
    sandboxName: z.string(),
    createdAt: z.string(),
});
export type ProjectClaim = z.infer<typeof ProjectClaimSchema>;
export const ProjectClaimListSchema = z.object({ claims: z.array(ProjectClaimSchema) });
export const projectsContract = {
    list: oc.route({ method: "GET", path: "/projects" }).output(ProjectClaimListSchema),
    // Claims a project for one of the owner's sandboxes; a project another of their sandboxes held moves here.
    claim: oc
        .route({ method: "POST", path: "/projects/claim" })
        .input(z.object({ sandboxId: z.string().min(1), project: z.string().min(1).max(200) }))
        .output(ProjectClaimListSchema),
    release: oc
        .route({ method: "POST", path: "/projects/release" })
        .input(z.object({ project: z.string().min(1).max(200) }))
        .output(ProjectClaimListSchema),
};

/* THE PUSH RELAY. */
export const pushRelayContract = {
    register: oc.route({ method: "POST", path: "/push/register" }).input(PushDeviceInputSchema).output(PushDeviceGrantSchema),
    unregister: oc
        .route({ method: "POST", path: "/push/unregister" })
        .input(z.object({ deviceId: z.string().min(1) }))
        .output(z.object({ ok: z.boolean() })),
    send: oc.route({ method: "POST", path: "/push/send" }).input(PushSendSchema).output(PushSentSchema),
};

// Operator's read of the deployment, gated by the ADMIN_EMAILS allowlist (requireAdmin), not a member's tier.
// Read-only until the admin extension is a pinned install; a mutation added later stays behind the same guard.
export const adminContract = {
    overview: oc.route({ method: "GET", path: "/admin/overview" }).output(AdminOverviewSchema),
    // The activation funnel and signups; the panel's most important read.
    funnel: oc.route({ method: "GET", path: "/admin/funnel" }).output(AdminFunnelSchema),
    // Every row that is a person's setup, plan, or machine waiting on a human, as one ordered list of sentences.
    attention: oc.route({ method: "GET", path: "/admin/attention" }).output(AdminAttentionSchema),
    // The bills before the invoice: hosted machines and their warm pool.
    costs: oc.route({ method: "GET", path: "/admin/costs" }).output(AdminCostsSchema),
    users: oc
        .route({ method: "GET", path: "/admin/users" })
        .input(
            z.object({
                // Substring match on email or name, case-insensitive. Absent lists everyone.
                query: z.string().max(200).optional(),
                // The previous page's `nextCursor` (a user id). Absent starts from the newest account.
                cursor: z.string().optional(),
                limit: z.coerce.number().int().min(1).max(100).default(50),
            }),
        )
        .output(AdminUserListSchema),
    // One account, everything operational, found by id or email (case-insensitive); 404 if neither matches.
    user: oc
        .route({ method: "GET", path: "/admin/user" })
        .input(z.object({ idOrEmail: z.string().min(1).max(200) }))
        .output(AdminUserDetailSchema),
    // The trend lines: the daily rollup rows, oldest first, up to 90 days.
    trends: oc.route({ method: "GET", path: "/admin/trends" }).output(AdminTrendsSchema),
    // Which releases active sandboxes run, and who a candidate floor would strand (`floor`, else the planned one).
    versions: oc
        .route({ method: "GET", path: "/admin/versions" })
        .input(z.object({ floor: z.string().regex(/^\d+\.\d+\.\d+$/u).optional() }))
        .output(AdminVersionsSchema),

    // The only admin writes: triple-gated by requireAdmin, ADMIN_MUTATIONS, and a `confirm` naming the target exactly.
    // Every mutation audit-logs its target.
    // Stop a hosted machine (abuse/cost brake). The owner can wake it again; nothing is destroyed.
    machineStop: oc
        .route({ method: "POST", path: "/admin/machine/stop" })
        .input(z.object({ sandboxId: z.string().min(1), confirm: z.string() }))
        .output(AdminActionResultSchema),
    // GDPR erasure by email; confirm is the retyped email, then each sandbox is torn down like an owner delete.
    userDelete: oc
        .route({ method: "POST", path: "/admin/user/delete" })
        .input(z.object({ userId: z.string().min(1), confirmEmail: z.string().min(3) }))
        .output(AdminActionResultSchema),
    // Switch the hosted lane off for an account (its machines stop now) or back on; confirm is the retyped email.
    // The reason is read back to the owner in every refusal, so it is written for them.
    userSuspend: oc
        .route({ method: "POST", path: "/admin/user/suspend" })
        .input(z.object({ userId: z.string().min(1), reason: z.string().trim().min(3).max(200), confirmEmail: z.string().min(3) }))
        .output(AdminActionResultSchema),
    userUnsuspend: oc
        .route({ method: "POST", path: "/admin/user/unsuspend" })
        .input(z.object({ userId: z.string().min(1), confirmEmail: z.string().min(3) }))
        .output(AdminActionResultSchema),

    // (2026-12-01) The directory's cards, for moderation: substring match on the card's name, address or the owner's
    // email, case-insensitive; `state` narrows to shown, hidden or lapsed cards.
    directory: oc
        .route({ method: "GET", path: "/admin/directory" })
        .input(
            z.object({
                query: z.string().max(200).optional(),
                state: z.enum(["all", "listed", "hidden", "lapsed"]).default("all"),
                limit: z.coerce.number().int().min(1).max(200).default(100),
            }),
        )
        .output(AdminDirectoryListSchema),
    // Hide a card from every search, or show it again; the card stays the sandbox's and is never edited. `confirm` is
    // the sandbox id, and the reason is kept on the listing.
    directoryHide: oc
        .route({ method: "POST", path: "/admin/directory/hide" })
        .input(z.object({ sandboxId: z.string().min(1), reason: z.string().trim().min(3).max(200), confirm: z.string() }))
        .output(AdminActionResultSchema),
    directoryUnhide: oc
        .route({ method: "POST", path: "/admin/directory/unhide" })
        .input(z.object({ sandboxId: z.string().min(1), confirm: z.string() }))
        .output(AdminActionResultSchema),
    // (2026-12-14) Reported shared links, and holding one while it is looked at (AdminReportedShareSchema).
    shares: oc
        .route({ method: "GET", path: "/admin/shares" })
        .input(
            z.object({
                state: z.enum(["all", "held", "open"]).default("all"),
                limit: z.coerce.number().int().min(1).max(200).default(100),
            }),
        )
        .output(AdminReportedSharesSchema),
    shareHold: oc
        .route({ method: "POST", path: "/admin/share/hold" })
        .input(z.object({ shareId: z.string().min(1), reason: z.string().trim().min(3).max(200), confirm: z.string() }))
        .output(AdminActionResultSchema),
    shareRelease: oc
        .route({ method: "POST", path: "/admin/share/release" })
        .input(z.object({ shareId: z.string().min(1), confirm: z.string() }))
        .output(AdminActionResultSchema),
};

// Account-level API tokens: the only credential here that acts for a person rather than for one sandbox or one
// sign-in, so minting and revoking are deliberately session-only — a token can never mint its successor. The one
// exception is a token giving itself up (the ingress `fleetRelease`, 2026-11-11), which can only ever end its own use.
export const tokenContract = {
    list: oc.route({ method: "GET", path: "/tokens" }).output(z.object({ tokens: z.array(ApiTokenSchema) })),
    create: oc
        .route({ method: "POST", path: "/tokens/create" })
        .input(z.object({ label: z.string().min(1).max(80), scope: ApiTokenScopeSchema }))
        .output(ApiTokenMintedSchema),
    revoke: oc
        .route({ method: "POST", path: "/tokens/revoke" })
        .input(z.object({ tokenId: z.string().min(1) }))
        .output(z.object({ tokens: z.array(ApiTokenSchema) })),
};

// Aggregated contract consumed by the oRPC client and implemented per-domain on the server.
export const apiContract = {
    me: meContract,
    token: tokenContract,
    sandbox: sandboxRegistryContract,
    sandboxDomain: sandboxDomainContract,
    invite: inviteContract,
    desktop: desktopContract,
    hostedPlan: hostedPlanContract,
    push: pushRelayContract,
    wallet: walletContract,
    projects: projectsContract,
    admin: adminContract,
    org: orgContract,
    googleConnect: googleConnectContract,
};
