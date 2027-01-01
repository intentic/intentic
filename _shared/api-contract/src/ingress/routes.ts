import type { z } from "zod";
import { BrowsingCatalogSchema } from "../model-catalog.js";
import {
    AdoptedSchema,
    AdoptionBodySchema,
    AnnounceAcceptedSchema,
    AnnounceBodySchema,
    BootReportBodySchema,
    EdgeCertificateSchema,
    EdgeDomainsSchema,
    FarewellBodySchema,
    FleetProvisionBodySchema,
    FleetProvisionedSchema,
    FleetRemoveBodySchema,
    FleetReleasedSchema,
    FleetRemovedSchema,
    FleetSandboxesSchema,
    FleetWhoSchema,
    GoogleAccessTokenBodySchema,
    GoogleAccessTokenSchema,
    HostReportClaimedSchema,
    HostReportClaimSchema,
    HostReportPostSchema,
    HostWakesAnswerSchema,
    HostWakesAskSchema,
    IngressOkSchema,
    OrgComputerBodySchema,
    OrgComputerSchema,
    ProjectClaimsSchema,
    ProjectResolveBodySchema,
    ProjectResolvedSchema,
    RouteResolveBodySchema,
    RouteResolvedSchema,
    LocalDnsAnswerSchema,
    LocalDnsBodySchema,
    LocalDnsConfirmBodySchema,
    LocalDnsConfirmedSchema,
    OrgAskBodySchema,
    OrgPolicyAnswerSchema,
    OrgPolicyFetchBodySchema,
    PlatformIdentitySchema,
    PresentationSchema,
    ReachabilitySchema,
    SetupClaimFormSchema,
    SetupReportBodySchema,
} from "./ingress-schemas.js";
import {
    WalletAddressSchema,
    WalletEnsureBodySchema,
    WalletSignatureSchema,
    WalletSignBodySchema,
    WalletSignSvmBodySchema,
    WalletSvmSignatureSchema,
    WalletSettleBodySchema,
    WalletPaymentRowSchema,
    WalletPaymentsBodySchema,
    WalletPaymentsSchema,
    WalletStatusBodySchema,
    WalletSignerStatusSchema,
} from "./wallet-schemas.js";
import { EdgeTunnelsBodySchema, HostGoingBodySchema, PushLoansBodySchema, SandboxGoingBodySchema } from "./silence-schemas.js";
import { HostSecondAnswerSchema, HostSecondAskSchema } from "./second-schemas.js";
import { CallRelayBodySchema, CallRelaySchema } from "./call-relay-schemas.js";
import {
    WalletCardIdBodySchema,
    WalletCardIssueBodySchema,
    WalletCardIssuedSchema,
    WalletCardRowSchema,
    WalletCardsBodySchema,
    WalletCardsSchema,
} from "./wallet-card-schemas.js";
import {
    HostedSleepAnswerSchema,
    HostedSleepBodySchema,
    RequestWakeAnswerSchema,
    RequestWakeBodySchema,
    WakeAlarmAnswerSchema,
    WakeAlarmBodySchema,
} from "./wake-schemas.js";
import { SleepHeardBodySchema, SleepHeardSchema, SleepWatchAnswerSchema, SleepWatchBodySchema } from "./sleep-watch-schemas.js";
import {
    DirectoryAnnounceBodySchema,
    DirectoryAnnouncedSchema,
    DirectorySearchAnswerSchema,
    DirectorySearchBodySchema,
    DirectoryWithdrawBodySchema,
    ListedWithdrawBodySchema,
} from "./directory-schemas.js";
import { PoolSignalBodySchema, PoolSignalKeySchema, PoolSignalsBodySchema, PoolSignalsSchema } from "./pool-signal-schemas.js";
import { PcReportSchema, PcSummarySchema } from "./pc-compat.js";
import { CompatReportBodySchema, CompatSummarySchema } from "./compat-schemas.js";
import { OperatorProblemsSchema } from "./operator-schemas.js";
import { SandboxUsageSchema } from "./usage-schemas.js";
import { SandboxTroublesSchema } from "./trouble-schemas.js";
import { SandboxConfigurationSchema } from "./configuration-schemas.js";
import { HostedBuildStatusSchema, HostedSelfChangeBodySchema, HostedSelfChangedSchema } from "./hosted-self-schemas.js";
import {
    ShareCommitBodySchema,
    ShareCreateBodySchema,
    ShareCreatedSchema,
    ShareListAnswerSchema,
    ShareListBodySchema,
    ShareSettingsBodySchema,
    ShareStatusSchema,
} from "./share-schemas.js";

/* Shared root-level machine routes, registered by ingress.ts and called through platform-client.ts; preserve legacy paths and error/status formats.
 * A table supports header auth, forms, plain text and byte passthrough without changing older callers to oRPC's /rpc or error envelope.
 * ingressPath fills {param} segments; auth names the proof, body the request encoding, and answer the success encoding.
 * Connect, provisioning, report-key, platform-token, operator-key and build-secret proofs stay distinct; refusals use IngressErrorSchema. */

export type IngressAuth = "connect" | "provisioning" | "install-key" | "report-key" | "platform-token" | "operator-key" | "build-secret" | "code" | "none";

export interface IngressRouteSpec {
    readonly method: "GET" | "POST";
    readonly path: `/${string}`;
    readonly auth: IngressAuth;
    readonly body: "json" | "form" | "raw" | "none";
    readonly answer: "json" | "text" | "empty";
    readonly input?: z.ZodType;
    readonly output?: z.ZodType;
}

export const PLATFORM_INGRESS = {
    /* Setting a sandbox up, from the owner's machine (`ic`, the connect script's curl). */
    // The setup code redeemed for the container's env file; 404 for unknown and expired alike, 409 once another machine
    // claimed it.
    setupClaim: { method: "POST", path: "/setup/claim", auth: "code", body: "form", answer: "text", input: SetupClaimFormSchema },
    // Each stage of the setup run, for the wizard; answered `ok`.
    setupReport: { method: "POST", path: "/setup/report", auth: "code", body: "json", answer: "text", input: SetupReportBodySchema },
    // A fix code the recovery panel handed out, redeemed for the sandbox's tunnel id and report key (`ic sandbox fix`).
    hostReportClaim: {
        method: "POST",
        path: "/host-report/claim",
        auth: "code",
        body: "json",
        answer: "json",
        input: HostReportClaimSchema,
        output: HostReportClaimedSchema,
    },
    // What `ic sandbox fix` found on the machine; 204 whether stored or throttled, so `ic` never retries.
    hostReport: { method: "POST", path: "/host-report", auth: "report-key", body: "json", answer: "empty", input: HostReportPostSchema },
    // Which of the machine's sleeping sandboxes somebody wants back (`ic sandbox wakes`); each ask carries its own report
    // key in the body, so the route itself takes no credential. An ask naming `waitMs` may be held open until somebody
    // asks for one of them (2026-10-19), so a caller's timeout must outlast it.
    hostWakes: {
        method: "POST",
        path: "/host-report/wakes",
        auth: "none",
        body: "json",
        answer: "json",
        input: HostWakesAskSchema,
        output: HostWakesAnswerSchema,
    },
    // (2026-12-31) The computer is about to sleep or be switched off, so its sandboxes going silent is no news
    // (silence-schemas.ts). Keys in the body like a wakes ask's; 204 whatever matched, and 404 from a platform from before.
    hostGoing: { method: "POST", path: "/host-report/going", auth: "none", body: "json", answer: "empty", input: HostGoingBodySchema },
    // (2026-12-31) The computer named to take a sandbox over says it is there, and hears whether its owner pressed for it
    // (second-schemas.ts). 404 from a platform from before, which it asks again rarely.
    hostSecond: {
        method: "POST",
        path: "/host-report/second",
        auth: "none",
        body: "json",
        answer: "json",
        input: HostSecondAskSchema,
        output: HostSecondAnswerSchema,
    },
    // The container is gone (`ic`, the site's cleanup script).
    farewell: {
        method: "POST",
        path: "/sandbox/farewell",
        auth: "connect",
        body: "json",
        answer: "json",
        input: FarewellBodySchema,
        output: IngressOkSchema,
    },

    /* The daemon, as itself. */
    // Its address and which copy it is, at boot and hourly after; 404 is a registry that forgot it, 410 a deletion.
    announce: {
        method: "POST",
        path: "/sandbox/announce",
        auth: "connect",
        body: "json",
        answer: "json",
        input: AnnounceBodySchema,
        output: AnnounceAcceptedSchema,
    },
    // The hosted machine's alarm, saved before it sleeps, and (2026-11-27) the wake doors it sleeps with
    // (wake-schemas.ts); retracted, doors cleared, once its boot has taken charge.
    wakeAlarm: {
        method: "POST",
        path: "/sandbox/wake-alarm",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WakeAlarmBodySchema,
        output: WakeAlarmAnswerSchema,
    },
    // (2026-12-24) The hosted machine's last word before it stops, asking to be suspended instead (wake-schemas.ts). A
    // platform from before it answers 404, which the daemon reads as `stop`.
    hostedSleep: {
        method: "POST",
        path: "/sandbox/hosted/sleep",
        auth: "connect",
        body: "json",
        answer: "json",
        input: HostedSleepBodySchema,
        output: HostedSleepAnswerSchema,
    },
    // (2026-11-27) The connections a hosted machine's owner let the platform hold while it sleeps (a Discord bot's token,
    // per connection, on the owner's yes; sleep-watch-schemas.ts), handed over right before it stops; `[]` drops them.
    sleepWatch: {
        method: "POST",
        path: "/sandbox/sleep-watch",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SleepWatchBodySchema,
        output: SleepWatchAnswerSchema,
    },
    // What those connections heard while it slept, handed over once and forgotten; asking ends every hold.
    sleepHeard: {
        method: "POST",
        path: "/sandbox/sleep-watch/heard",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SleepHeardBodySchema,
        output: SleepHeardSchema,
    },
    // (2026-12-19) A hosted sandbox taking an update or its approved environment once it is idle (hosted-self-schemas.ts):
    // the change, and the build it started as it goes. A platform from before these answers 404, and the sandbox waits
    // for its owner's press as it did.
    hostedSelfChange: {
        method: "POST",
        path: "/sandbox/hosted/self-change",
        auth: "connect",
        body: "json",
        answer: "json",
        input: HostedSelfChangeBodySchema,
        output: HostedSelfChangedSchema,
    },
    hostedSelfBuild: { method: "GET", path: "/sandbox/hosted/self-build", auth: "connect", body: "none", answer: "json", output: HostedBuildStatusSchema },
    // A row made again for a sandbox the registry has no record of, on its owner's ticket.
    adopt: { method: "POST", path: "/sandbox/adopt", auth: "connect", body: "json", answer: "json", input: AdoptionBodySchema, output: AdoptedSchema },
    // (2026-12-31) It is about to stop, and why, so its silence is not taken for a failure; and the owner's browsers it lends
    // for the day it cannot reach them itself (silence-schemas.ts). A platform from before either answers 404.
    sandboxGoing: {
        method: "POST",
        path: "/sandbox/going",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SandboxGoingBodySchema,
        output: IngressOkSchema,
    },
    pushLoans: {
        method: "POST",
        path: "/sandbox/push-loans",
        auth: "connect",
        body: "json",
        answer: "json",
        input: PushLoansBodySchema,
        output: IngressOkSchema,
    },
    // Whether its public address answers, its boot progress and its missing environment.
    bootReport: {
        method: "POST",
        path: "/sandbox/boot-report",
        auth: "connect",
        body: "json",
        answer: "json",
        input: BootReportBodySchema,
        output: IngressOkSchema,
    },
    // (2026-12-15) Yesterday's usage in counts keyed by names Intentic defines (usage-schemas.ts), once a day while the
    // owner leaves `productAnalytics` on. The platform forwards it to its product analytics when it has a key for them,
    // and answers ok either way. A platform from before it answers 404, which the daemon takes as nobody listening.
    sandboxUsage: {
        method: "POST",
        path: "/sandbox/usage",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SandboxUsageSchema,
        output: IngressOkSchema,
    },
    // (2026-12-25) How it is set up (configuration-schemas.ts): the machine under it in rounded sizes, its guardrails and
    // its settings, on the same switch as the usage summary and forwarded the same way. Sent at its first registration and
    // when something in it changes; until a platform takes it, asked again at the next check-in.
    sandboxConfiguration: {
        method: "POST",
        path: "/sandbox/configuration",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SandboxConfigurationSchema,
        output: IngressOkSchema,
    },
    // (2027-01-01) What went wrong in it, within a minute of it happening and by code only (trouble-schemas.ts), while the
    // owner leaves `problemReports` on. The platform keeps it with the account and tells the people who run it. Queued on
    // disk until a platform takes it; one from before it answers 404, which drops what was queued.
    sandboxTroubles: {
        method: "POST",
        path: "/sandbox/troubles",
        auth: "connect",
        body: "json",
        answer: "json",
        input: SandboxTroublesSchema,
        output: IngressOkSchema,
    },
    // The organisation's policy it enforces, if it belongs to one, with the edition it already holds.
    orgPolicy: {
        method: "POST",
        path: "/sandbox/org-policy",
        auth: "connect",
        body: "json",
        answer: "json",
        input: OrgPolicyFetchBodySchema,
        output: OrgPolicyAnswerSchema,
    },
    // Something the organisation holds here, asked of its admins, or an ask taken back.
    orgAsk: {
        method: "POST",
        path: "/sandbox/org-ask",
        auth: "connect",
        body: "json",
        answer: "json",
        input: OrgAskBodySchema,
        output: IngressOkSchema,
    },
    // Its owner's name for it and its logo, for an export bundle.
    presentation: { method: "POST", path: "/sandbox/presentation", auth: "connect", body: "json", answer: "json", output: PresentationSchema },
    // The loopback certificate's DNS-01 record, and Cloudflare's word that it holds.
    localDns: {
        method: "POST",
        path: "/sandbox/local-dns",
        auth: "connect",
        body: "json",
        answer: "json",
        input: LocalDnsBodySchema,
        output: LocalDnsAnswerSchema,
    },
    localDnsConfirm: {
        method: "POST",
        path: "/sandbox/local-dns/confirm",
        auth: "connect",
        body: "json",
        answer: "json",
        input: LocalDnsConfirmBodySchema,
        output: LocalDnsConfirmedSchema,
    },
    // The x402 wallet: the owner's address on a network, and one signature under the owner's caps.
    walletEnsure: {
        method: "POST",
        path: "/wallet/ensure",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletEnsureBodySchema,
        output: WalletAddressSchema,
    },
    walletSign: {
        method: "POST",
        path: "/wallet/sign",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletSignBodySchema,
        output: WalletSignatureSchema,
    },
    // (2026-12-21) One Solana payment's transaction, checked instruction by instruction, then signed.
    walletSignSvm: {
        method: "POST",
        path: "/wallet/sign-svm",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletSignSvmBodySchema,
        output: WalletSvmSignatureSchema,
    },
    // (2026-12-21) What became of a signature, the owner's payments, and the signer's view of the wallet.
    walletSettle: {
        method: "POST",
        path: "/wallet/settle",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletSettleBodySchema,
        output: WalletPaymentRowSchema,
    },
    walletPayments: {
        method: "POST",
        path: "/wallet/payments",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletPaymentsBodySchema,
        output: WalletPaymentsSchema,
    },
    walletStatus: {
        method: "POST",
        path: "/wallet/status",
        auth: "connect",
        body: "json",
        answer: "json",
        input: WalletStatusBodySchema,
        output: WalletSignerStatusSchema,
    },
    // (2026-12-21) Cards for one purchase each (wallet-card-schemas.ts): what the rails can do and the cards made, one card
    // made against the owner's approval, its details once it is live, and a card given up unused. 404 everywhere while the
    // platform offers no card rail.
    walletCards: { method: "POST", path: "/wallet/cards", auth: "connect", body: "json", answer: "json", input: WalletCardsBodySchema, output: WalletCardsSchema },
    walletCardIssue: { method: "POST", path: "/wallet/card/issue", auth: "connect", body: "json", answer: "json", input: WalletCardIssueBodySchema, output: WalletCardIssuedSchema },
    walletCardCredentials: { method: "POST", path: "/wallet/card/credentials", auth: "connect", body: "json", answer: "json", input: WalletCardIdBodySchema, output: WalletCardIssuedSchema },
    walletCardCancel: { method: "POST", path: "/wallet/card/cancel", auth: "connect", body: "json", answer: "json", input: WalletCardIdBodySchema, output: WalletCardRowSchema },

    // Run-outs shared across sandboxes: a provider account's pool ran out here, and the run-outs the owner's other
    // sandboxes saw on the accounts this one holds, each account named by a hash keyed per owner (`poolSignalKey`)
    // only. A platform from before these answers 404, which the daemon reads as no key and no signals.
    poolSignalKey: { method: "POST", path: "/pool-signals/key", auth: "connect", body: "json", answer: "json", output: PoolSignalKeySchema },
    poolSignal: {
        method: "POST",
        path: "/pool-signals/report",
        auth: "connect",
        body: "json",
        answer: "json",
        input: PoolSignalBodySchema,
        output: IngressOkSchema,
    },
    poolSignals: {
        method: "POST",
        path: "/pool-signals/read",
        auth: "connect",
        body: "json",
        answer: "json",
        input: PoolSignalsBodySchema,
        output: PoolSignalsSchema,
    },

    // Account-level report routing: which sandbox on this account owns a project (with a pass to report to it), and the
    // projects the calling sandbox claims itself. The connect token is the only word on who is asking.
    projectResolve: {
        method: "POST",
        path: "/projects/resolve",
        auth: "connect",
        body: "json",
        answer: "json",
        input: ProjectResolveBodySchema,
        output: ProjectResolvedSchema,
    },
    // Account-level routing as a person: a pass for one scope to a sandbox the
    // named person reaches. Served beside projectResolve, which stays for daemons from before it.
    routeResolve: {
        method: "POST",
        path: "/projects/route",
        auth: "connect",
        body: "json",
        answer: "json",
        input: RouteResolveBodySchema,
        output: RouteResolvedSchema,
    },
    projectsMine: {
        method: "POST",
        path: "/projects/mine",
        auth: "connect",
        body: "json",
        answer: "json",
        output: ProjectClaimsSchema,
    },

    // (2026-12-01) The directory (directory-schemas.ts): a listed sandbox's signed card, announced and withdrawn by that
    // sandbox, and searched by any. The connect token is the only word on who is announcing or asking.
    directoryAnnounce: {
        method: "POST",
        path: "/directory/announce",
        auth: "connect",
        body: "json",
        answer: "json",
        input: DirectoryAnnounceBodySchema,
        output: DirectoryAnnouncedSchema,
    },
    directoryWithdraw: {
        method: "POST",
        path: "/directory/withdraw",
        auth: "connect",
        body: "json",
        answer: "json",
        input: DirectoryWithdrawBodySchema,
        output: IngressOkSchema,
    },
    directorySearch: {
        method: "POST",
        path: "/directory/search",
        auth: "connect",
        body: "json",
        answer: "json",
        input: DirectorySearchBodySchema,
        output: DirectorySearchAnswerSchema,
    },
    // (2026-12-27) A relay for live calls between two people's browsers (call-relay-schemas.ts). A platform from before it
    // answers 404, one with no relay set up an empty list: calls then go straight or not at all.
    callRelay: {
        method: "POST",
        path: "/calls/relay",
        auth: "connect",
        body: "json",
        answer: "json",
        input: CallRelayBodySchema,
        output: CallRelaySchema,
    },
    // (2026-12-14) The same card from a sandbox whose home is another platform, listed here on its owner's pin
    // (directory-schemas.ts ListedWithdrawBodySchema): no connect token, the identity document and the signature the
    // body carries are the credential, as for a compatibility report. A platform from before these answers 404.
    listedAnnounce: {
        method: "POST",
        path: "/directory/listed/announce",
        auth: "none",
        body: "json",
        answer: "json",
        input: DirectoryAnnounceBodySchema,
        output: DirectoryAnnouncedSchema,
    },
    listedWithdraw: {
        method: "POST",
        path: "/directory/listed/withdraw",
        auth: "none",
        body: "json",
        answer: "json",
        input: ListedWithdrawBodySchema,
        output: IngressOkSchema,
    },

    // (2026-12-10) Compatibility reports (compat-schemas.ts): a sandbox's signed word on how a windows-apps catalog
    // entry installed and ran, authenticated by the identity document and signature the body carries rather than a
    // connect token, and the public tally every sandbox reads. A platform from before these answers 404.
    compatReport: {
        method: "POST",
        path: "/compat/reports",
        auth: "none",
        body: "json",
        answer: "json",
        input: CompatReportBodySchema,
        output: IngressOkSchema,
    },
    compatSummary: { method: "GET", path: "/compat/summary", auth: "none", body: "none", answer: "json", output: CompatSummarySchema },
    pcReport: { method: "POST", path: "/compat/pcs", auth: "none", body: "json", answer: "json", input: PcReportSchema, output: IngressOkSchema },
    pcSummary: { method: "GET", path: "/compat/pcs/summary", auth: "none", body: "none", answer: "json", output: PcSummarySchema },

    // Connect Google: an access token for a card signed in through the platform's own OAuth client.
    googleAccessToken: {
        method: "POST",
        path: "/google-connect/access-token",
        auth: "connect",
        body: "json",
        answer: "json",
        input: GoogleAccessTokenBodySchema,
        output: GoogleAccessTokenSchema,
    },

    /* The daemon, for its owner's account (the `sandboxes` CLI, under the `fleet` capability's token). */
    fleetWhoami: { method: "GET", path: "/fleet/whoami", auth: "provisioning", body: "none", answer: "json", output: FleetWhoSchema },
    fleetSandboxes: { method: "GET", path: "/fleet/sandboxes", auth: "provisioning", body: "none", answer: "json", output: FleetSandboxesSchema },
    fleetProvision: {
        method: "POST",
        path: "/fleet/provision",
        auth: "provisioning",
        body: "json",
        answer: "json",
        input: FleetProvisionBodySchema,
        output: FleetProvisionedSchema,
    },
    fleetRemove: {
        method: "POST",
        path: "/fleet/remove",
        auth: "provisioning",
        body: "json",
        answer: "json",
        input: FleetRemoveBodySchema,
        output: FleetRemovedSchema,
    },
    // A token giving itself up: it can only end its own use, never another token's, so it needs no session.
    fleetRelease: { method: "POST", path: "/fleet/release", auth: "provisioning", body: "none", answer: "json", output: FleetReleasedSchema },

    /* A computer installed from an organisation's stick, under the key that stick carries (`Authorization: Bearer`). */
    // 401 for a key that was revoked, or whose maker is no longer an admin: the computer stops asking.
    orgComputer: {
        method: "POST",
        path: "/org-computer",
        auth: "install-key",
        body: "json",
        answer: "json",
        input: OrgComputerBodySchema,
        output: OrgComputerSchema,
    },

    /* The edge, a hosted image's builder, and anyone asking which database this is. */
    reachability: { method: "GET", path: "/api/reachability/{sandboxId}", auth: "none", body: "none", answer: "json", output: ReachabilitySchema },
    edgeCertificate: { method: "GET", path: "/api/ingress/certificate", auth: "platform-token", body: "none", answer: "json", output: EdgeCertificateSchema },
    // (2026-12-24) A platform from before own domains answers 404, which the edge takes as none.
    edgeDomains: { method: "GET", path: "/api/ingress/domains", auth: "platform-token", body: "none", answer: "json", output: EdgeDomainsSchema },
    // (2026-12-31) The sandboxes whose tunnel this edge machine holds, every minute (silence-schemas.ts). A platform from
    // before it answers 404, and the edge goes on saying it.
    edgeTunnels: {
        method: "POST",
        path: "/api/ingress/tunnels",
        auth: "platform-token",
        body: "json",
        answer: "json",
        input: EdgeTunnelsBodySchema,
        output: IngressOkSchema,
    },
    // (2026-11-27) Whether a plain request to a hosted sandbox holding no tunnel may wake it: asked by the edge with the
    // digests of what the request carries, answered at once whatever the machine then does (wake-schemas.ts). A platform
    // from before it answers 404, which the edge takes as no.
    requestWake: {
        method: "POST",
        path: "/api/ingress/wake",
        auth: "platform-token",
        body: "json",
        answer: "json",
        input: RequestWakeBodySchema,
        output: RequestWakeAnswerSchema,
    },
    // A build's exit code and digest in headers, its log tail as the raw body.
    hostedBuildReport: {
        method: "POST",
        path: "/sandbox/hosted-build-report/{buildId}",
        auth: "build-secret",
        body: "raw",
        answer: "json",
        output: IngressOkSchema,
    },
    /* (2026-12-14) Shared links (share-schemas.ts): the sandbox's encrypted copies, which open while it is off. */
    // A new share under the id the sandbox minted; 409 for a taken id, 413 past the account's storage, 503 where this
    // platform keeps no shares.
    shareCreate: {
        method: "POST",
        path: "/sandbox/shares",
        auth: "connect",
        body: "json",
        answer: "json",
        input: ShareCreateBodySchema,
        output: ShareCreatedSchema,
    },
    // One blob's ciphertext; written once, 409 for an id already written, 413 past a file's or the account's limit.
    shareBlob: { method: "POST", path: "/sandbox/shares/{id}/blobs/{blobId}", auth: "connect", body: "raw", answer: "json", output: IngressOkSchema },
    // The uploaded blobs a version is made of, swapped in at once; the previous version's other blobs are deleted.
    shareCommit: {
        method: "POST",
        path: "/sandbox/shares/{id}/commit",
        auth: "connect",
        body: "json",
        answer: "json",
        input: ShareCommitBodySchema,
        output: ShareStatusSchema,
    },
    // Expiry, invitees and the notify label; 409 for an access change that needs a new key.
    shareSettings: {
        method: "POST",
        path: "/sandbox/shares/{id}/settings",
        auth: "connect",
        body: "json",
        answer: "json",
        input: ShareSettingsBodySchema,
        output: ShareStatusSchema,
    },
    // Takes it down and deletes its blobs.
    shareRemove: { method: "POST", path: "/sandbox/shares/{id}/remove", auth: "connect", body: "none", answer: "json", output: IngressOkSchema },
    // This sandbox's shares with their counts, and the account's limits.
    shareList: {
        method: "POST",
        path: "/sandbox/shares/list",
        auth: "connect",
        body: "json",
        answer: "json",
        input: ShareListBodySchema,
        output: ShareListAnswerSchema,
    },
    identity: { method: "GET", path: "/api/identity", auth: "none", body: "none", answer: "json", output: PlatformIdentitySchema },
    // (2026-12-28) What is wrong with the platform now, for its operator's sandbox; the key reads this and nothing else.
    operatorProblems: { method: "GET", path: "/operator/problems", auth: "operator-key", body: "none", answer: "json", output: OperatorProblemsSchema },
    modelCatalog: { method: "GET", path: "/api/model-catalog", auth: "none", body: "none", answer: "json", output: BrowsingCatalogSchema },
} as const satisfies Record<string, IngressRouteSpec>;

export type IngressRouteName = keyof typeof PLATFORM_INGRESS;
type RouteOf<K extends IngressRouteName> = (typeof PLATFORM_INGRESS)[K];

// What a caller sends a route, and what the platform reads it as once its schema has parsed it.
export type IngressInput<K extends IngressRouteName> = RouteOf<K> extends { readonly input: infer S extends z.ZodType } ? z.input<S> : never;
export type IngressBody<K extends IngressRouteName> = RouteOf<K> extends { readonly input: infer S extends z.ZodType } ? z.output<S> : never;
// What a route answers on success.
export type IngressOutput<K extends IngressRouteName> = RouteOf<K> extends { readonly output: infer S extends z.ZodType } ? z.output<S> : never;

// A route's path with its `{param}` segments filled, each encoded as one segment.
export const ingressPath = (name: IngressRouteName, params: Readonly<Record<string, string>> = {}): string =>
    PLATFORM_INGRESS[name].path.replace(/\{([^}]+)\}/gu, (_, key: string) => {
        const value = params[key];
        if (value === undefined) {
            throw new Error(`${name}: no value for {${key}}`);
        }
        return encodeURIComponent(value);
    });
