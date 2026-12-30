import type { ControlScope } from "@intentic/sandbox-contract/policy/control-scopes";
import type { AgentAccess, ManageRight } from "@intentic/sandbox-contract/schemas/members";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { SyncMode } from "../peers/enrollment.js";
import type { ProvenCaller } from "./auth.js";

/* WHO A REQUEST COMES FROM, and what of this sandbox they may see and change.
 *
 * (2026-12-28) Every request has one, set where it is admitted (app.ts). Until then only a signed-in person had a value
 * here, and a request without one was read as the owner's own tool: so an API key minted to act as a bot kept to some
 * folders was held to none of them. Now whoever may do everything says so (`OWNER_REACH`), and a request nobody named is
 * `NOBODY`, who reaches nothing. Every check of access takes a `Reach`, never an absent one. */

/** What somebody may see and change here: a person's, off their row; a program's; or the owner's, whole. */
export interface Reach {
    // The tier their access makes; an owner and a maintainer hold every other answer below.
    readonly tier: MemberTier;
    // Whether they may start agents, and where they may change files by hand (a subset of `areas`). Absent: what the
    // tier means, which for the owner is everything.
    readonly agents?: AgentAccess;
    readonly edits?: "none" | "all" | readonly string[];
    // A home-only member's answer to whether their home lands by itself and they may land it (`landsHere`).
    readonly lands?: true;
    // The folders of the workspace they reach, and with them which role cards they may wear; absent means the whole
    // workspace, which is what the owner always holds. Read off their row per request, so changing it narrows them on
    // their very next call.
    readonly areas?: readonly string[];
    // A chatting guest's assistants by role id, inside what their folders hold; absent is every one they hold. For a
    // home-only member, the one role their assistant wears (sandbox-contract `assistantRoleOf`).
    readonly assistants?: readonly string[];
    // The parts of the sandbox they were given (sandbox-contract `holdsRight`); the owner and a maintainer run every one.
    readonly manages?: readonly ManageRight[];
    // The person it is; absent for a program, which owns no conversation, reads past no seal and has no home.
    readonly email?: string;
    readonly name?: string;
}

/**
 * What of a reach decides which conversations somebody is shown and how each card reads to them (fleet-scope.ts
 * `framedSummary`). The framing takes no more than this, so two readers alike in it are shown the very same cards, which is
 * what lets the archive be kept once for both (conversations/archived-cards.ts).
 */
export type Viewer = Pick<Reach, "tier" | "agents" | "areas" | "email">;

/** The whole sandbox, held by no person in particular: what the owner's own tools reach. */
export const OWNER_REACH: Reach = { tier: "owner" };

/** Whether this is the owner's own tool rather than the owner: shown everything, and nobody's own answers apart. */
export const isOwnersTool = (reach: Pick<Reach, "tier" | "email">): boolean => reach.tier === "owner" && reach.email === undefined;

// What acts with the owner's reach because the owner runs it: a sandbox nobody signs in to, a repository's panel, the
// agent's own CLIs, an extension (each held to its declared routes, grants.ts), a computer syncing its files.
export type OwnersTool = "loopback" | "panel" | "agent" | "extension" | "computer";

/** An API key's holder: a program, acting for the owner or as the bot (`runAs`) it was minted with. */
export interface KeyActor {
    readonly kind: "key";
    readonly id: string;
    readonly label: string;
    readonly scope: ControlScope;
    // The service the turns it starts act as; absent, they act for the owner, unlimited.
    readonly runAs?: string;
    readonly reach: Reach;
}

export type Actor =
    | { readonly kind: "person"; readonly reach: ProvenCaller }
    | KeyActor
    // `files`: what a computer was paired for, its files and ports ("sync") or the workspace's ports alone ("mirror").
    | { readonly kind: "tool"; readonly tool: OwnersTool; readonly reach: Reach; readonly files?: SyncMode }
    // A public door's caller, who proves themselves to the door and not here, or a request nothing admitted.
    | { readonly kind: "nobody"; readonly reach: Reach };

export const NOBODY: Actor = { kind: "nobody", reach: { tier: "guest", areas: [] } };

export const personActor = (person: ProvenCaller): Actor => ({ kind: "person", reach: person });

export const toolActor = (tool: OwnersTool): Actor => ({ kind: "tool", tool, reach: OWNER_REACH });

/** Whether this is a computer paired for the workspace's ports alone, which is told nothing of what is in it. */
export const isPortsAlone = (actor: Actor): boolean => actor.kind === "tool" && actor.files === "mirror";

/** The signed-in person behind a request, for what is theirs alone: their drafts, their name on what they did. */
export const personOf = (actor: Actor): ProvenCaller | undefined => (actor.kind === "person" ? actor.reach : undefined);
