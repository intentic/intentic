import { randomBytes } from "node:crypto";
import {
    type Device,
    type DeviceFlowLine,
    type DeviceMovePlan,
    type DeviceSandbox,
    type DeviceSandboxFlow,
    deviceMoveStepOf,
    type SandboxMovePlanAnswer,
} from "@intentic/sandbox-contract/schemas/devices";
import {
    DEVICE_FEATURE_SANDBOX_MOVE,
    DEVICE_FEATURE_SANDBOX_MOVE_PQ,
    DEVICE_FEATURE_SANDBOX_MOVE_WARM,
    deviceSupports,
} from "@intentic/sandbox-contract/schemas/hosts";
import { createHeldAsks } from "../guard/held-asks.js";
import { type CliAnswer, jsonAnswer, refusalAnswer } from "../http/cli-answer.js";
import { askOwner, type OwnerCard, type OwnerCardDeps, withCase } from "./fleet-gate.js";

/* MOVING ONE SANDBOX TO ANOTHER OF THE OWNER'S COMPUTERS (2026-11-11, `sandboxes move`). The owner moved "translations"
from rog to z440 by hand: SSH, a tar of each volume, the at-rest key copied across, a Compose file written from memory.
This is the same move as one call behind one card, run from inside any of the owner's sandboxes that is linked to both
computers, with no SSH and no agent ever holding a key.

The order is the point, as with a create:
1. Resolve, from readings already held: which linked computer runs the sandbox (by its name or slug), and the target.
   Refused, with the sentence to act on, when either cannot move sandboxes (an older agent or ic: no `sandbox-move`, or
   no `sandbox-move-pq`, an ic from before the post-quantum channel, which a current ic cannot talk to),
   either has "Manage sandboxes" off, they are one computer, the sandbox is already moving, or the sandbox is this one
   (moving it would cut the very daemon orchestrating the move; run it from another sandbox).
2. The source's read-only plan (`move-out`, stage `plan`): what will be copied and how much, for the card.
3. The owner's card: sandbox, from, to, the size, and how long it is offline.
4. On a yes, the two ic runs talk to each other directly (move-run.ts): the target's long `move-prepare` checks its disk,
   pulls the image and builds the overlay while the sandbox still runs, then says where it listens and its ephemeral
   public key; the source's `move-out` gets that key, says its own, which `move-in` hands the waiting target, and dials.
   When no address answers (a firewall, a WSL NAT), the source listens on its loopback and this daemon pumps bytes
   between two `devices reach` tunnels: only ciphertext passes here. Public keys are carried between the flows and never
   printed back to the CLI, so no agent ever reads one.
5. Each ic rolls itself back on failure (the target removes what it made, the source starts the sandbox again), so this
   side only reports. Success is both sides saying `moved`.

THE EDITOR'S MOVE (2026-12-09, sandboxMoves.plan / sandboxMoves.start, editor-move.ts) is the same resolve, plan and run
with a person's press on the placement board as the consent instead of the card, refused in the same sentences (a
refusal carries the sentence both say, and apart from it what an agent does next and which computer's switch or update
fixes it). It differs in one rule: it may move the sandbox serving the page, when the two computers reach each other
directly, since the relay runs in this daemon and stops with it.

`MoveLedger` is the gate's only state, in memory: the moves under way, one per sandbox whichever path started it, and
which pairs of computers needed the relay on their last move. */

const APPROVE = "Move it";
const DECLINE = "Not now";

export type MoveManager = "ic" | "compose";

/** The CLI's ask: by name or slug, to a computer by its connection id, card or label, with the agent's case. */
export interface MoveAsk {
    readonly name: string;
    readonly to: string;
    readonly manager: MoveManager | undefined;
    readonly why: string | undefined;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

// One end of the relay: a loopback port on one computer.
export interface RelayEnd {
    readonly device: string;
    readonly port: number;
}

/** What resolving the ask came to: the two computers and the sandbox. */
export interface MoveRoute {
    readonly slug: string;
    readonly label: string;
    readonly source: string;
    readonly target: string;
}

// Pairs whose last move could not dial directly are remembered this long: a network that changes does so on this scale
// (a laptop carried home, a VPN turned on), and a stale "needs the relay" only costs a move of this very sandbox.
const RELAYED_KEEP_MS = 12 * 60 * 60 * 1000;

/** The moves under way, one per sandbox, and which pairs needed the relay last time (see the top comment). */
export interface MoveLedger {
    /** Holds the sandbox for one move, or names the move already holding it. */
    readonly claim: (route: MoveRoute) => { readonly release: () => void } | { readonly busy: MoveRoute };
    readonly underWay: (slug: string) => MoveRoute | undefined;
    /** What the source said of reaching the target: `direct`, or that it needed the relay (or found no way at all). */
    readonly noteReach: (route: MoveRoute, direct: boolean) => void;
    /** Whether the last move from this source to this target needed the relay, recently enough to still believe it. */
    readonly relayed: (route: MoveRoute) => boolean;
}

export const createMoveLedger = (now: () => number = Date.now): MoveLedger => {
    const moving = new Map<string, MoveRoute>();
    const relayedAt = new Map<string, number>();
    const pair = (route: MoveRoute): string => `${route.source}\u0000${route.target}`;
    return {
        claim: (route) => {
            const busy = moving.get(route.slug);
            if (busy !== undefined) {
                return { busy };
            }
            moving.set(route.slug, route);
            return {
                release: () => {
                    if (moving.get(route.slug) === route) {
                        moving.delete(route.slug);
                    }
                },
            };
        },
        underWay: (slug) => moving.get(slug),
        noteReach: (route, direct) => {
            if (direct) {
                relayedAt.delete(pair(route));
            } else {
                relayedAt.set(pair(route), now());
            }
        },
        relayed: (route) => {
            const at = relayedAt.get(pair(route));
            return at !== undefined && now() - at < RELAYED_KEEP_MS;
        },
    };
};

/** The daemon's one ledger, shared by the CLI's and the editor's path. */
export const moveLedger: MoveLedger = createMoveLedger();

/** What both paths stand on. */
export interface MoveGateDeps {
    /** The linked computers as the readings already held describe them (heldHostDevices). */
    readonly devices: () => Promise<readonly Device[]>;
    /** Whether the card behind a connection has "Manage sandboxes on this device" on. */
    readonly manages: (card: string) => Promise<boolean>;
    readonly runFlow: (id: string, flow: DeviceSandboxFlow) => AsyncGenerator<DeviceFlowLine>;
    /** This sandbox's own slug: the CLI never moves it, the editor moves it only over a direct connection. */
    readonly selfSlug: () => string | undefined;
    /** Pumps bytes between two computers' loopback ports through `devices reach` tunnels; `close` ends it. */
    readonly relay: (from: RelayEnd, to: RelayEnd) => Promise<{ readonly close: () => Promise<void> }>;
    readonly ledger: MoveLedger;
    readonly moveId?: () => string;
}

/** The CLI's path adds the owner's card. */
export type MoveCardDeps = MoveGateDeps & OwnerCardDeps;

/** The one switch or update that would let a refused move go ahead, and on which computer (SandboxMovePlanAnswer). */
export type MoveFix = NonNullable<Extract<SandboxMovePlanAnswer, { ok: false }>["fix"]>;

/** Why a move does not go ahead: the sentence both paths say, the type a script branches on, and apart from the sentence
 * what an agent does next (`next`, the CLI's alone), which computer's switch or update fixes it (`fix`, the editor's)
 * and the lines a failed plan printed. */
export interface MoveRefusal {
    readonly refused: string;
    readonly status: number;
    readonly message: string;
    readonly next?: string;
    readonly fix?: MoveFix;
    readonly lines?: readonly string[];
}

const refusal = (status: number, refused: string, message: string, extra: Pick<MoveRefusal, "next" | "fix" | "lines"> = {}): MoveRefusal => ({
    refused,
    status,
    message,
    ...extra,
});

export const isRefusal = <T,>(value: T | MoveRefusal): value is MoveRefusal => typeof value === "object" && value !== null && "refused" in value;

/** A refusal as the CLI prints it: the sentence, then what the agent does next. */
export const refusalCliAnswer = (refused: MoveRefusal): CliAnswer => {
    const message = refused.next === undefined ? refused.message : `${refused.message} ${refused.next}`;
    return refused.lines === undefined
        ? refusalAnswer(refused.status, refused.refused, message)
        : jsonAnswer(refused.status, { error: { type: refused.refused, message }, lines: refused.lines });
};

/** The refusal of a move of a sandbox already moving. */
export const busyRefusal = (moving: MoveRoute): MoveRefusal =>
    refusal(409, "busy", `"${moving.label}" is already moving from ${moving.source} to ${moving.target}: one move of a sandbox at a time. Wait for that one to end.`);

// A move of the sandbox this daemon runs in cannot go through the relay, which runs in this daemon and stops with it.
// `known` says it before anything ran (the last move between the two needed the relay); otherwise the source just
// found no direct way, before it stopped anything.
export const selfRelayRefusal = (route: MoveRoute, known: boolean): MoveRefusal =>
    refusal(
        409,
        "unreachable",
        `${known ? `The last move from ${route.source} to ${route.target} had to go through a sandbox's relay, since ${route.source} could not reach ${route.target} directly` : `${route.source} could not reach ${route.target} directly`}, ` +
            `and "${route.label}" is the sandbox that would relay it: it stops halfway through its own move, so the relay would stop with it. ` +
            `Nothing was stopped; it keeps running on ${route.source}. Move it from another sandbox linked to both computers, or let ${route.source} reach ${route.target} directly (one network, or a firewall on ${route.target} that lets the connection in).`,
    );

const gigabytes = (bytes: number): string => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

const doorsWith = (devices: readonly Device[], name: string): { readonly device: Device; readonly box: DeviceSandbox }[] => {
    const wanted = name.trim().toLowerCase();
    return devices.flatMap((device) =>
        device.hostId === undefined
            ? []
            : (device.sandboxes ?? []).filter((box) => box.slug === wanted || box.name?.toLowerCase() === wanted).map((box) => ({ device, box })),
    );
};

const targetOf = (devices: readonly Device[], to: string): Device[] => {
    const exact = devices.filter((device) => device.hostId === to);
    if (exact.length > 0) {
        return exact;
    }
    const wanted = to.toLowerCase();
    return devices.filter((device) => device.hostId !== undefined && (device.card?.toLowerCase() === wanted || device.label.toLowerCase() === wanted));
};

const sameComputer = (a: Device, b: Device): boolean => a.hostId === b.hostId || (a.machineId !== undefined && a.machineId === b.machineId);

type Linked = Device & { readonly hostId: string };
type Found<T> = T | MoveRefusal;

// The one sandbox the ask names, and the connection that reports it running.
const sandboxNamed = (devices: readonly Device[], name: string): Found<{ readonly device: Linked; readonly box: DeviceSandbox }> => {
    const found = doorsWith(devices, name);
    const slugs = [...new Set(found.map((door) => door.box.slug))];
    if (slugs.length > 1) {
        return refusal(409, "ambiguous", `${slugs.length} sandboxes answer to "${name}" (${slugs.join(", ")}): name the one to move by its slug.`);
    }
    const [first] = found;
    const hostId = first?.device.hostId;
    if (first === undefined || hostId === undefined) {
        const known = devices.flatMap((device) => (device.sandboxes ?? []).map((box) => `${box.name ?? box.slug} (${device.hostId ?? device.label})`));
        return refusal(
            404,
            "no_such_sandbox",
            `No computer linked to this sandbox runs a sandbox called "${name}". Running now: ${known.join(", ") || "none that this sandbox can see"}.`,
        );
    }
    return { device: { ...first.device, hostId }, box: first.box };
};

// The one connection `to` names: its id, else the card or label of exactly one.
const computerNamed = (devices: readonly Device[], to: string): Found<Linked> => {
    const targets = targetOf(devices, to);
    const [target, ...more] = targets;
    if (more.length > 0) {
        return refusal(
            409,
            "ambiguous_device",
            `"${to}" has several connections (${targets.map((device) => device.hostId).join(", ")}): name the one whose Docker should run it.`,
        );
    }
    const hostId = target?.hostId;
    if (target === undefined || hostId === undefined) {
        const linked = devices.flatMap((device) => (device.hostId === undefined ? [] : [device.hostId]));
        return refusal(409, "no_such_device", `"${to}" is not a computer this sandbox can reach. Linked: ${linked.join(", ") || "none"}.`, {
            fix: { hostId: to, kind: "link-device" },
        });
    }
    return { ...target, hostId };
};

// Why one end cannot take part, or undefined when it can.
const unableEnd = async (deps: Pick<MoveGateDeps, "manages">, device: Linked): Promise<MoveRefusal | undefined> => {
    if (device.online !== true) {
        return refusal(409, "offline", `${device.hostId} is not connected right now, and a move needs both computers. Nothing was changed.`);
    }
    const update = { fix: { hostId: device.hostId, kind: "update-agent" } } as const;
    if (!deviceSupports(device.facts, DEVICE_FEATURE_SANDBOX_MOVE)) {
        return refusal(
            409,
            "unsupported",
            `The agent on ${device.hostId}, or the ic it drives, is too old to move sandboxes between computers. Nothing was changed. Update that computer's agent (\`intentic-machine upgrade\` there), then try again.`,
            update,
        );
    }
    if (!deviceSupports(device.facts, DEVICE_FEATURE_SANDBOX_MOVE_PQ)) {
        return refusal(
            409,
            "unsupported",
            `The agent on ${device.hostId}, or the ic it drives, is too old for the post-quantum channel a move now takes. Nothing was changed. Update that computer's agent (\`intentic-machine upgrade\` there), then try again.`,
            update,
        );
    }
    const card = device.card ?? device.hostId;
    return (await deps.manages(card))
        ? undefined
        : refusal(409, "switch_off", `"Manage sandboxes on this device" is off for ${device.hostId}, so this sandbox may not move sandboxes there.`, {
              next: `Ask the owner to turn it on: \`capabilities request ${card} --set sandboxes=on --why "…"\`.`,
              fix: { hostId: device.hostId, kind: "manage-sandboxes" },
          });
};

/** A resolved move: the route, the sandbox as its computer lists it, both ends' rows, and whether it is this sandbox. */
export interface ResolvedMove {
    readonly route: MoveRoute;
    readonly box: DeviceSandbox;
    readonly source: Linked;
    readonly target: Linked;
    readonly self: boolean;
}

/** Every refusal before the plan, in the order a person would fix them: what and where first, then whether both can.
 * `selfMove` is the one rule the two paths differ on: the CLI refuses this sandbox, the editor lets it through. */
export const resolveMove = async (
    deps: Pick<MoveGateDeps, "devices" | "manages" | "selfSlug" | "ledger">,
    ask: Pick<MoveAsk, "name" | "to">,
    selfMove: "refuse" | "allow",
): Promise<Found<ResolvedMove>> => {
    const devices = await deps.devices();
    const named = sandboxNamed(devices, ask.name);
    if (isRefusal(named)) {
        return named;
    }
    const { slug } = named.box;
    const label = named.box.name ?? slug;
    const self = slug === deps.selfSlug();
    if (self && selfMove === "refuse") {
        return refusal(409, "self", `"${label}" is this sandbox, the one this conversation runs in: moving it would stop the daemon running the move halfway.`, {
            next: "Run `sandboxes move` from another of the owner's sandboxes linked to both computers.",
        });
    }
    const moving = deps.ledger.underWay(slug);
    if (moving !== undefined) {
        return busyRefusal(moving);
    }
    const target = computerNamed(devices, ask.to);
    if (isRefusal(target)) {
        return target;
    }
    if (sameComputer(named.device, target)) {
        return refusal(409, "same_device", `"${label}" already runs on ${target.hostId}: there is nothing to move.`);
    }
    const unable = (await unableEnd(deps, named.device)) ?? (await unableEnd(deps, target));
    return (
        unable ?? {
            route: { slug, label, source: named.device.hostId, target: target.hostId },
            box: named.box,
            source: named.device,
            target,
            self,
        }
    );
};

/** Whether a computer's agent and ic copy a sandbox while it still runs (`sandbox-move-warm`). */
export const movesWarm = (device: Device): boolean => deviceSupports(device.facts, DEVICE_FEATURE_SANDBOX_MOVE_WARM);

/** Whether both computers move warm, which is also what `whenIdle` needs. */
export const warmBetween = (source: Device, target: Device): boolean => movesWarm(source) && movesWarm(target);

/** Whether the target still keeps this sandbox's stopped copy from an earlier move, which only the changes since cross onto. */
export const keepsCopy = (target: Device, slug: string): boolean => (target.movedAway ?? []).some((copy) => copy.slug === slug);

export const newMoveId = (deps: Pick<MoveGateDeps, "moveId">): string => deps.moveId?.() ?? randomBytes(8).toString("hex");

/** The source's own plan, read before the card or the press so both name the size. Nothing is touched by it. */
export const planMove = async (deps: Pick<MoveGateDeps, "runFlow">, route: MoveRoute, id: string): Promise<{ readonly plan: DeviceMovePlan } | MoveRefusal> => {
    const lines: string[] = [];
    let plan: DeviceMovePlan | undefined;
    let failure: string | undefined;
    for await (const line of deps.runFlow(route.source, { op: "move-out", slug: route.slug, move: { id, stage: "plan" } })) {
        if (line.kind === "error") {
            failure = line.message;
        } else if (line.kind === "line") {
            const step = deviceMoveStepOf(line.text);
            if (step?.step === "plan" && step.plan !== undefined) {
                ({ plan } = step);
            } else {
                lines.push(line.text);
            }
        }
    }
    if (failure !== undefined || plan === undefined) {
        return refusal(502, "plan_failed", `${route.source} could not plan the move of "${route.label}": ${failure ?? "its ic said no plan"}`, { lines });
    }
    return { plan };
};

const moves = createHeldAsks<CliAnswer | undefined>();

const moveCard = (ask: MoveAsk, route: MoveRoute, bytes: number, warm: boolean): OwnerCard => ({
    key: [route.slug, route.source, route.target, ask.manager ?? "ic"].join("\u0000"),
    question: `Move the sandbox "${route.label}" from ${route.source} to ${route.target}?`,
    header: "Move",
    approve: {
        label: APPROVE,
        description: withCase(
            `Copies its files (about ${gigabytes(bytes)}) and its keys from ${route.source} to ${route.target}, encrypted end to end, and starts it there${ask.manager === "compose" ? " under Docker Compose" : ""}. ${warm
                    ? "It keeps running while its files copy, and is offline only while the changes since are sent and it starts there. "
                    : "The sandbox is offline for the whole copy. " 
                }${route.source} keeps its stopped copy for 7 days; if anything fails before it is up on the other side, it starts again where it was.`,
            ask.why,
        ),
    },
    decline: { label: DECLINE, description: "Nothing is moved; the sandbox keeps running where it is." },
    waiting:
        `Still waiting for the owner: a card asks them to move "${route.label}" to ${route.target}, and nothing has been touched yet. The card stays up until they answer. ` +
        "Make exactly the same call again to collect their answer, or carry on and end your turn: if they say yes after, you are woken to make the call again.",
    declined: `The owner wants "${route.label}" left on ${route.source}. Leave it, and do not ask again to move it.`,
    unanswered: "The turn ended before the owner answered: nothing was moved.",
    told: {
        doing: `moving the sandbox "${route.label}" from ${route.source} to ${route.target}`,
        notYet: "Nothing has been moved yet",
        again: "Make the same call now, with the same name and computer.",
        declinedSo: "nothing was moved",
        refrain: `Leave it on ${route.source}, and do not ask again to move "${route.label}".`,
    },
});

/** The CLI's path to the move: resolved, planned and approved on the owner's card, or the answer that stops it. */
export const approveMove = async (
    deps: MoveCardDeps,
    ask: MoveAsk,
): Promise<{ readonly route: MoveRoute; readonly id: string; readonly plan: DeviceMovePlan } | CliAnswer> => {
    const resolved = await resolveMove(deps, ask, "refuse");
    if (isRefusal(resolved)) {
        return refusalCliAnswer(resolved);
    }
    const { route } = resolved;
    const id = newMoveId(deps);
    const planned = await planMove(deps, route, id);
    if (isRefusal(planned)) {
        return refusalCliAnswer(planned);
    }
    const refused = await askOwner(deps, ask, moves, moveCard(ask, route, planned.plan.bytes, warmBetween(resolved.source, resolved.target)));
    return refused ?? { route, id, plan: planned.plan };
};
