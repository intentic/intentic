import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";
import { identityHue } from "../../lib/identityHue";
import type { ChatPartner } from "./conversations";

// A sandbox's face, drawn from its key's fingerprint as the Network feed draws the records it signed, so a sandbox
// wears one face as a contact, in the directory, on its own profile and in the feed. An inline SVG: nothing is fetched.
export const sandboxFace = (fingerprint: string): string => faceOfHash(identityHash(fingerprint));

// What an <Avatar> wears for a sandbox: its face when its fingerprint is known, else the colour its id hashes to, for a
// conversation whose contact row is gone.
export const sandboxAvatar = (fingerprint: string | undefined, seed: string): { readonly src?: string; readonly hue?: number } =>
    fingerprint === undefined ? { hue: identityHue(seed) } : { src: sandboxFace(fingerprint) };

/** A conversation's face: its contact's, or the plain disc until the contacts are read, so no colour flashes past first. */
export const partnerAvatar = (partner: Pick<ChatPartner, `id` | `contact` | `gone`>): ReturnType<typeof sandboxAvatar> =>
    partner.contact === undefined && !partner.gone ? {} : sandboxAvatar(partner.contact?.fingerprint, partner.id);
