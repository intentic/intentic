import { SANDBOX_ID } from "@intentic/sandbox-contract/ids/sandbox-id";
import { z } from "zod";

/* WHEN A SANDBOX GOES SILENT (2026-12-31). A dead computer, a sandbox that will not start and one that lost its network
 * all looked the same to its owner: nothing said anything. The edge holds every sandbox's tunnel, so it says each minute
 * which ones it holds (`edgeTunnels`), and the platform tells the owner of one that should be there and is not (api
 * sandbox/silence/). What goes away on purpose says so first: the sandbox as it is stopped (`sandboxGoing`), and its
 * computer as it is switched off or put to sleep (`hostGoing`). */

const MomentSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);

// How often an edge says what it holds. The edge spells it itself (ingress rules/held_report.blood).
export const EDGE_TUNNELS_EVERY_MS = 60_000;

// An edge machine's word, under the platform token: its own name, when its process started (its tunnels dropped then, so
// a sandbox gets its time to dial back from there), and the 12-hex id of every sandbox whose tunnel it holds.
export const EdgeTunnelsBodySchema = z.object({
    edge: z.string().min(1).max(80),
    startedAt: MomentSchema,
    held: z.array(z.string().regex(SANDBOX_ID)).max(100_000),
});
export type EdgeTunnelsBody = z.infer<typeof EdgeTunnelsBodySchema>;

// Why a sandbox's daemon is about to stop. `stop`: somebody stopped it, or its computer is going down in order, which
// Docker says to every container alike. `restart` and `update`: it comes back by itself, so its silence counts only once
// that has taken far too long. `sleep`: nobody needed it. A reason this platform does not know reads as `stop`, the one
// that says nothing to anybody.
export const GOING_REASONS = ["stop", "restart", "update", "sleep"] as const;
export type GoingReason = (typeof GOING_REASONS)[number];
export const SandboxGoingBodySchema = z.object({ why: z.enum(GOING_REASONS).catch("stop") });

// `POST /host-report/going`: a computer about to sleep or be switched off, for the sandboxes on it, each under its own
// report key as a wakes ask is. `agent` is the computer's agent ending for a reason it cannot tell from a switched-off
// computer (macOS and Linux end both with the same signal): it counts only for a sandbox that goes silent right after.
export const HOST_GOING_REASONS = ["sleep", "shutdown", "agent"] as const;
export type HostGoingReason = (typeof HOST_GOING_REASONS)[number];
export const HostGoingBodySchema = z.object({
    asks: z
        .array(z.object({ sandbox: z.string().regex(SANDBOX_ID), key: z.string().min(1).max(128) }))
        .min(1)
        .max(64),
    why: z.enum(HOST_GOING_REASONS).catch("agent"),
});

/* THE BROWSERS A SANDBOX CAN REACH, LENT TO THE PLATFORM. A browser's push subscription is bound to its sandbox's key,
 * which never leaves it, so a sandbox that is gone took the way to its owner's browsers with it. Its daemon therefore
 * lends each of the owner's subscriptions with an authorization it signed for that push service alone, good for a day at
 * most (RFC 8292's own limit) and renewed while it runs. The platform encrypts what it says to the subscription, uses it
 * only to say that this sandbox went silent or is back, and forgets it when it runs out. */
export const PUSH_LOAN_MAX = 20;
export const PUSH_LOAN_LIFE_MS = 24 * 60 * 60_000;
export const PushLoanSchema = z.object({
    endpoint: z.url({ protocol: /^https$/ }).max(2048),
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(128),
    // The `Authorization` header the push service takes with this endpoint (`vapid t=…, k=…`).
    authorization: z.string().min(1).max(2048),
    until: MomentSchema,
});
export type PushLoan = z.infer<typeof PushLoanSchema>;
// The whole list each time: `[]` takes back what was lent.
export const PushLoansBodySchema = z.object({ channels: z.array(PushLoanSchema).max(PUSH_LOAN_MAX) });

// The owner's own switch (Settings, Notifications), kept among the account's preferences: `off` says nothing, anything
// else and nothing stored tell them.
export const SILENCE_PREFERENCE = "ui-sandbox-silence";
