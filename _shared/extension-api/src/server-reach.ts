import type { ExtensionSignPayload } from "@intentic/sandbox-contract/s2s";
import type { WebhookSignatureScheme } from "@intentic/sandbox-contract/schemas/automations";
import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import type { S2sSignature, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import type { Disposable } from "./disposable.js";

// What a backend (and a declared process) hears, holds, runs and writes beside its routes (`ExtensionServerApi`'s
// `events`, `exec`, `activity`, `sleep`, `identity` and `publicRoutes`, server.ts), split from server.ts to keep each file one reading.

// (2026-11-26) A run ending in a conversation this extension started (POST /agent with its own token), as
// `api.events.onRunSettled` hears it. `stopped`: a person's stop or a parent's cancel ended it, not the turn itself.
export interface RunSettled {
    readonly conversationId: string;
    // Which run of the conversation it was.
    readonly run: string;
    readonly outcome: "done" | "failed" | "stopped";
    readonly error?: string | undefined;
    // Its last top-level prose, empty when it said nothing (cut at 20 000 characters).
    readonly closing: string;
}

// Whether any agent turn is running in the sandbox, as `api.events.onActivity` hears it.
export interface SandboxActivity {
    readonly live: boolean;
}

// (2026-12-09) The owner's computers connected to the sandbox now, as `api.events.onDevices` hears them: each by its
// connection key, the card's name for a computer's own side and `<card>::wsl:<distro>` for a distro on it.
export interface ConnectedDevices {
    readonly connected: readonly string[];
}

// (2026-11-26) What the forges said, as the core's CI ingestion heard it (`api.events.onCi`): a run that finished, or a
// job that ended, with what the forge said of a failed job's failure. The CI feed's own frame (GET /ci/feed).
export type { CiFeedEvent };

// (2026-11-26) What the sandbox tells a backend's code without an agent turn (`ExtensionServerApi.events`), each kind
// declared in `permissions.events` (a listener of an undeclared kind throws, naming the field). Over the same stream as
// `workspace`; a stream that dropped and came back may have missed a run ending, which a reader catches up on by
// reading the conversation.
export interface ServerEvents {
    // A run ending in a conversation this extension started through POST /agent with its own token (`run`).
    onRunSettled(listener: (run: RunSettled) => void): Disposable;
    // Whether any agent turn is running in the sandbox (`activity`): told as the stream opens, then each time it flips.
    onActivity(listener: (activity: SandboxActivity) => void): Disposable;
    // (2026-11-26) Each run that finished and each job that ended on the workspace's forges, as the core heard it from
    // a webhook or its poller (`ci`): one frame a batch. An empty batch follows a gap in the stream, when frames may
    // have been missed: a reader catches up from the forge's own word (GET /ci/runs) then.
    onCi(listener: (events: readonly CiFeedEvent[]) => void): Disposable;
    // (2026-12-09) Which of the owner's computers hold a connection to the sandbox (`devices`): told as the stream opens,
    // then each time one comes or goes, the whole set each time.
    onDevices(listener: (devices: ConnectedDevices) => void): Disposable;
}

// (2026-11-26) A row in the sandbox's activity feed, written as this extension's own (`api.activity.append`): `type` is
// dotted like the sandbox's own rows (`ci.repair_started`), `content` the sentence a person reads.
export interface ActivityRow {
    readonly type: string;
    readonly content: string;
    readonly outcome?: "ok" | "error" | undefined;
    readonly conversationId?: string | undefined;
}

// The workload classes `api.exec` runs under, each declared in `permissions.exec`: `command`, admitted and ranked as an
// agent's shell command; `toolchain`, a heavy tool, which also takes turns in the sandbox's heavy-command queue.
export type ExecClass = "command" | "toolchain";

export interface ExecOptions {
    // `command` when absent.
    readonly class?: ExecClass;
    // Absolute, or relative to the workspace root; the workspace root when absent.
    readonly cwd?: string;
    // Laid over the daemon's environment.
    readonly env?: Readonly<Record<string, string>>;
    readonly stdin?: string;
    // How long it may take, waiting for room or a queue slot included: 10 minutes when absent, at most 2 hours.
    readonly timeoutMs?: number;
    // Bytes kept per stream, 1 MiB when absent, at most 64 MiB; past it the stream is still read and `truncated` says so.
    readonly outputBytes?: number;
    // Which end of an overflowing stream is kept: the head when absent.
    readonly keep?: "head" | "tail";
    // What the queue and the process list call it, after the extension's name.
    readonly label?: string;
    // Ends it, as its deadline does.
    readonly signal?: AbortSignal;
}

export interface ExecResult {
    // Set when the sandbox did not start it: no room came free within its deadline. Nothing ran.
    readonly refused?: string | undefined;
    // How long it waited for room before it started; a queued `toolchain` run waits inside its own run instead.
    readonly waitedMs: number;
    // Absent when it did not exit by itself: ended (`ended`), never started (`spawnError`), or killed by a signal.
    readonly exitCode?: number | undefined;
    readonly signal?: string | undefined;
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
    readonly ended?: "timeout" | "aborted" | undefined;
    readonly spawnError?: string | undefined;
}

// (2026-11-27) The hosted machine about to sleep, as `api.sleep.beforeSleep` hears it: the moment (ms) after which it
// stops whether or not every handler finished.
export interface SleepNotice {
    readonly deadline: number;
}

export type SleepHandler = (notice: SleepNotice) => Promise<void> | void;

// (2026-11-27) What a boot follows, as `api.sleep.boot()` answers it.
export interface SleepBoot {
    // The daemon stopped last time because the hosted machine went to sleep: the before-sleep handlers ran.
    readonly afterSleep: boolean;
    // The platform started this machine for a request at one of its wake doors (a webhook's, or a `wakes` route's).
    readonly requestWake: boolean;
}

// (2026-11-27) Where one message is that the platform's sleep watch heard for one of this extension's connections while
// the sandbox slept, as `api.sleep.heard()` answers it: ids only, never what it says.
export interface SleepHeardMessage {
    // The service the platform held the connection on (`discord`).
    readonly service: string;
    // The card's id in this sandbox.
    readonly connection: string;
    readonly channelId: string;
    readonly messageId: string;
    // The server it was written in; absent for a direct message.
    readonly guildId?: string | undefined;
    // When the platform heard it (ms).
    readonly at: number;
}

// (2026-11-28) This sandbox's public identity document (`api.identity.document()`): its id, name, host, own domains, its
// hybrid public keys and their fingerprint, signed by itself. The contract's `@intentic/sandbox-contract/s2s` verifies
// one (`verifyIdentity`) and what it signed (`verifyExtensionPayload`).
export type { SandboxIdentity };

// (2026-11-28) What `api.identity.sign` signs: any JSON value, as its canonical JSON (keys sorted, no whitespace).
export type IdentityPayload = ExtensionSignPayload;

// (2026-11-28) A record signed as this sandbox (`api.identity.sign`): the domain it was signed under
// (`ext:<publisher.name>/<purpose>`), the hybrid signature (hsig/1 since s2s/2, 2026-12-01; a daemon still on s2s/1
// answered Ed25519 and ML-DSA-65), and the document whose keys verify it, with its fingerprint.
// Publish the three together; anyone checks them with `verifyExtensionPayload(extension, purpose, payload, sig,
// document.keys)` after `verifyIdentity(document)`.
export interface IdentitySigned {
    readonly domain: string;
    readonly sig: S2sSignature;
    readonly fingerprint: string;
    readonly document: SandboxIdentity;
}

// (2026-11-28) `api.identity`: this sandbox's identity as an extension's own code reaches it.
export interface IdentityReach {
    // The sandbox's public identity document, as GET /s2s/identity serves it to anyone. Reached without declaring
    // anything; rejects with the daemon's words when refused (a daemon from before 2.60.0 answers 404).
    document(): Promise<SandboxIdentity>;
    // `payload` signed as this sandbox (`permissions.identity: ["sign"]`; throws undeclared before asking): a hybrid
    // signature over its canonical JSON under `ext:<publisher.name>/<purpose>`, so it verifies only as this extension's
    // record for this purpose and never as one of the core's own signatures. `purpose` is a lowercase word of up to 64
    // characters, dots and dashes inside (`log.entry`); the payload is at most 256 KiB of canonical JSON, and the daemon
    // answers 600 signatures a minute (429 past it). Answers the current document, whose keys verify the signature.
    sign(purpose: string, payload: IdentityPayload): Promise<IdentitySigned>;
}

// (2026-11-26) What the daemon checked of a call through one of this extension's public routes before handing it over
// (`contributes.publicRoutes`), as `api.publicRoutes.serve` hears it.
export interface PublicRouteVerification {
    // The declared route it landed on, as the manifest spells its path.
    readonly route: string;
    // The automation an automation-scoped route is for: on this extension's own listener provider, and switched on.
    readonly automationId?: string | undefined;
    // The browser's Origin, on the automation's allowed origins when the route checks them.
    readonly origin?: string | undefined;
    // Admitted by the automation's door key in place of a listed Origin; the key itself is not handed on.
    readonly keyed?: boolean | undefined;
    // Signed by the provider with the route's secret under this scheme, and the provider's id for the delivery, which no
    // earlier call the door took carried.
    readonly signature?: { readonly scheme: WebhookSignatureScheme; readonly deliveryId?: string | undefined } | undefined;
    // The caller id a solved proof-of-work challenge was signed to.
    readonly proofOfWork?: { readonly caller: string } | undefined;
    // (2026-11-26) A Cloudflare Turnstile token passed, verified by the daemon with Cloudflare under the route's secret.
    readonly turnstile?: true | undefined;
    // The caller's address as the edge forwarded it: advisory, never an identity.
    readonly remoteIp?: string | undefined;
    // (2.96.0) The network it came from as this sandbox's keyed hash of it, the same on every door here: what a listener
    // message says it came in as (`callerNetwork` of the wire's `protocol/doors/input-parameters`), never the address.
    readonly network?: string | undefined;
    // When the daemon took it (ms).
    readonly at: number;
}
