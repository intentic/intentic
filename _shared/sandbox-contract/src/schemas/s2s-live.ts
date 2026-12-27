import { z } from "zod";
import { type RemoteIceServer, RemoteIceServerSchema } from "./remote-access.js";
import { S2sRefSchema } from "./s2s-identity.js";

/* LIVE CALLS, voice and video between people at two or more sandboxes (2026-12-27). "Calls" elsewhere in s2s are requests
 * under a session key (S2S_CALLS); one of these is a conversation out loud, so everything about it is named `live`.
 *
 * What is said never passes a sandbox: each browser holds a WebRTC connection straight to every other one in the call, and
 * the sandboxes only carry what sets those up. The sandbox a call was started at is its HOST: it keeps who is in it and
 * hands signals on, since contacts are pairs and two of the people it rang need not know each other. The others are GUESTS
 * and speak to the host alone.
 *
 * A SEAT is one browser's place in the call. Ringing a contact reserves one: whoever there answers first takes it, so the
 * caller's own offer can go out with the ring, addressed to a seat nobody sits in yet, and answering costs one crossing of
 * the network rather than three. Re-exported from schemas/s2s.ts. */

// How many may be in one call. Everybody sends to everybody, so each one more costs every other an upload and an encoder.
export const LIVE_SEATS_MAX = 8;
// How long a contact rings before the call counts as missed.
export const LIVE_RING_MS = 45_000;
// How often a guest says it is still there while somebody of its is in the call, and how long the host waits without.
export const LIVE_BEAT_MS = 20_000;
export const LIVE_SILENT_MS = 65_000;
// How long a browser whose stream dropped keeps its seat: a reload, a sleeping laptop's wake, a change of network.
export const LIVE_SEAT_GRACE_MS = 30_000;
// What one request carries at most, and what waits for one seat until its browser reads it.
export const LIVE_SIGNALS_MAX = 64;
export const LIVE_MAILBOX_MAX = 512;
const LIVE_SDP_MAX = 64 * 1024;
export const LIVE_NAME_MAX = 80;

export const LiveCallIdSchema = z.uuid().describe("The call, by the id its host gave it.");
export const LiveSeatIdSchema = z.uuid().describe("One browser's place in the call.");

// What one browser says to another to connect: WebRTC's own descriptions and candidates. `seq` counts what `from` said to
// `to`, from 0: requests cross in any order and are sent again when one fails, and the browser reads them in this order.
const route = {
    from: LiveSeatIdSchema.describe("Whose browser says it."),
    to: LiveSeatIdSchema.describe("Whose browser it is for."),
    seq: z.number().int().nonnegative().describe("Its place among what `from` said to `to`, from 0."),
};
const sdp = z.string().min(1).max(LIVE_SDP_MAX);
export const LiveSignalSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("offer"), ...route, sdp }),
    z.object({ kind: z.literal("answer"), ...route, sdp, of: z.number().int().nonnegative().describe("The `seq` of the offer it answers: one since replaced is not applied to the next.") }),
    z.object({
        kind: z.literal("candidate"),
        ...route,
        candidate: z.string().max(1024),
        mid: z.string().max(32).nullable(),
        line: z.number().int().min(0).max(64).nullable(),
    }),
    z.object({ kind: z.literal("restart"), ...route }).describe("The way between the two broke: whoever made the offer is asked for a new one."),
]);
export type LiveSignal = z.infer<typeof LiveSignalSchema>;
export const LiveSignalsSchema = z.array(LiveSignalSchema).max(LIVE_SIGNALS_MAX);

export const LIVE_SEAT_STATES = ["ringing", "in", "left", "declined", "missed", "unreachable"] as const;
export const LiveSeatStateSchema = z
    .enum(LIVE_SEAT_STATES)
    .describe("ringing: its contact is being rung. in: somebody is there. left: they hung up. declined, missed: nobody took it. unreachable: the contact's sandbox could not be rung.");
export type LiveSeatState = z.infer<typeof LiveSeatStateSchema>;

const personName = z.string().min(1).max(LIVE_NAME_MAX);
// A seat as sandboxes tell each other. No address of a person: a name is what they gave, and a picture would be a URL of a
// contact's choosing fetched by whoever it rings.
export const LiveWireSeatSchema = z.object({
    id: LiveSeatIdSchema,
    state: LiveSeatStateSchema,
    name: personName.optional().describe("Who sits there, in their own words; absent while it rings."),
    sandbox: z.string().min(1).max(120).describe("The name of the sandbox it belongs to."),
});
export type LiveWireSeat = z.infer<typeof LiveWireSeatSchema>;
const wireSeats = z.array(LiveWireSeatSchema).max(64);

/* BETWEEN SANDBOXES: four methods of the calls door (S2S_CALLS), under the contact's `message` grant: whoever may write may
 * ring. Host to guest: `live.ring`, `live.seats`. Guest to host: `live.join`. Either way: `live.say`. */

const callRef = { call: LiveCallIdSchema };
const taken = z.object({ ok: z.literal(true) });

export const S2S_LIVE_CALLS = {
    "live.ring": {
        grant: "message",
        input: z.object({
            ...callRef,
            seat: LiveSeatIdSchema.describe("The seat kept for whoever there answers first."),
            by: personName.describe("Who is calling."),
            video: z.boolean().describe("The caller's camera is meant to be on."),
            seats: wireSeats,
            signals: LiveSignalsSchema.describe("The caller's offer to that seat, and the candidates it had by then."),
        }),
        output: taken,
    },
    "live.join": {
        grant: "message",
        input: z.object({
            ...callRef,
            seat: LiveSeatIdSchema.optional().describe("The seat that rang. Absent, or taken by a colleague meanwhile, the host makes another."),
            name: personName,
            signals: LiveSignalsSchema.describe("The answer to the offer that rang, so the way opens as soon as it arrives."),
        }),
        output: z.object({ seat: LiveSeatIdSchema, seats: wireSeats }),
    },
    "live.say": {
        grant: "message",
        input: z.object({
            ...callRef,
            signals: LiveSignalsSchema.optional(),
            left: LiveSeatIdSchema.optional().describe("Whoever sat there hung up."),
            declined: LiveSeatIdSchema.optional().describe("Nobody there takes the seat that rang."),
        }),
        output: taken,
    },
    "live.seats": {
        grant: "message",
        input: z.object({ ...callRef, seats: wireSeats, ended: z.boolean().optional().describe("The call is over.") }),
        output: taken,
    },
} as const;

/* IN A CONVERSATION: the line a call leaves behind, on each side its own. */

export const LiveOutcomeSchema = z
    .enum(["answered", "missed", "declined", "unreachable"])
    .describe("How it came out for this contact. unreachable: its sandbox could not be rung at all.");
export type LiveOutcome = z.infer<typeof LiveOutcomeSchema>;
export const LiveLogSchema = z.object({
    outcome: LiveOutcomeSchema,
    video: z.boolean(),
    seconds: z.number().int().nonnegative().optional().describe("How long it went on, for one answered."),
    people: z.number().int().positive().optional().describe("How many were in it, where that was more than two."),
    by: personName.optional().describe("Who called, for one that came in."),
});
export type LiveLog = z.infer<typeof LiveLogSchema>;

/* THE EDITOR'S: what its window reads and asks. */

const contactId = S2sRefSchema.describe("The contact's id here.");

export const LiveSeatSchema = LiveWireSeatSchema.extend({
    contact: contactId.optional().describe("The contact it is reached over from here; absent for a seat of this sandbox."),
    mine: z.boolean().optional().describe("The reader sits there, in some window of theirs."),
    reason: z.string().max(300).optional().describe("Why its contact could not be rung, in words."),
});
export type LiveSeat = z.infer<typeof LiveSeatSchema>;

export const LiveCallSchema = z.object({
    id: LiveCallIdSchema,
    contact: contactId.describe("Whose conversation it stands in: the contact that called, or the first one rung from here."),
    host: z.boolean().describe("It was started at this sandbox, whose people may ring more contacts into it."),
    video: z.boolean(),
    by: personName.describe("Who started it."),
    startedAt: z.number().int(),
    seats: z.array(LiveSeatSchema),
    ring: z
        .object({ seat: LiveSeatIdSchema, signals: z.array(LiveSignalSchema), until: z.number().int().describe("When it stops ringing.") })
        .optional()
        .describe("It rings here and nobody has taken the seat: the offer waiting in it, so a window has its answer ready before anybody presses."),
});
export type LiveCall = z.infer<typeof LiveCallSchema>;
export const LiveCallsSchema = z.object({ calls: z.array(LiveCallSchema) });
export type LiveCalls = z.infer<typeof LiveCallsSchema>;

export const LiveIceServerSchema = RemoteIceServerSchema;
export type LiveIceServer = RemoteIceServer;
// How two browsers find each other: STUN always, and a relay for the networks that let nothing straight through.
export const LiveIceSchema = z.object({
    iceServers: z.array(LiveIceServerSchema),
    relay: z.boolean().describe("A relay is among them, so a call connects from behind any network, and may hide the caller's address."),
    until: z.number().int().optional().describe("When its passes lapse."),
});
export type LiveIce = z.infer<typeof LiveIceSchema>;

// An offer made before it has a seat to go to: the request that carries it is the one that makes the seat.
const EarlyOfferSchema = z.object({ contact: contactId, sdp: sdp.optional().describe("The caller's offer to whoever answers there; absent, they make one.") });
export const LiveStartSchema = z.object({
    ring: z.array(EarlyOfferSchema).min(1).max(LIVE_SEATS_MAX - 1),
    video: z.boolean(),
});
export type LiveStart = z.infer<typeof LiveStartSchema>;
export const LiveInviteSchema = z.object({ ring: z.array(EarlyOfferSchema).min(1).max(LIVE_SEATS_MAX - 1), seat: LiveSeatIdSchema.describe("The asker's own seat.") });
export type LiveInvite = z.infer<typeof LiveInviteSchema>;
export const LiveJoinSchema = z.object({ seat: LiveSeatIdSchema.optional().describe("The seat that rang."), signals: LiveSignalsSchema.default([]) });
export type LiveJoin = z.infer<typeof LiveJoinSchema>;
export const LiveSeatedSchema = z.object({ seat: LiveSeatIdSchema.describe("The asker's own."), call: LiveCallSchema });
export type LiveSeated = z.infer<typeof LiveSeatedSchema>;
export const LiveSaySchema = z.object({ seat: LiveSeatIdSchema.describe("The asker's own."), signals: LiveSignalsSchema.min(1) });
export type LiveSay = z.infer<typeof LiveSaySchema>;

// What a browser in a call is streamed: the call whenever who is in it moves, and what the others' browsers say to it.
export const LiveFrameSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("call"), call: LiveCallSchema }),
    z.object({ kind: z.literal("signals"), signals: z.array(LiveSignalSchema), read: z.number().int().describe("How many of this seat's signals it has now: what a stream opened again asks to go on after.") }),
    z.object({ kind: z.literal("beat") }),
    z.object({
        kind: z.literal("ended"),
        lost: z.boolean().optional().describe("Only the host was lost: whoever is connected stays connected, and nobody new can join."),
    }),
]);
export type LiveFrame = z.infer<typeof LiveFrameSchema>;
