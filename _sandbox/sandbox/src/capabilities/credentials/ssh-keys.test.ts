import { generateSshKey, keyComment, publicKeyOf } from "./ssh-keys.js";

// What a pasted key reads as; ssh-keys.integration.test.ts has the real ssh-keygen read the ones made here.

test("reads the public line back off a private key, as pasted from any editor", () => {
    const pair = generateSshKey("intentic-box");
    expect(publicKeyOf(pair.privateKey)).toBe(pair.publicKey);
    // Windows line endings and stray indentation, the way keys arrive in a form.
    expect(publicKeyOf(`  ${pair.privateKey.replaceAll("\n", "\r\n    ")}`)).toBe(pair.publicKey);
});

test("reads no public line off anything that is not an OpenSSH private key", () => {
    const pair = generateSshKey("c");
    expect(publicKeyOf("__intentic_vaulted__")).toBeUndefined();
    expect(publicKeyOf("")).toBeUndefined();
    expect(publicKeyOf("-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIA==\n-----END PRIVATE KEY-----\n")).toBeUndefined();
    expect(publicKeyOf("-----BEGIN OPENSSH PRIVATE KEY-----\nbm90IGEga2V5\n-----END OPENSSH PRIVATE KEY-----\n")).toBeUndefined();
    // Cut off inside the header: the reader stops at the end rather than reading past it.
    const lines = pair.privateKey.split("\n");
    expect(publicKeyOf([lines[0], lines[1]?.slice(0, 40), lines.at(-2)].join("\n"))).toBeUndefined();
});

test("names the sandbox in the comment, in characters that cannot break out of a quoted shell word", () => {
    expect(keyComment("")).toBe("intentic");
    expect(keyComment("   ")).toBe("intentic");
    expect(keyComment("prod")).toBe("intentic-prod");
    expect(keyComment("ops.team_1")).toBe("intentic-ops.team_1");
    expect(keyComment("Ada's box")).toBe("intentic-Ada-s-box");
    expect(keyComment("'; rm -rf ~ #")).toBe("intentic-rm-rf");
});
