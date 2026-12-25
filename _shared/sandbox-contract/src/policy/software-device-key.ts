// allow(crypto-primitives): stands in for the browser's own ECDSA P-256 (session-proof.ts), which the daemon checks alike
import { p256 } from "@noble/curves/nist.js";
import { fromBase64Url, toBase64Url } from "../protocol/s2s/canonical.js";
import type { DeviceKey } from "./session-proof.js";

// A device's session key (session-proof.ts) for a page whose browser gives it no WebCrypto: the sandbox's own editor
// copy opened over plain http on the local network, which no browser counts as a secure page. The key is bytes the page
// could read, but a token taken off that network is still worth nothing without it.

export interface SoftwareDeviceKey {
    readonly key: DeviceKey;
    /** The private number, base64url: a JWK's `d`. */
    readonly d: string;
}

export const newSoftwareDeviceKey = (): SoftwareDeviceKey => {
    const { secretKey } = p256.keygen();
    // Uncompressed: a leading 4, then the two coordinates.
    const point = p256.getPublicKey(secretKey, false);
    return { key: { kty: "EC", crv: "P-256", x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33)) }, d: toBase64Url(secretKey) };
};

/** ECDSA over SHA-256, as WebCrypto would sign it, base64url. */
export const signWithSoftwareKey = (d: string, message: string): string => {
    const secret = fromBase64Url(d);
    if (secret === undefined) {
        throw new Error("the device key kept here is not one");
    }
    return toBase64Url(p256.sign(new TextEncoder().encode(message), secret));
};
