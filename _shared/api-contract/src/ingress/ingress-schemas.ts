import { OrgAskSchema, OrgPolicySchema } from "@intentic/sandbox-contract/schemas/organisation";
import { SANDBOX_NAME_MAX } from "@intentic/constants";
import { SANDBOX_ID } from "@intentic/sandbox-contract/ids/sandbox-id";
import { PASS_SCOPES } from "@intentic/sandbox-contract/protocol/doors/pass-scopes";
import { DAEMON_HYBRID_TOKENS } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token-names";
import { z } from "zod";
import { SecondStandingSchema } from "./second-schemas.js";

/* THE SHAPES MACHINES SEND THE PLATFORM AND WHAT IT ANSWERS, declared once for both ends (routes.ts names the route
 * each rides). Machines of every release talk to the platform of every release, so a field the
 * platform adds to a request is optional, and an answer field a caller reads is optional on the caller's side too. */

// Accept only a valid https origin, so a bogus value can't be stored as a sandbox's address.
export const isHttpsUrl = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === "https:";
const HttpsUrlSchema = z.string().refine(isHttpsUrl, "daemonUrl must be an https URL");

// An optional label a machine says about itself (its name, its side, its run id, its version): trimmed, held to `max`,
// and read as absent when it is not one. A call is never refused for a label: an older or odder caller's word is
// dropped, not fatal.
const label = (max: number) => z.string().trim().min(1).max(max).optional().catch(undefined);

// One broken check from a setup run: its name, what it found, and the fix, rendered verbatim in the wizard.
// `remedy` may be empty when the failure message already carries its own fix.
export const SetupReportFailureSchema = z.object({
    check: z.string().max(120),
    problem: z.string().max(2000),
    remedy: z.string().max(2000),
});
// Machine-side setup progress, POSTed on every stage transition, authenticated by the live setup code.
// Stages are the connect flow's real phases; non-empty `failed` is a verdict, `at` stamped by the platform.
export const SetupReportSchema = z.object({
    stage: z.enum(["preflight", "pulling-image", "creating-tunnel", "starting-sandbox", "starting-connector", "waiting-health", "verifying", "done"]),
    failed: z.array(SetupReportFailureSchema).max(12),
    at: z.string(),
});
export type SetupReport = z.infer<typeof SetupReportSchema>;

// The daemon's boot account as the platform keeps it (POSTed to /sandbox/boot-report, `at` stamped on receipt); an announce means the daemon started, not that it's
// reachable.
//   checking the probe has not concluded yet
//   reachable its own public address answered
//   unreachable it did not; `detail` says how
export const BootReportSchema = z.object({
    reach: z.enum(["checking", "reachable", "unreachable"]),
    // Why, for `unreachable`, already in the user's terms; rendered verbatim like a setup failure's problem.
    detail: z.string().max(2000).optional(),
    // False means the probe has stopped for good; absent means an older daemon never sent this field.
    retrying: z.boolean().optional(),
    // Boot-chain progress; `ready` is the readiness gate, `step` names what's running, absent on an older daemon.
    boot: z
        .object({
            ready: z.boolean(),
            step: z.string().max(200).optional(),
            done: z.number().int().nonnegative(),
            total: z.number().int().nonnegative(),
        })
        .optional(),
    // How much of the machine's time the host reclaimed, to tell a slow boot from the host's own quota.
    cpu: z.object({ throttledMs: z.number().nonnegative(), throttledPeriods: z.number().int().nonnegative() }).optional(),
    // Settled, unlike `reach`: a gap here is missing env, and only a setup run closes it.
    // Absent (older daemon) and empty (nothing missing) are read the same by clients.
    drift: z
        .array(
            z.object({
                key: z.string().max(64),
                missing: z.array(z.string().max(64)).max(12),
                enables: z.string().max(300),
                lost: z.string().max(2000),
                repair: z.string().max(500),
            }),
        )
        .max(12)
        .optional(),
    at: z.string(),
});
export type BootReport = z.infer<typeof BootReportSchema>;

/* ONE ACTIVE HOST PER SANDBOX (2026-11-11). A connect token copied to a second machine starts a second copy, and the
 * edge keeps whichever dialled first, so a stale copy could hold the address while the real one sat refused. The
 * platform now records which copy is the active one (`ActiveHostSchema`) and tells each announcing copy whether it is.
 * The first copy to announce becomes active; after that only a takeover moves it: a marker `ic` writes into the
 * container's history when the owner moves a sandbox to this machine or says "run it here" (`ic sandbox claim`), at
 * `/history/.ic/takeover.json`, which the daemon reads and sends with its next announce. */

// Who wrote a takeover: a move to this machine, or the owner's "run it here".
export const TakeoverSchema = z.object({
    v: z.literal(1),
    // When ic wrote it (epoch ms): a takeover moves the active host only when it is newer than the one it replaces.
    at: z.number().int().positive().max(8_640_000_000_000_000),
    by: z.enum(["move", "claim"]),
    machineId: z.string().trim().max(120).optional().catch(undefined),
    host: z.string().trim().max(120).optional().catch(undefined),
});
export type Takeover = z.infer<typeof TakeoverSchema>;

// What starts and stops a copy's container: `ic`, Docker Compose (a stack such as Komodo runs), or anything else.
export const HostManagerSchema = z.enum(["ic", "compose", "other"]);
export type HostManager = z.infer<typeof HostManagerSchema>;

// The copy the platform holds to be the one that runs a sandbox: the machine's own name (HOST_LABEL), its `ic` machine
// id when a takeover named one, the side it runs on (the announce's `os`), the container engine (`env`, the announce's
// `engine`), what manages it, and since when (ISO; a takeover's own `at`).
export const ActiveHostSchema = z.object({
    machineId: z.string().optional(),
    host: z.string(),
    os: z.string().optional(),
    env: z.string().optional(),
    manager: HostManagerSchema,
    since: z.string(),
});
export type ActiveHost = z.infer<typeof ActiveHostSchema>;

/* WHAT A DAEMON'S ANNOUNCE CARRIES (POST /sandbox/announce, the connect token in `x-intentic-connect`): the address it
 * answers on, its version, and, from a daemon new enough (2026-10-05), which copy of the sandbox it is. `instance` is
 * minted once per container start (netd's INTENTIC_INSTANCE, else once per daemon process), `host` is the
 * machine's own name (HOST_LABEL) and `os` the side it runs on (HOST_ENV, else HOST_PLATFORM). Two instances that keep
 * announcing side by side are two containers holding one token, which the owner's summary names (`duplicateCopies`).
 * Every field past `daemonUrl` is a label (`label` above): an older daemon sends none of them, and the platform reads
 * that, or one it cannot read, as nothing known, never as a refusal. The daemon sends the same body every hour once registered, as its heartbeat. */
export const AnnounceBodySchema = z.object({
    daemonUrl: HttpsUrlSchema,
    version: label(64),
    instance: label(80),
    host: label(120),
    os: label(40),
    // The container engine the copy runs on (HOST_ENGINE, which `ic` stamps on every container it makes):
    // `dockerDesktop`, `intentic` (Intentic's own engine in WSL), `own` (Rancher Desktop), `native`.
    engine: label(40),
    // (2026-11-11) What starts and stops this copy's container (`HostManagerSchema`), as far as the daemon can tell.
    manager: HostManagerSchema.optional().catch(undefined),
    // (2026-11-11) The one-shot takeover marker `ic` left for this copy (`TakeoverSchema`): sent until an announce is
    // accepted, then deleted. A malformed one is dropped, never fatal.
    takeover: TakeoverSchema.optional().catch(undefined),
    // (2026-11-26) When the first turn a person started on this sandbox finished without failing, in epoch ms, as the
    // daemon recorded it once (its system/boot/first-turn.ts): the activation moment the operator's funnel counts
    // (Sandbox.firstTurnAt). Absent until such a turn has finished, and from a daemon too old to record one; a value
    // that is not a moment is dropped like a label, never fatal.
    firstTurnAt: z.number().int().positive().max(8_640_000_000_000_000).optional().catch(undefined),
    // (2027-01-01) The two steps before it, recorded the same way: when a model was first connected here, and when a person
    // first sent a message. `saysSteps` comes from every daemon that records them, so a platform can tell a step not taken
    // from a daemon too old to say (api people/journey.ts).
    saysSteps: z.boolean().optional().catch(undefined),
    firstModelAt: z.number().int().positive().max(8_640_000_000_000_000).optional().catch(undefined),
    firstMessageAt: z.number().int().positive().max(8_640_000_000_000_000).optional().catch(undefined),
    // (2026-12-01) The platform's version-2 tokens this daemon verifies (sandbox-contract policy/platform-tokens/hybrid-token.ts): `pa2`
    // and `sp2` from every daemon new enough to send the field, `ot2` only from one that holds PLATFORM_PUBLIC_KEY_PQ. The
    // platform mints those to it in place of `pa1`, `sp1` and `ot1`, and to a daemon that names none, version 1 as
    // before. A name this platform does not know is dropped, and a list that does not parse reads as none.
    tokens: z
        .array(z.string().max(8))
        .max(16)
        .transform((names) => DAEMON_HYBRID_TOKENS.filter((known) => names.includes(known)))
        .optional()
        .catch(undefined),
    // (2026-12-24) This daemon answers at a domain of its owner's when an accepted announce names one (`ownDomain`).
    // Absent from an older one, which the platform then offers none.
    ownDomains: z.literal(true).optional().catch(undefined),
});
export type AnnounceBody = z.input<typeof AnnounceBodySchema>;

/* WHAT THE MACHINE A SANDBOX RUNS ON FOUND, for the moments the browser cannot ask the sandbox itself. `ic sandbox fix`
 * writes it: run by the machine agent on its own when a sandbox of its machine stops answering (`agent`), by the command
 * the recovery panel hands out (`command`), or by the desktop app (`app`). The platform keeps only the latest one per
 * sandbox, and only for a sandbox on someone's own machine: a hosted one has `hostedStatus`. */

// The links of the chain `ic` checks, in the order it checks them. Strings on the wire, so a check a later `ic` adds
// never fails an older editor's parse; the editor has words of its own for these and prints `label` for any other.
export const HOST_CHECKS = [
    "prerequisites",
    "docker-app",
    "docker",
    "wsl",
    "disk",
    "container",
    "daemon",
    "registration",
    "network",
    "tunnel",
    "agent",
] as const;
export type HostCheckId = (typeof HOST_CHECKS)[number];

export const HostCheckSchema = z.object({
    id: z.string().max(40),
    // The check's name as `ic` prints it.
    label: z.string().max(120),
    state: z.enum(["ok", "warn", "fail", "fixing", "skip"]),
    // On warn/fail only: what is wrong and what closes it, already in the user's terms and rendered verbatim, like a
    // setup failure's.
    problem: z.string().max(2000).optional(),
    remedy: z.string().max(2000).optional(),
    // Who can close it. `auto`: `ic` does, now or on its next pass. `consent`: `ic` can once someone says yes, which the
    // handed-out command asks in its terminal. `you`: only a person can (a firmware switch, a dialog in Docker Desktop,
    // disk space only they can free).
    fix: z.enum(["auto", "consent", "you"]).optional(),
});
export type HostCheck = z.infer<typeof HostCheckSchema>;

// What `ic` sends; the platform stamps `at` on receipt.
export const HostReportInputSchema = z.object({
    source: z.enum(["agent", "command", "app"]),
    // The machine's own name, as the sandbox's device card calls it (`HOST_LABEL`), and the OS `ic` ran on there.
    machine: z.string().max(120),
    os: z.enum(["windows", "linux", "macos", "wsl"]),
    // checking → fixing → asking (a command waits on a yes in its terminal) → done.
    stage: z.enum(["checking", "fixing", "asking", "done"]),
    // While fixing, what it is doing ("Starting Docker Desktop"); while asking, the question it is waiting on.
    doing: z.string().max(300).optional(),
    // On `done` only. healthy: nothing on this machine was wrong. fixed: something was and is not now. needs-you: a
    // `you` check, or a `consent` one nobody agreed to, is left. failed: a fix was tried and did not take.
    outcome: z.enum(["healthy", "fixed", "needs-you", "failed"]).optional(),
    checks: z.array(HostCheckSchema).max(24),
    // (2026-10-05) Which environment on the machine ran it, when one machine has several (a WSL distro's name beside
    // `windows`). With `machine` and `os` it names the reporter: the platform keeps the newest report of each, so a
    // Windows agent and a WSL agent no longer overwrite each other. Absent from an older `ic`.
    env: z.string().max(80).optional(),
    // (2026-10-05) What the machine's own upkeep found, fixed and left last time it ran: leftovers of deleted sandboxes,
    // retired agent generations and the like, counted by kind. Absent from an `ic` that has no upkeep pass.
    upkeep: z
        .object({
            found: z.number().int().nonnegative(),
            fixed: z.number().int().nonnegative(),
            skipped: z.number().int().nonnegative(),
            kinds: z.record(z.string().max(40), z.number().int().nonnegative()).optional(),
            // The machine agent that ran the pass, so the platform can tell which release left machines unconverged.
            agentVersion: z.string().max(40).optional(),
        })
        .optional(),
    // (2026-10-10) The sandbox is asleep on this machine: its keeper stopped it after a stretch nobody needed it
    // (`ic sandbox sleep`), and it starts again when somebody asks for it (POST /host-report/wakes). Absent while awake,
    // and from an older `ic`.
    asleep: z.boolean().optional(),
    // (2026-11-17) The run is a wake from that sleep, not a repair: `ic sandbox wakes` starting the sandbox because
    // somebody opened it or its alarm came due, on the `fixing` it posts while the start runs and the `done` after. The
    // stages are the fix engine's, so without this the page read a wake as "fixing" and its end as "fixed". Absent on a
    // repair, and from an older `ic`.
    waking: z.boolean().optional(),
});
export type HostReportInput = z.infer<typeof HostReportInputSchema>;

export const HostReportSchema = HostReportInputSchema.extend({ at: z.string() });
export type HostReport = z.infer<typeof HostReportSchema>;

// `POST /host-report`, bearer the sandbox's report key: `sandbox` is its tunnel id, the hex its hostname carries.
export const HostReportPostSchema = z.object({ sandbox: z.string().regex(SANDBOX_ID), report: HostReportInputSchema });

// `POST /host-report/wakes` (2026-10-10): a machine whose keeper put sandboxes to sleep asks, every few seconds while
// any sleeps, whether somebody wants one of them back. Each ask names a sandbox by its tunnel id beside that sandbox's
// report key, so one request covers every sleeper on the machine and each is authenticated on its own; an ask whose key
// does not match is dropped without a word. The answer names the sandboxes somebody asked for recently, each once: the
// platform forgets a request as it hands it out.
//
// (2026-10-19) An ask may be held. `waitMs` is how long the machine will let the platform keep the request open while
// nothing is waiting for it yet; the platform answers as soon as somebody asks for one of its sandboxes, or once that
// time has passed with nothing (it holds one 25 seconds at most). That takes the pause a machine kept between two asks
// off every wake. Absent or 0 is the ask as before, answered at once. A platform from before ignores `waitMs` (it reads
// no field it does not know), and answers at once.
export const HostWakesAskSchema = z.object({
    asks: z
        .array(z.object({ sandbox: z.string().regex(SANDBOX_ID), key: z.string().min(1).max(128) }))
        .min(1)
        .max(64),
    waitMs: z.number().int().min(0).max(30_000).optional(),
});
// `held` (2026-10-19) is true when the platform honoured `waitMs`: the machine may ask again at once rather than pausing
// between asks, since the platform does the waiting. Absent from a platform that answered at once, an older one
// included, and for an ask none of whose keys matched, which is never held.
export const HostWakesAnswerSchema = z.object({ wake: z.array(z.string()), held: z.boolean().optional() });

// `POST /host-report/claim`: a live fix code buys the sandbox it was minted for and that sandbox's report key, which
// `ic` keeps in its channel record so later runs (the machine agent's among them) can report with no code at all.
export const HostReportClaimSchema = z.object({ code: z.string().min(1).max(64) });
export const HostReportClaimedSchema = z.object({ sandbox: z.string(), key: z.string() });

// The report key is HMAC-SHA256 over this label, keyed with the sandbox's connect token, in lowercase hex: `ic` derives
// it wherever it can read the container's env, the platform wherever it can decrypt the token, and it grants nothing
// but the one write above.
export const HOST_REPORT_KEY_LABEL = "intentic/host-report/v1";

// Which database the platform is reading (GET /api/identity): random per database, so a different one means the
// registry is not the one a browser or a daemon last spoke to, however healthy it looks.
export const PlatformIdentitySchema = z.object({
    identity: z.string(),
    // ISO, when this database was given its identity.
    since: z.string(),
});

// What a machine redeeming a setup code may say about itself (POST /setup/claim, form fields beside `code`), from an
// `ic` new enough (2026-10-05): its name (HOST_LABEL's value), the side it runs on, and its own run id. The first claim
// that names a machine is kept, and a second one naming a DIFFERENT machine is refused while the code lives: one pasted
// command must not start two copies of the same sandbox. A claim that names nothing is never refused for it.
export const SetupClaimerSchema = z.object({
    host: z.string().max(120).optional(),
    os: z.string().max(40).optional(),
    instance: z.string().max(80).optional(),
});
export type SetupClaimer = z.infer<typeof SetupClaimerSchema>;

// `POST /setup/report` as `ic` sends it: the live setup code beside the report, whose `at` the platform stamps.
// `failed` defaults to none, for a report from before it was sent on every stage.
export const SetupReportBodySchema = z.object({
    code: z.string().min(1),
    stage: SetupReportSchema.shape.stage,
    failed: SetupReportSchema.shape.failed.default([]),
});

// `POST /setup/claim`'s form (application/x-www-form-urlencoded, the connect script's `curl -d code=…` and `ic`): the
// code, and what a machine new enough says about itself (SetupClaimerSchema), each a label. Answered with plain
// `KEY=value` lines, the env file the container starts with.
export const SetupClaimFormSchema = z.object({
    code: z.string().min(1),
    host: label(120),
    os: label(40),
    instance: label(80),
});

// `POST /sandbox/boot-report` as the daemon sends it: the report without the `at` the platform stamps. Every field
// past `reach` is optional, absent from an older daemon.
export const BootReportBodySchema = BootReportSchema.omit({ at: true });

// What a route that only takes something answers once it has.
export const IngressOkSchema = z.object({ ok: z.literal(true) });

// An announce the platform took: which database took it, from a platform new enough to say (GET /api/identity).
// `identityKey` is the public half of the key this platform signs identity assertions with (sandbox-contract
// policy/identity-assertion.ts), in SPKI PEM: the daemon keeps the newest it was answered, so a sandbox started by any
// `ic` learns it at its first announce and follows a rotation within the hour. Absent from a platform that signs none.
// `platformId` is this platform's own id for the sandbox's row: the daemon keeps it on its history volume, so the machine
// that runs it can open it by the same id with no network (`ic sandbox session`, the desktop app's offline face). Absent
// from a platform older than it.
// `identityKeyPq` (2026-12-01) is the same key's hsig/1 twin (base64url, sandbox-contract policy/platform-tokens/hybrid-token.ts), which
// verifies the version-2 assertion and pass. A daemon that has been answered one refuses the classical `pa1` and `sp1`
// from then on, since the platform that answered it took the `tokens` its
// announce named. Absent from a platform older than it, which an older daemon ignores in turn.
// `presentationDigest` (2026-11-09) is `presentationDigest` below over the row's name and logo as they stand: the daemon
// keeps a copy of both, so a client that reaches the sandbox while the platform is down still shows them, and asks for
// them again (`presentation`) only when this differs from the digest of the copy it holds. Absent from a platform older
// than it, which an older daemon ignores in turn.
export const AnnounceAcceptedSchema = z.object({
    ok: z.literal(true),
    identity: z.string().min(1).optional(),
    identityKey: z.string().min(1).optional(),
    identityKeyPq: z.string().min(1).optional(),
    platformId: z.string().min(1).optional(),
    presentationDigest: z.string().min(1).optional(),
    // (2026-11-11) Whether the announcing copy is the active one, which one is, and how many takeovers this sandbox has
    // seen. Absent from an older platform, and while the platform cannot tell (no active host yet, or a copy that names
    // no host): a daemon reads absence as active, as it always has.
    active: z.boolean().optional(),
    activeHost: ActiveHostSchema.optional(),
    activeEpoch: z.number().int().nonnegative().optional(),
    // (2026-12-24) The owner's domain this sandbox answers at besides its own address, null for none. Absent from an
    // older platform, which the daemon reads as nothing said and keeps what it had.
    ownDomain: z.string().nullable().optional(),
    // (2026-12-31) The computer named to take this sandbox over, and when its owner took that back (second-schemas.ts).
    // While one is named, the copy this answers waits for the platform's word before it starts work after a boot (daemon
    // standby/second.ts). Absent from an older platform.
    second: SecondStandingSchema.optional().catch(undefined),
});

// `POST /sandbox/adopt`: the owner's adoption ticket the browser handed the daemon, the grant this platform signed for
// the token, the address the token derives and the owner the daemon bound, with what the owner's browser remembers of
// the sandbox's name and logo. The version is a label: a daemon naming none, or a malformed one, is still adopted.
export const AdoptionBodySchema = z.object({
    ticket: z.string().min(1),
    grant: z.string().min(1),
    daemonUrl: HttpsUrlSchema,
    owner: z.string().optional(),
    name: z.string().optional(),
    image: z.string().optional(),
    version: label(64),
});
export const AdoptedSchema = z.object({ ok: z.literal(true), sandboxId: z.string(), identity: z.string().min(1).optional() });

// `POST /sandbox/farewell` (`ic`, and the site's cleanup script): who removed the container, cut to a line.
export const FarewellBodySchema = z.object({
    removedBy: z
        .string()
        .transform((said) => said.trim().slice(0, 120))
        .optional()
        .catch(undefined),
});

// The owner's name for the sandbox and its switcher logo, which the platform holds and the daemon keeps a copy of (an
// export bundle asks too). `digest` (2026-11-09) is the same value an accepted announce's `presentationDigest` carries
// for this name and logo; absent from an older platform.
export const PresentationSchema = z.object({ name: z.string(), image: z.string().optional(), digest: z.string().min(1).optional() });

// What says a sandbox's name and logo changed, without carrying a logo of up to 150 KB on every hourly announce: the
// first 32 hex characters of SHA-256 over the name, a newline and the logo's data URL (empty for none). Shared, so the
// platform that answers it and the daemon that keeps a copy compute the same value for the same pair. WebCrypto rather
// than node:crypto, since the editor imports this entry point too.
export const presentationDigest = async (name: string, image: string | null | undefined): Promise<string> => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${name}\n${image ?? ""}`));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 32);
};

// The loopback certificate's DNS-01 relay: `challenge` published as the sandbox's record, or withdrawn when absent.
export const LocalDnsBodySchema = z.object({ challenge: z.string().max(128).optional() });
export const LocalDnsAnswerSchema = z.object({ ok: z.literal(true), hostname: z.string() });
// Cloudflare's own word on whether the record holds `challenge`.
export const LocalDnsConfirmBodySchema = z.object({ challenge: z.string().max(128) });
export const LocalDnsConfirmedSchema = z.object({ confirmed: z.boolean() });

// Whether a sandbox may hold a tunnel, for the edge (GET /api/reachability/{sandboxId}). The platform answers 404 for a
// deletion record alone, with `ReachabilityDeletedSchema`'s body; `known: false` (a 200) is an id the registry has no
// record of. `lane` stays for an edge build from before replay went, which replays a sandbox not named `tunnel`.
// (2026-11-09) The edge refuses a tunnel only on that body, said twice some 30 s apart (ingress revocation.blood), never on
// a bare 404: something in front of the api answers 404 too (a misrouted hostname, a placeholder page), and one such
// answer used to close every tunnel it was asked about.
export const ReachabilitySchema = z.object({ ok: z.literal(true), lane: z.enum(["tunnel", "hosted"]), known: z.literal(false).optional() });
// The deletion record as the reachability lookup answers it: the refusal every ingress route speaks, with `deleted:
// true` beside it. An edge from before `deleted` reads the error's text, which stays as it was.
export const ReachabilityDeletedSchema = z.object({ error: z.literal("deleted sandbox"), deleted: z.literal(true) });
export type ReachabilityDeleted = z.infer<typeof ReachabilityDeletedSchema>;

// The edge's TLS certificate and key, to an edge presenting the platform token.
export const EdgeCertificateSchema = z.object({ certificate: z.string(), privateKey: z.string() });

// (2026-12-24) Every sandbox's own domain that has a certificate, to an edge presenting the platform token: whose it is
// (its 12-hex id) and what to serve it with. Answered with an ETag, and 304 for the one the edge holds.
export const EdgeDomainsSchema = z.object({
    domains: z.array(z.object({ domain: z.string(), sandboxId: z.string(), certificate: z.string(), privateKey: z.string() })),
});
export type EdgeDomains = z.infer<typeof EdgeDomainsSchema>;

// Connect Google: the card's refresh token, traded for an hour of access token with the platform's own client secret,
// which never leaves the platform. Nothing is stored; a refusal carries Google's own error code (`invalid_grant`).
export const GoogleAccessTokenBodySchema = z.object({ refreshToken: z.string().min(1).max(2048) });
export const GoogleAccessTokenSchema = z.object({ accessToken: z.string(), expiresIn: z.number() });

/* The provisioning door, under an account's API token. */

// A sandbox.toml is a document a person wrote, and this is the ceiling where one stops being that. It rides into the
// container as an env value, so an unbounded one would be refused later, further from whoever sent it.
export const FLEET_DEFINITION_MAX_BYTES = 64 * 1024;

export const FleetWhoSchema = z.object({ email: z.string(), label: z.string() });
export const FleetSandboxesSchema = z.object({
    sandboxes: z.array(
        z.object({
            id: z.string(),
            name: z.string(),
            url: z.string().optional(),
            // Absent until the daemon in it first announces; a box created but never come up has none.
            lastSeenAt: z.string().optional(),
        }),
    ),
});
// One sandbox's row, named as the switcher shows it (the browser's own form holds the same bound), seeded from a
// sandbox.toml when one is sent.
export const FleetProvisionBodySchema = z.object({
    name: z.string().trim().min(1).max(SANDBOX_NAME_MAX),
    definition: z.string().max(FLEET_DEFINITION_MAX_BYTES).optional(),
});
// One sandbox taken off the account, by the id `fleetSandboxes` lists it under. It goes to the trash, as the app's own
// delete sends it, and comes back from there until `recoverableUntil`.
export const FleetRemoveBodySchema = z.object({ sandboxId: z.string().min(1) });
export const FleetRemovedSchema = z.object({ name: z.string(), recoverableUntil: z.string() });
// (2026-11-11) The token presented, revoked by itself: what a sandbox does when the fleet card holding a token minted
// for it is removed. `revoked` is false for one already revoked, which is the same end.
export const FleetReleasedSchema = z.object({ revoked: z.boolean() });
export const FleetProvisionedSchema = z.object({
    sandboxId: z.string(),
    name: z.string(),
    hostname: z.string(),
    setupCode: z.string(),
    expiresAt: z.string(),
});

// (2026-12-26) A computer an organisation's install stick was just run on, asking for the sandbox it is to run
// (_hosts/os/image/root/usr/lib/os/enroll). `computer` is a digest its system makes from the computer's own serial
// numbers, so the same computer installed anew is given the sandbox it had. `name` is what a new one is called.
export const OrgComputerBodySchema = z.object({
    computer: z.string().regex(/^[0-9a-f]{64}$/),
    name: z.string().trim().min(1).max(SANDBOX_NAME_MAX),
});
export const OrgComputerSchema = z.object({ sandboxId: z.string(), name: z.string(), setupCode: z.string(), expiresAt: z.string() });

// What every ingress route says when it refuses, whatever the status (routes.ts has the exceptions a third party's
// format decides). A platform from before it answered most refusals as plain `error: …` text; `ingressRefusalOf`
// reads both.
export const IngressErrorSchema = z.object({ error: z.string() });
export type IngressError = z.infer<typeof IngressErrorSchema>;

// The sentence a refusal carries, however its platform spelled it: `{ "error": … }`, a JSON `message`, or an older
// platform's `error: …` text. Undefined for a body with nothing to say.
export const ingressRefusalOf = (body: string): string | undefined => {
    const raw = body.trim();
    if (raw === "") {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        const said = z
            .object({ error: z.string() })
            .or(z.object({ message: z.string() }))
            .safeParse(parsed);
        if (said.success) {
            const text = ("error" in said.data ? said.data.error : said.data.message).trim();
            return text === "" ? undefined : text;
        }
    } catch {
        // allow(silent-catch): a body that is not JSON is an older platform's text, read below.
    }
    const text = raw.replace(/^error:\s*/u, "").trim();
    return text === "" ? undefined : text;
};

/* AN ORGANISATION'S POLICY FOR ONE SANDBOX (POST /sandbox/org-policy, the connect token in `x-intentic-connect`). The daemon asks at boot and every few minutes after, saying which edition it
 * already holds so the organisation's console can tell applied from pending. `null` is the platform's word that this
 * sandbox belongs to no organisation, and the only answer that unbinds one: a refusal or a silence keeps what the
 * daemon holds, so a bound sandbox cannot be loosened by cutting it off from the platform. */
export const OrgPolicyFetchBodySchema = z.object({
    applied: z.number().int().min(1).optional().catch(undefined),
    // (2026-12-26) Whether the organisation's admins may open and run this sandbox (sandbox daemon org/org-ownership.ts).
    joined: z.boolean().optional().catch(undefined),
    // Holds the ask up to `waitMs` while what it would be answered is still what `tag` names, so an admin's answer or a new
    // policy reaches the sandbox at once. `tag` is the last answer's own, meaningless to the daemon.
    tag: z.string().max(64).optional().catch(undefined),
    waitMs: z.number().int().min(0).optional().catch(undefined),
});
export const OrgPolicyAnswerSchema = z.object({
    policy: OrgPolicySchema.nullable(),
    // Absent from a platform that holds no asks, which a daemon goes on asking on its own beat.
    tag: z.string().max(64).optional(),
});

/* `POST /sandbox/org-ask` (2026-12-26): what a sandbox's people or its agent ask the organisation's admins for, or take
 * back. The answer reaches the sandbox with its policy. `by` is who asked, as the sandbox verified them. */
export const OrgAskBodySchema = z.union([
    z.object({ ask: OrgAskSchema.pick({ section: true, need: true, title: true, why: true, by: true }) }),
    z.object({ withdraw: z.string().min(1).max(64).describe("The agent's card that no longer waits.") }),
]);
export type OrgAskBody = z.infer<typeof OrgAskBodySchema>;

/* Account-level report routing: who on this account owns a project, and the claims a sandbox holds (projects.ts). */

// `POST /projects/resolve`: the sending sandbox (its connect token) asks which sandbox on the same account claims a
// project. The answer is that sandbox's address and a pass the platform signed (sandbox-contract policy/sandbox-pass.ts).
export const ProjectResolveBodySchema = z.object({ project: z.string().min(1).max(200) });
export type ProjectResolveBody = z.infer<typeof ProjectResolveBodySchema>;
export const ProjectResolvedSchema = z.object({
    project: z.string(),
    sandboxId: z.string().regex(SANDBOX_ID),
    name: z.string(),
    address: HttpsUrlSchema,
    pass: z.string().min(1),
    expiresAt: z.string(),
    // Present only when the two sandboxes are not in the same organisation: allowed, and said, so each side can label it.
    crossesOrg: z
        .object({
            from: z.object({ id: z.string(), name: z.string() }).optional(),
            to: z.object({ id: z.string(), name: z.string() }).optional(),
        })
        .optional(),
});
export type ProjectResolved = z.infer<typeof ProjectResolvedSchema>;

// `POST /projects/route`: account-level routing as a person. The sending sandbox
// (its connect token) asks for a pass to another sandbox, for one scope. `person` is the one person the request routes as,
// whom the platform must find on the calling sandbox (owner, or an accepted member) and on the target; it is required for
// every scope but `report`, where it is optional attribution. A report names the `project` (its claim decides the target,
// among the sandboxes the person reaches, or the caller's owner's when no person is named); every other scope names the
// target `sandbox` by its tunnel id, its platform id or its name. Several claims of one project across owners answer 409
// with `candidates`, for the sender to name one.
export const RouteResolveBodySchema = z.object({
    scope: z.enum(PASS_SCOPES),
    person: z.string().trim().toLowerCase().email().max(254).optional(),
    project: z.string().min(1).max(200).optional(),
    sandbox: z.string().min(1).max(120).optional(),
});
export type RouteResolveBody = z.input<typeof RouteResolveBodySchema>;
export const RouteResolvedSchema = z.object({
    scope: z.enum(PASS_SCOPES),
    project: z.string().optional(),
    sandboxId: z.string().regex(SANDBOX_ID),
    name: z.string(),
    address: HttpsUrlSchema,
    pass: z.string().min(1),
    expiresAt: z.string(),
    crossesOrg: z
        .object({
            from: z.object({ id: z.string(), name: z.string() }).optional(),
            to: z.object({ id: z.string(), name: z.string() }).optional(),
        })
        .optional(),
});
// The 409 body when a project is claimed by more than one sandbox the person reaches.
export const RouteCandidatesSchema = z.object({
    error: z.string(),
    candidates: z.array(z.object({ sandboxId: z.string().regex(SANDBOX_ID), name: z.string() })),
});
export type RouteCandidates = z.infer<typeof RouteCandidatesSchema>;

// `POST /projects/mine`: the projects the calling sandbox claims, for its own CLI and inbox.
export const ProjectClaimsSchema = z.object({ projects: z.array(z.string()) });
