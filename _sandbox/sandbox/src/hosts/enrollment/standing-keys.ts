import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { tokenEquals } from "../../auth/auth.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { ManifestUnreadableError } from "../../store/json-file.js";
import { openDocument } from "../../store/open-document.js";

/* A COMPUTER'S STANDING KEY: what it connects with again after its system was installed anew. A pairing lapses in ten
   minutes and is spent once, so a computer whose disk was erased needs a person each time. This key does not lapse and is
   not spent: it goes on the install stick (`intentic-enroll.json`), and the system redeems it at the enroll door on its
   first start. It is good for one card, for that card's device door and nothing else (never this sandbox's files), and only
   while that computer is not connected, so a copied key cannot push a live one out. Minting another ends the last one, and
   so does cutting the computer off or removing its card.
   (2026-12-26) One minted for `several` serves a stick many computers are installed from: the first is its card's, and each
   other one gets a card of its own with the same switches (card-per-computer.ts). */

const STANDING_KEY_PREFIX = "isk_";

// Digests, never keys. The file stays with the sandbox, as the enrollments do.
const StandingKeySchema = z.object({ card: z.string(), hash: z.string(), createdAt: z.string(), several: z.boolean().optional() });
type StandingKey = z.infer<typeof StandingKeySchema>;

export const hostStandingKeysDocument = defineDocument({
    root: "history",
    path: "host-standing-keys.json",
    portability: "identity",
    schema: z.object({ keys: z.array(StandingKeySchema) }),
});

export interface StandingKeys {
    // A key for this card, shown once; the one it had stops working.
    readonly mint: (card: string, several?: boolean) => Promise<string>;
    // What a key is for; undefined for one nobody holds. Throws ManifestUnreadableError when the file cannot be read.
    readonly find: (key: string) => Promise<{ readonly card: string; readonly several: boolean } | undefined>;
    readonly relabel: (from: string, to: string) => Promise<void>;
    readonly drop: (card: string) => Promise<void>;
}

export const fileStandingKeys = (historyRoot: string): StandingKeys => {
    const path = join(historyRoot, hostStandingKeysDocument.path);
    const file = openDocument(hostStandingKeysDocument, path, { fallback: () => ({ keys: [] }), mode: 0o600, onUnreadable: "refuse" });
    // Every card removed or renamed asks, and most have no key: a file with nothing about the card is not written.
    const change = async (card: string, next: (key: StandingKey) => StandingKey[]): Promise<void> => {
        await file.update((stored) =>
            stored.keys.some((key) => key.card === card) ? { keys: stored.keys.flatMap((key) => (key.card === card ? next(key) : [key])) } : stored,
        );
    };
    return {
        mint: async (card, several = false) => {
            const key = `${STANDING_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
            const record = { card, hash: sha256Hex(key), createdAt: new Date().toISOString(), ...(several ? { several } : {}) };
            await file.update((stored) => ({ keys: [...stored.keys.filter((held) => held.card !== card), record] }));
            return key;
        },
        find: async (key) => {
            if (!key.startsWith(STANDING_KEY_PREFIX)) {
                return undefined;
            }
            const stored = await file.state();
            if (stored.unreadable) {
                throw new ManifestUnreadableError(path, stored.detail);
            }
            const digest = sha256Hex(key);
            const held = stored.value.keys.find((candidate) => tokenEquals(candidate.hash, digest));
            return held === undefined ? undefined : { card: held.card, several: held.several === true };
        },
        relabel: (from, to) => change(from, (key) => [{ ...key, card: to }]),
        drop: (card) => change(card, () => []),
    };
};
