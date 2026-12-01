import { HSIG_ROOT_PUBLIC_BYTES, HSIG_ROOT_SUITE } from "@intentic/sandbox-contract/crypto";
import {
    DESKTOP_UPDATE_DOMAIN,
    desktopUpdateMessage,
    parsePqPublicKey,
    parsePqSumsSignature,
    pqKeyId,
    PQ_SUMS_SIGNATURE,
    RELEASE_SUMS_DOMAIN,
    releaseSumsMessage,
} from "./release-pq-signature.js";

// The formats of the release's post-quantum signatures (release-pq-signature.ts). Signing and verifying them is in
// release-verify.integration.test.ts, which can afford SLH-DSA's seconds.

// The bytes each signature covers, spelled out: the release script signs these, and the desktop app's src/update/pq.rs
// rebuilds the second one in Rust and pins the same literal, so the two can only drift apart by failing a test.
test("signs the version and the sums, or the version, platform and installer digest", () => {
    expect(Buffer.from(releaseSumsMessage("1.400.0", new Uint8Array(Buffer.from("abc  ./x\n")))).toString()).toBe("1.400.0\nabc  ./x\n");
    expect(Buffer.from(desktopUpdateMessage("1.400.0", "windows-x86_64", "ab".repeat(32))).toString()).toBe(
        `1.400.0\nwindows-x86_64\n${"ab".repeat(32)}\n`,
    );
});

// The desktop app's src/update/pq.rs spells the domain as a literal of its own; a rename here would split them.
test("names the desktop installer signatures' domain as the app checks it", () => {
    expect(DESKTOP_UPDATE_DOMAIN).toBe("intentic-desktop-update");
    expect(RELEASE_SUMS_DOMAIN).toBe("intentic-release-sums");
});

test("names a key by the first 16 hex digits of its SHA-256", () => {
    // SHA-256 of 96 zero bytes.
    expect(pqKeyId(new Uint8Array(HSIG_ROOT_PUBLIC_BYTES))).toBe("2ea9ab9198d16380");
});

test("reads a key only as 96 bytes of base64url", () => {
    const zeros = Buffer.alloc(HSIG_ROOT_PUBLIC_BYTES).toString("base64url");
    expect(parsePqPublicKey(zeros).keyId).toBe("2ea9ab9198d16380");
    expect(() => parsePqPublicKey(Buffer.alloc(95).toString("base64url"))).toThrow(
        `the post-quantum release key is 95 bytes, not an ${HSIG_ROOT_SUITE} key`,
    );
    expect(() => parsePqPublicKey(`${zeros.slice(1)}=`)).toThrow("the post-quantum release key is not base64url");
});

test("reads SHA256SUMS.slh.sig, and says what a file that is not one lacks", () => {
    const written = { suite: HSIG_ROOT_SUITE, domain: RELEASE_SUMS_DOMAIN, keyId: "0123456789abcdef", version: "1.400.0", sig: "AAAA" } as const;
    expect(parsePqSumsSignature(JSON.stringify(written))).toEqual(written);
    expect(parsePqSumsSignature(JSON.stringify({ ...written, added: "later" }))).toEqual(written);
    expect(() => parsePqSumsSignature("not json")).toThrow(`${PQ_SUMS_SIGNATURE} is not an ${HSIG_ROOT_SUITE} signature over the sums`);
    expect(() => parsePqSumsSignature(JSON.stringify({ ...written, suite: "hsig/1" }))).toThrow("suite");
    expect(() => parsePqSumsSignature(JSON.stringify({ ...written, domain: "intentic-desktop-update" }))).toThrow("domain");
    expect(() => parsePqSumsSignature(JSON.stringify({ ...written, sig: "" }))).toThrow("sig");
});
