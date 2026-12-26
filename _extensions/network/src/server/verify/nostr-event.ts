import { z } from "zod";
import { checkNostr, nostrProblem } from "../bridges/nostr.js";

/* A NOSTR EVENT OF ANY KIND, checked the bridge's way (`checkNostr`: the id is the SHA-256 of the serialized event, the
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

// Whether the id is the hash of what the event says and the key signed that id.
export const verifyNostr = (event: AnyNostrEvent): boolean => nostrProblem(checkNostr(event)) === undefined;
