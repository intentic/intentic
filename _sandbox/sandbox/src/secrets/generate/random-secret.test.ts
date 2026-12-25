import { randomSecret } from "./random-secret.js";

// Each spelling carries the bytes asked for: 256 bits is 43 characters of base64url, and of letters and digits too.
test.each([
    ["hex", 32, /^[0-9a-f]{64}$/u],
    ["base64url", 32, /^[A-Za-z0-9_-]{43}$/u],
    ["alnum", 32, /^[A-Za-z0-9]{43}$/u],
    ["alnum", 16, /^[A-Za-z0-9]{22}$/u],
] as const)("%s of %i bytes is spelled as asked, at full strength, and never twice the same", (format, bytes, spelling) => {
    const values = Array.from({ length: 50 }, () => randomSecret(bytes, format));
    expect(values.filter((value) => !spelling.test(value))).toEqual([]);
    expect(new Set(values).size).toBe(values.length);
});
