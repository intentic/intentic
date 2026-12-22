import { z } from "zod";
import { type NostrEvent, nostrEventId, verifyNostr } from "../bridges/nostr.js";

/* A NOSTR EVENT OF ANY KIND, checked the bridge's way (`verifyNostr`: the id is the SHA-256 of the serialized event, the
   BIP-340 signature is the key's over that id). The bridge's schema names only the kinds the feed shows; a profile
   (kind 0) or a stored event of a kind added later is serialized and signed the same way. */

const HEX = /^[0-9a-f]{64}$/u;

export const AnyNostrEventSchema = z.object({
    id: z.string().regex(HEX),
    pubkey: z.string().regex(HEX),
    created_at: z.number().int().min(0).max(8640000000000),
    kind: z.number().int().min(0).max(65535),
    tags: z.array(z.array(z.string().max(4096)).max(20)).max(2000),
    content: z.string().max(100000),
    sig: z.string().regex(/^[0-9a-f]{128}$/u),
});
export type AnyNostrEvent = z.infer<typeof AnyNostrEventSchema>;

export interface NostrEventChecks {
    // The id is the hash of what the event says.
    readonly hash: boolean;
    // The key signed that id (false too when the hash already failed).
    readonly signature: boolean;
}

export const checkAnyNostr = (event: AnyNostrEvent): NostrEventChecks => {
    // SAFETY: NIP-01 serializes the kind as the number it is, for every kind; the bridge's type lists only the kinds the
    // feed shows, and both functions read `kind` only to serialize it.
    const asBridgeEvent = { ...event, kind: event.kind as NostrEvent[`kind`] };
    const hash = nostrEventId(asBridgeEvent) === event.id;
    return { hash, signature: hash && verifyNostr(asBridgeEvent) };
};
