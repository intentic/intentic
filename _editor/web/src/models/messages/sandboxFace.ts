import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";
import { identityHue } from "../../lib/identityHue";

// A sandbox's face, drawn from its key's fingerprint as the Network feed draws the records it signed, so a sandbox
// wears one face as a contact, in the directory, on its own profile and in the feed. An inline SVG: nothing is fetched.
export const sandboxFace = (fingerprint: string): string => faceOfHash(identityHash(fingerprint));

// What an <Avatar> wears for a sandbox: its face when its fingerprint is known, else the colour its id hashes to, for a
// conversation whose contact row is gone.
export const sandboxAvatar = (fingerprint: string | undefined, seed: string): { readonly src?: string; readonly hue?: number } =>
    fingerprint === undefined ? { hue: identityHue(seed) } : { src: sandboxFace(fingerprint) };
