import { LiveIceServerSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";

// THE RELAY FOR LIVE CALLS (sandbox-contract schemas/s2s-live.ts): two browsers talk straight to each other, and where a
// network between them lets nothing through, over a TURN server the platform names. It carries packets it cannot read.
// The sandbox asks with its connect token and hands the passes to the browsers of the people in a call.

export const CallRelayBodySchema = z.object({});

export const CallRelaySchema = z.object({
    iceServers: z.array(LiveIceServerSchema).describe("The relay's addresses with a pass for it, as a browser's RTCPeerConnection takes them; none where this platform has no relay."),
    until: z.number().int().optional().describe("When the passes lapse, in epoch milliseconds."),
});
export type CallRelay = z.infer<typeof CallRelaySchema>;
