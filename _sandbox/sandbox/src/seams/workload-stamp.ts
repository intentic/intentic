import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { INSTANCE_ENV, NETD_FILES_ENV, NETD_SOCKET_ENV, NODE_GENERATION_ENV, NODE_SOCKET_ENV, TMUX_SERVERS_ENV } from "@intentic/sandbox-contract/netd-wire";

// Whose work a process the daemon spawned is, stamped into its environment by every spawner (a turn's runtime, a
// browser, a helper call) and read back by the process scan (system/resources/process-scan.ts), so
// neither side imports the other.

// The stamp naming whose work a process is; identity itself is the process group, not this env var.
export const WORKLOAD_ENV = "INTENTIC_TURN_OWNER";

// THE PROOF THAT A CALL COMES FROM THE TURN IT NAMES (2026-11-04). The owner stamp above is a name anyone can write, and
// every turn's CLIs present the same per-boot agent token, so on its own `x-intentic-conversation` proves nothing: a turn
// could name another conversation and read as it. Beside the name every workload gets an HMAC of it under a key this
// daemon run holds only in memory (never in an environment a child inherits), and the routes that read a conversation's
// words for a turn (auth/scope/turn-reader.ts) believe a name only with its proof. (2026-11-24) So do the doors that act
// for the turn they are told of (turnClaimOf): the `devices` door, the `agents` CLI's children and fleet writes, and the
// `sandboxes` CLI's routes, which refuse a name without its proof rather than act as that conversation. A jailed turn
// (conversations/worktrees/turn-sandbox.ts) has a private /proc, so another turn cannot read the proof out of its
// environment; an unjailed one runs as root and could, which is why private conversations put every turn in the jail.
export const TURN_PROOF_ENV = "INTENTIC_TURN_PROOF";
const proofKey = randomBytes(32);

/** The proof that goes with an owner stamp, for this daemon run. */
export const turnProof = (owner: string): string => createHmac("sha256", proofKey).update(`turn-owner:${owner}`).digest("hex");

// Proofs an earlier daemon run gave turns this one went on with (agent/run/held), by owner and as digests: their CLIs and
// all they started keep the proof they were born with, for as long as any of them runs.
const adoptedProofs = new Map<string, Set<string>>();
const digestOfProof = (proof: string): string => createHmac("sha256", "turn-proof").update(proof).digest("hex");

/** What the next daemon run knows this one's proof for `owner` by (adoptProof). */
export const proofDigest = (owner: string): string => digestOfProof(turnProof(owner));

/** Believes the proof an earlier daemon run gave `owner`, whose digest this is. */
export const adoptProof = (owner: string, digest: string): void => {
    adoptedProofs.set(owner, (adoptedProofs.get(owner) ?? new Set()).add(digest));
};

/** Whether `proof` is this run's proof for `owner`, or that of an earlier run whose turn this one went on with. */
export const provesOwner = (owner: string, proof: string | undefined): boolean => {
    if (proof === undefined || proof.length !== 64) {
        return false;
    }
    return timingSafeEqual(Buffer.from(turnProof(owner), "utf8"), Buffer.from(proof, "utf8")) || adoptedProofs.get(owner)?.has(digestOfProof(proof)) === true;
};

// The two headers an agent's CLI names its turn in: the conversation (its INTENTIC_TURN_OWNER) and the proof of it.
export const CONVERSATION_HEADER = "x-intentic-conversation";
export const TURN_PROOF_HEADER = "x-intentic-turn-proof";

/** What a request says of the turn it comes from: nothing, a conversation with this run's proof, or one named without it. */
export type TurnClaim =
    | { readonly kind: "none" }
    | { readonly kind: "proven"; readonly conversationId: string }
    | { readonly kind: "unproven"; readonly named: string };

/** The turn a request claims, read against its proof (`header` is the request's own header reader). */
export const turnClaimOf = (header: (name: string) => string | undefined): TurnClaim => {
    const named = header(CONVERSATION_HEADER);
    if (named === undefined || named === "") {
        return { kind: "none" };
    }
    return provesOwner(named, header(TURN_PROOF_HEADER)) ? { kind: "proven", conversationId: named } : { kind: "unproven", named };
};

/**
 * The conversation a call acts for: the one its header proves, or none when it names none. A name without its proof, in
 * the header or in the body beside it (`named`, believed only when it is the proven one), is the refusal instead.
 */
export const provenTurnOf = (
    header: (name: string) => string | undefined,
    named?: string,
): { readonly conversationId: string | undefined } | { readonly refusal: string } => {
    const claim = turnClaimOf(header);
    if (claim.kind === "unproven") {
        return { refusal: unprovenTurnWords(claim.named) };
    }
    const proven = claim.kind === "proven" ? claim.conversationId : undefined;
    return named !== undefined && named !== "" && named !== proven ? { refusal: unprovenTurnWords(named) } : { conversationId: proven };
};

/** What a door answers a conversation named without its proof with, in the one wording every door uses. */
export const unprovenTurnWords = (named: string): string =>
    `this shell names conversation "${named}" without the proof its turn carries (${TURN_PROOF_ENV}), so the name is not believed: ` +
    "run it from that turn's own shell, which carries both";

// Env to spread into a spawned workload's environment; owner is a conversation id or one of the two reserved names
// below. The proof rides with it, so whatever carries the stamp carries the proof.
export const workloadStamp = (owner: string): Record<string, string> => ({ [WORKLOAD_ENV]: owner, [TURN_PROOF_ENV]: turnProof(owner) });

// WHOSE WORK A DAEMON-RUN CHECK IS, WITHOUT ITS PROOF (2026-12-15). Three post-edit compilers the daemon started for
// one conversation's edits held 10 GB and 950% CPU while the /agents cards said 2 GB: nothing stamped them, so the
// sampler filed them as `unstamped`. What the daemon runs on a conversation's behalf (a type check, a repository's edit
// or turn check, a watch's recheck, an install it asked for) carries the owner's name for the count alone, in a
// variable of its own that the process scan reads (ownerOf below) and no CLI does: in WORKLOAD_ENV without
// the proof, a check that runs `agents`, `devices` or `sandboxes` would name the conversation unproven and be refused,
// where unstamped it named none and worked. Never the proof: such a run makes no call back as the turn, and the proof
// would leave a jailed turn for a process every unjailed turn can read.
export const ATTRIBUTION_ENV = "INTENTIC_WORK_OF";
export const ownerStamp = (owner: string) => ({ [ATTRIBUTION_ENV]: owner });

/** One variable out of procfs's NUL-separated environ. */
export const envValue = (environ: string, name: string): string | undefined => {
    for (const entry of environ.split("\0")) {
        if (entry.startsWith(`${name}=`)) {
            return entry.slice(name.length + 1);
        }
    }
    return undefined;
};

// Reads procfs's environ, fixed at exec, so a process cannot rewrite the stamp it was born with: a turn's own stamp,
// else the name a daemon-run check carries for the count alone (ownerStamp above).
export const ownerOf = (environ: string): string | undefined => envValue(environ, WORKLOAD_ENV) ?? envValue(environ, ATTRIBUTION_ENV);

// The two owners that are not conversations: `daemon` for pooled ACP processes kept alive across turns, and `one-shot`
// for toolless maxTurns-1 helper calls nothing will ever report live.
export const DAEMON_OWNER = "daemon";
export const ONE_SHOT_OWNER = "one-shot";

// WHICH DAEMON RUN STARTED A PROCESS (2026-10-05). Set on the daemon's own environment at boot (adoptDaemonGeneration),
// so every child and everything it forks carries it; the boot sweep (system/boot/generation-sweep.ts) ends what an
// older run left behind. A fresh value every boot, never inherited: a daemon started from an agent's shell would
// otherwise carry its parent's.
export const DAEMON_GEN_ENV = "INTENTIC_DAEMON_GEN";
// What a detached child the daemon starts on its own account is, for the children no other stamp or sweep reaches
// (their own process group, so neither netd's group kill nor the leftover sweep's group test finds them).
export const DETACHED_ENV = "INTENTIC_DETACHED";
// Epoch ms past which a detached child with a deadline of its own is overdue, so the sweep ends it even when the
// daemon that set the deadline is gone.
export const DEADLINE_ENV = "INTENTIC_DEADLINE";

export const DETACHED_KINDS = [
    "isolation-anchor",
    "watch-check",
    "edit-rule",
    "login-browser",
    // The rest run through workload/run-check.ts, or are the extension backend host (its own group, killed as one).
    "automation-guard",
    "loop-check",
    "probe",
    "js-run",
    "python-check",
    // ffprobe and ffmpeg reading a workspace video for its tile (workspace/files/workspace-video.ts).
    "media-probe",
    // A repository's derived writers writing its derived files again after a land, where it wrote (conversations/land/rederive.ts).
    "fixers",
    "backend-host",
    // A command another of the owner's sandboxes runs here over a link it may operate this one through (links/link-operate.ts).
    "link-operate",
    // A repository's approved checkout setup or archive hook (conversations/worktrees/lifecycle/checkout-hooks.ts).
    "checkout-hook",
    // A command an extension's code runs under a workload class (`api.exec`, extensions/runtime/extension-exec.ts).
    "extension-exec",
] as const;
export type DetachedKind = (typeof DETACHED_KINDS)[number];

// The detached kinds that only ever run for one conversation, and so carry its owner stamp (run-check.ts `owner`): one
// found without it is a spawner that forgot, counted as unstamped. Every other kind is the sandbox's own work, shared by
// whoever it serves (the extension host, isolation anchors, probes).
export const CONVERSATION_DETACHED_KINDS: ReadonlySet<DetachedKind> = new Set(["edit-rule", "python-check", "watch-check", "js-run", "loop-check", "checkout-hook"]);

const generation = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;

/** This daemon run's generation. */
export const daemonGeneration = (): string => generation;

/** Puts this run's generation on the daemon's own environment, for every child to inherit; once, before any spawn. */
export const adoptDaemonGeneration = (env: NodeJS.ProcessEnv = process.env): string => {
    env[DAEMON_GEN_ENV] = generation;
    return generation;
};

// What a detached child's environment carries on top of the daemon's.
export interface DetachedStampEnv {
    readonly [DETACHED_ENV]: DetachedKind;
    readonly [DAEMON_GEN_ENV]: string;
    readonly [DEADLINE_ENV]?: string;
}

/** Env for a detached child: what it is, this run's generation, and when it is overdue when it has a deadline. */
export const detachedStamp = (kind: DetachedKind, deadlineAt?: number): DetachedStampEnv => {
    const stamp = { [DETACHED_ENV]: kind, [DAEMON_GEN_ENV]: generation };
    return deadlineAt === undefined ? stamp : { ...stamp, [DEADLINE_ENV]: String(Math.ceil(deadlineAt)) };
};

// Variables only the daemon may hold: netd's control socket and the socket it relays HTTP to, which a child that
// inherited them (an agent's shell, a second Node started there) could take netd's socket over with; and which start
// of the daemon this is and which copy of the sandbox, which such a second Node would otherwise claim as its own. Read
// before they are forgotten: the generation by the hello, the instance by the announce, both at boot. And netd's word that
// this start is the last build that booted (system/boot/restarts/rolled-back.ts, read when that module loads), which a
// second Node would otherwise put on its own owner's card. And what netd says it can do for this daemon's terminals
// (terminal/servers/tmux-servers.ts, read before the first spawn), which is not that second Node's netd to answer for. The same for
// its word on switching the program (seams/restart/switch-in-place.ts, read when that module loads).
export const DAEMON_ONLY_ENV = [
    NETD_SOCKET_ENV,
    NODE_SOCKET_ENV,
    NODE_GENERATION_ENV,
    INSTANCE_ENV,
    TMUX_SERVERS_ENV,
    NETD_FILES_ENV,
    "INTENTIC_ROLLED_BACK",
    "INTENTIC_NETD_SWITCHES",
    "INTENTIC_SWITCHED_BACK",
    "INTENTIC_RESTART_WAITS",
] as const;
