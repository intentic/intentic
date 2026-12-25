import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { helloSigned } from "./hello-verify.js";

test("a Windows Hello signature counts only when the pinned key made it over that challenge", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const challenge = randomBytes(32).toString("base64url");
    const signature = sign("sha256", Buffer.from(challenge, "base64url"), privateKey).toString("base64");
    expect(helloSigned(spki, challenge, signature)).toBe(true);
    expect(helloSigned(spki, randomBytes(32).toString("base64url"), signature)).toBe(false);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    expect(helloSigned(other, challenge, signature)).toBe(false);
    expect(helloSigned("not-a-key", challenge, signature)).toBe(false);
});
