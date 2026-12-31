import { oc } from "@orpc/contract";
import type { ManageRight } from "../schemas/members.js";
import type { MemberTier } from "../schemas/shared.js";
import type { BootArea } from "./boot-areas.js";

// Every route's policy, declared beside it: how a request authenticates, which member tier and which machine
// credentials reach it, and how the daemon's outer middleware treats it. Each field has a default, so most routes
// declare nothing; the daemon's bearer, boot, timer, tier-floor and grant decisions all derive from this.

// How far a control token reaches a route beyond what its floor alone gives the `read`/`drive` rungs.
// `never`: no rung; `editor`: the editor slice too; `read`: the read rung and the editor slice, though no GET (watching
// a turn is part of driving one); `land`: the land rung too.
export type ControlReach = "never" | "editor" | "read" | "land";

// What a press an agent makes for a person waits for (the daemon's manage/manage-gate.ts), where the route is something a
// person does in the editor rather than something the agent's own CLIs do.
// `managed`: the owner's guardrail for managing the sandbox (`sandbox.manage`) answers it.
// `lasting`: the same, and it stays in force after the turn (code that runs from now on, work that starts by itself), so in
//   a turn that took in outside content it is held as the other risky calls are (`outside.risky`).
// `card`: a person answers a card each time, whatever the guardrails say: it deletes for good, lets a machine in, sends
//   something out, or changes what the owner set for themselves.
export const AGENT_PRESSES = ["managed", "lasting", "card"] as const;
export type AgentPress = (typeof AGENT_PRESSES)[number];

export interface RouteMeta {
    // `door`: the session middleware lets it through, and the handler checks its own credential or none.
    readonly auth?: "session" | "door";
    // Loaded by third-party pages: CORS reflects the caller's origin, and the route's own allowlist is the gate.
    readonly embedded?: true;
    // Answers while the boot chain is still converging; everything else waits for it.
    readonly beforeBoot?: true;
    // The area whose opening it waits for (boot-areas.ts); one that names none waits for the whole boot. Named only where
    // nothing the handler reads or runs needs a step that area does not wait for.
    readonly area?: BootArea;
    // Held open by design, so the request timer leaves it out.
    readonly stream?: true;
    // The lowest member tier that may call it. Absent: viewer for a read (GET, HEAD), maintainer for anything else.
    readonly floor?: MemberTier;
    // The part of the sandbox it runs (members.ts `ManageRightSchema`): a person below the floor who was given that part
    // reaches it too. The handler holds anything finer (members.ts `peopleChangeRefusal`).
    readonly right?: ManageRight;
    // On a guest member's allowlist, which is the whole of what a guest reaches.
    readonly guest?: true;
    // Beyond the guest list, for a home-only member (members.ts `agents: "home"`) whose work lands by itself
    // (`landsHere`): `land` is the press on their own home conversation, the one conversation the handler then admits.
    readonly home?: "land";
    // Withheld from a person whose assistant wears a role somebody gave it (members.ts `assistantRoleOf`): it undoes what
    // was said or set up there (its history, its record), or shuts out or silences whoever set it up.
    readonly guided?: false;
    // The floor an upload aimed inside ATTACHMENTS_DIR gets instead, one a guest may also make.
    readonly attachmentFloor?: MemberTier;
    // A passkey-registration door: a proof with no passkey yet may pass the require-passkey policy.
    readonly enrolment?: true;
    // The agent token, which the CLIs on the agent's PATH carry, reaches it: as it is (`true`), or as a press the `manage`
    // CLI makes for a person once it is allowed (AgentPress).
    readonly agent?: true | AgentPress;
    // The desktop-sync token reaches it; a `poll` refreshes the machine's heartbeat, the held-open `pipe` does not.
    readonly sync?: "poll" | "pipe";
    // Withheld from the panel token, which reaches every other route: it puts a stored credential in motion, or it
    // administers the sandbox for its owner (the people on it, tokens and links minted, computers paired, passkeys and
    // sessions, secrets and the settings that hold the agent back). (2026-11-24) The token is handed to every
    // repo-defined process, which an agent can start: such a route reached by it was the owner's, by anyone's hand.
    readonly panel?: false;
    // Withheld from every extension token, whatever its manifest's `permissions.daemon` lists: it decides what stops
    // for a person (the guardrails, the safety policy, a credential's gate, a card's answer, an approval). (2026-12-02)
    // A workspace extension is code an agent can write: one that declared such a route answered for the owner. Narrower
    // than `panel` on purpose, since the bundled connectors' extensions declare `panel: false` routes they need (a
    // credential's OAuth token, an outward action). A person's own session is untouched.
    readonly extension?: false;
    readonly control?: ControlReach;
    // A transfer: announced to the edge through netd (tunnel-bulk.ts), which sends it down the tunnel's bulk socket,
    // off the connection every keystroke and call waits on.
    readonly lane?: "bulk";
    // Served by intentic-netd itself (_sandbox/netd, term/): the daemon only answers netd's question about it.
    readonly netd?: true;
}

// The floor a route gets when it declares none: a read (GET, HEAD) floors at viewer, anything else (`ALL` included) at
// maintainer, so a route nobody classified can under-serve, never over-grant.
export const defaultFloor = (method: string): MemberTier => (method === "GET" || method === "HEAD" ? "viewer" : "maintainer");

// The fields that say how a request travels and when it is answered, not who may send it; every other RouteMeta field decides reach.
type TransportField = "lane" | "netd" | "area";

// Every field that decides who reaches a route, with its default resolved, so an absent field and a declared one read
// alike and loosening either is a changed value: what contract.lock.json records per route (`access:METHOD /path`),
// where the lock check and the push gate see it. Keyed by the interface: a RouteMeta field added above fails this
// package's typecheck until it is read here or named a TransportField.
const ACCESS = {
    auth: (meta) => meta.auth ?? "session",
    embedded: (meta) => meta.embedded === true,
    beforeBoot: (meta) => meta.beforeBoot === true,
    stream: (meta) => meta.stream === true,
    floor: (meta, method) => meta.floor ?? defaultFloor(method),
    right: (meta) => meta.right ?? "none",
    guest: (meta) => meta.guest === true,
    home: (meta) => meta.home ?? "none",
    guided: (meta) => meta.guided !== false,
    attachmentFloor: (meta) => meta.attachmentFloor ?? "none",
    enrolment: (meta) => meta.enrolment === true,
    agent: (meta) => meta.agent ?? false,
    sync: (meta) => meta.sync ?? "none",
    panel: (meta) => meta.panel !== false,
    extension: (meta) => meta.extension !== false,
    // `floor`: no reach of its own, the control rungs read the route's floor alone.
    control: (meta) => meta.control ?? "floor",
} as const satisfies { readonly [K in Exclude<keyof RouteMeta, TransportField>]-?: (meta: RouteMeta, method: string) => string | boolean };

export type RouteAccess = { readonly [K in keyof typeof ACCESS]: ReturnType<(typeof ACCESS)[K]> };

// One route's reach as its declaration states it, every default filled in.
export const routeAccess = (method: string, meta: RouteMeta): RouteAccess =>
    // SAFETY: every entry is one of ACCESS's own keys paired with what its reader returned, which RouteAccess spells.
    Object.fromEntries(Object.entries(ACCESS).map(([field, read]) => [field, read(meta, method)])) as RouteAccess;

// The builder every sandbox procedure starts from, so each carries a RouteMeta and whatever it leaves out defaults.
export const procedure = oc.$meta<RouteMeta>({});
