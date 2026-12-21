import { KeyringCaptureOutcomeSchema, KeyringRefusalCodeSchema, KeyringSecretNameSchema } from "./keyring.js";
import {
    KEYRING_NATIVE_BROWSER_STATUS,
    KeyringNativeNameSchema,
    KeyringNativeOutcomeSchema,
    KeyringNativeRefusalCodeSchema,
    KeyringNativeRequestSchema,
    type KeyringNativeResponse,
    KeyringNativeResponseSchema,
} from "./keyring-native.js";

// keyring-native.ts spells three of keyring.ts's schemas again so the browser extension's bundle never reaches keyring.ts
// (and the zod namespace it imports); these hold the two spellings equal.

test("the extension's copies of keyring.ts's names, refusals and outcomes are the same", () => {
    expect(KeyringNativeRefusalCodeSchema.options).toEqual(KeyringRefusalCodeSchema.options);
    expect(KeyringNativeOutcomeSchema.options).toEqual(KeyringCaptureOutcomeSchema.options);
    for (const name of ["GITHUB_COM", "_1PASSWORD", "a", "1BAD", "has-dash", "", "__proto__", "constructor", "prototype"]) {
        expect(KeyringNativeNameSchema.safeParse(name).success).toBe(KeyringSecretNameSchema.safeParse(name).success);
    }
});

test("a secret's name is never one Object.prototype already has, since it keys the vault's plain objects", () => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype"]) {
        expect(KeyringSecretNameSchema.safeParse(name).success).toBe(false);
    }
    expect(KeyringSecretNameSchema.safeParse("CONSTRUCTOR").success).toBe(true);
    expect(KeyringSecretNameSchema.safeParse("_proto").success).toBe(true);
});

// A host from before the browser's status (keyring 1.444) reads a hello strictly: the fields below are new, optional,
// and still the only ones a hello may add, so a host now takes the old hello and the new one, and nothing else.
test("a hello parses with or without the browser's status, and with nothing more", () => {
    const plain = { type: "hello", id: "1", browser: "Brave" } as const;
    expect(KeyringNativeRequestSchema.safeParse(plain).success).toBe(true);
    const status = { ...plain, capturing: false, off: true, extension: "1.465.0" };
    expect(KeyringNativeRequestSchema.parse(status)).toEqual(status);
    expect(KeyringNativeRequestSchema.safeParse({ ...plain, profile: "Default" }).success).toBe(false);
});

test("a hello's answer keeps the features a host lists, and an answer without them still reads", () => {
    const answer = { type: "hello", id: "1", ok: true, setUp: true, locked: false, remember: true, version: "1.466.0" } as const;
    expect(KeyringNativeResponseSchema.parse(answer)).toEqual(answer);
    const listed = { ...answer, features: [KEYRING_NATIVE_BROWSER_STATUS] };
    expect(KeyringNativeResponseSchema.parse(listed)).toEqual(listed);
    const refused: KeyringNativeResponse = { type: "hello", id: "1", ok: false, code: "no-keyring", refusal: "Passwords is not running.", features: [KEYRING_NATIVE_BROWSER_STATUS] };
    expect(KeyringNativeResponseSchema.parse(refused)).toEqual(refused);
});
