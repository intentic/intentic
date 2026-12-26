import {
    S2sFingerprintSchema,
    S2sFingerprintV2Schema,
    S2sPublicKeysSchema,
    S2sPublicKeysV2Schema,
    S2sRecoveryFingerprintSchema,
    S2sRecoveryFingerprintV2Schema,
} from "../../schemas/s2s-identity.js";
import { fingerprintOf, generateKeySet, keySetFromSeeds, recoveryFingerprintOf, recoveryKeyFromSecret } from "./keys.js";
import { keySetFor, keySetV1For, recoveryKeyFor, recoveryKeyV1For } from "./s2s.testing.js";

const set = keySetFor(`ops`);
const other = keySetFor(`other`);
const recovery = recoveryKeyFor(`ops`);

describe("an s2s/2 key set", () => {
    it("is an hsig/1 key and an hkem/1 key, derived again, whole, from their two seeds alone", () => {
        expect(set.v).toBe(2);
        expect(S2sPublicKeysV2Schema.parse(set.public)).toEqual(set.public);
        expect(keySetFromSeeds({ ...set.secret })).toEqual(set);
        expect(generateKeySet().fingerprint).not.toBe(generateKeySet().fingerprint);
    });

    it("refuses a seed of the wrong length", () => {
        expect(() => keySetFromSeeds({ ...set.secret, hkem: set.secret.hsig })).toThrow(`s2s key set: the hkem/1 seed is not 96 bytes of base64url`);
        expect(() => keySetFromSeeds({ ...set.secret, hsig: set.secret.hkem })).toThrow(`s2s key set: the hsig/1 seed is not 64 bytes of base64url`);
    });
});

describe("an s2s/1 key set, still read", () => {
    it("derives from its four seeds to its four keys and an isk1: fingerprint", () => {
        const old = keySetV1For(`ops`);
        expect(old.v).toBe(1);
        expect(S2sPublicKeysSchema.parse(old.public)).toEqual(old.public);
        expect(S2sFingerprintSchema.safeParse(old.fingerprint).success).toBe(true);
        expect(old.fingerprint.startsWith(`isk1:`)).toBe(true);
        expect(keySetFromSeeds({ ...old.secret })).toEqual(old);
    });

    it("refuses a seed of the wrong length", () => {
        const old = keySetV1For(`ops`);
        expect(() => keySetFromSeeds({ ...old.secret, mlkem768: old.secret.x25519 })).toThrow(`s2s key set: the mlkem768 seed is not 64 bytes of base64url`);
    });
});

describe("a fingerprint", () => {
    it("is over both public keys, whatever order they were listed in", () => {
        expect(S2sFingerprintV2Schema.safeParse(set.fingerprint).success).toBe(true);
        expect(fingerprintOf({ hkem: set.public.hkem, hsig: set.public.hsig })).toBe(set.fingerprint);
        expect(fingerprintOf({ ...set.public, hsig: other.public.hsig })).not.toBe(set.fingerprint);
        expect(fingerprintOf({ ...set.public, hkem: other.public.hkem })).not.toBe(set.fingerprint);
    });
});

describe("a recovery key", () => {
    it("comes back whole from its pasted secret, whitespace forgiven, under an isr2: fingerprint", () => {
        expect(recoveryKeyFromSecret(`  ${recovery.secret}\n`)).toEqual(recovery);
        expect(S2sRecoveryFingerprintV2Schema.safeParse(recovery.fingerprint).success).toBe(true);
        expect(recovery.fingerprint.startsWith(`isr2:`)).toBe(true);
        expect(recoveryFingerprintOf(recovery.public)).toBe(recovery.fingerprint);
    });

    it("refuses a secret without its prefix, cut short, or carrying a stray character", () => {
        const { secret } = recovery;
        expect(recoveryKeyFromSecret(secret.slice(`isrs2.`.length))).toBeUndefined();
        expect(recoveryKeyFromSecret(secret.slice(0, -4))).toBeUndefined();
        expect(recoveryKeyFromSecret(`${secret.slice(0, 10)}+${secret.slice(11)}`)).toBeUndefined();
        expect(recoveryKeyFromSecret(`isrs1.${secret.slice(`isrs2.`.length)}`)).toBeUndefined();
    });

    it("kept from s2s/1 (isrs1.) still reads, as the isr1: key it always was", () => {
        const old = recoveryKeyV1For(`ops`);
        expect(old.secret.startsWith(`isrs1.`)).toBe(true);
        expect(recoveryKeyFromSecret(old.secret)).toEqual(old);
        expect(S2sRecoveryFingerprintSchema.safeParse(old.fingerprint).success).toBe(true);
        expect(old.fingerprint.startsWith(`isr1:`)).toBe(true);
        expect(recoveryFingerprintOf(old.public)).toBe(old.fingerprint);
    });
});
