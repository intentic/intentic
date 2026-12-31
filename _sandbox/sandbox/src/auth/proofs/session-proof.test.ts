import {
    type DeviceKey,
    DeviceKeySchema,
    SESSION_PROOF_HEADER,
    sessionProofHeader,
    sessionProofMessage,
} from "@intentic/sandbox-contract/policy/session-proof";
import { createSessionProofs, presentedBy, SessionProofError } from "./session-proof.js";

const NOW = 1_700_000_000_000;

const device = async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const key: DeviceKey = DeviceKeySchema.parse(await crypto.subtle.exportKey("jwk", pair.publicKey));
    const proof = async (
        token: string,
        at = NOW,
        nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    ): Promise<string> => {
        const signature = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            pair.privateKey,
            new TextEncoder().encode(sessionProofMessage(token, at, nonce)),
        );
        return sessionProofHeader({ at, nonce, signature: Buffer.from(signature).toString("base64url") });
    };
    return { key, proof };
};

test("a proof the device just signed for this token is taken once, and stands again only for the same request's later gates", async () => {
    const { key, proof } = await device();
    const proofs = createSessionProofs(() => NOW);
    const sent = await proof("token");
    // A gate behind the first one asks before anything was taken: refused, so no route is opened by its own gate alone.
    expect(() => proofs.check(key, "token", { proof: sent, again: true })).toThrow(SessionProofError);
    proofs.check(key, "token", { proof: sent });
    proofs.check(key, "token", { proof: sent, again: true });
    proofs.check(key, "token", { proof: sent, again: true });
    expect(() => proofs.check(key, "token", { proof: sent })).toThrow(SessionProofError);
});

test("a proof is refused for another token, from another device, off the clock, or missing", async () => {
    const { key, proof } = await device();
    const thief = await device();
    const proofs = createSessionProofs(() => NOW);
    const sent = await proof("token");
    expect(() => proofs.check(key, "another", { proof: sent })).toThrow(SessionProofError);
    expect(() => proofs.check(thief.key, "token", { proof: sent })).toThrow(SessionProofError);
    const late = await proof("token", NOW - 91_000);
    const early = await proof("token", NOW + 91_000);
    for (const bad of [undefined, "", "1.2.3", late, early, `${sent}x`, await thief.proof("token")]) {
        expect(() => proofs.check(key, "token", { proof: bad })).toThrow(SessionProofError);
    }
    // What failed is not spent: the one good proof still opens.
    proofs.check(key, "token", { proof: sent });
});

test("a taken proof is forgotten only once its time is long past good", async () => {
    let clock = NOW;
    const { key, proof } = await device();
    const proofs = createSessionProofs(() => clock);
    const sent = await proof("token");
    proofs.check(key, "token", { proof: sent });
    clock = NOW + 80_000;
    expect(() => proofs.check(key, "token", { proof: sent })).toThrow("taken once");
    clock = NOW + 11 * 60_000;
    expect(() => proofs.check(key, "token", { proof: sent })).toThrow("just now");
    expect(() => proofs.check(key, "token", { proof: sent, again: true })).toThrow("taken once");
});

test("a proof taken by netd opens nothing here, and one taken here is told to it", async () => {
    const { key, proof } = await device();
    const proofs = createSessionProofs(() => NOW);
    const heard: string[] = [];
    const stop = proofs.onTaken((nonce) => heard.push(nonce));
    const [theirs, ours, later] = [
        await proof("token", NOW, "a".repeat(22)),
        await proof("token", NOW, "b".repeat(22)),
        await proof("token", NOW, "c".repeat(22)),
    ];
    proofs.takenElsewhere("a".repeat(22));
    expect(() => proofs.check(key, "token", { proof: theirs })).toThrow(SessionProofError);
    proofs.check(key, "token", { proof: ours });
    proofs.check(key, "token", { proof: ours, again: true });
    stop();
    proofs.check(key, "token", { proof: later });
    expect(heard).toEqual(["b".repeat(22)]);
});

test("a key that is no point on the curve signs nothing", async () => {
    const { proof } = await device();
    const nowhere: DeviceKey = { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "A".repeat(43) };
    const sent = await proof("token");
    expect(() => createSessionProofs(() => NOW).check(nowhere, "token", { proof: sent })).toThrow(SessionProofError);
});

test("what a request brings is read off its headers, a stranger's listener through the lan door included", () => {
    const headers = new Headers({ [SESSION_PROOF_HEADER]: "p", "x-intentic-listener": "loopback" });
    expect(presentedBy((name) => headers.get(name) ?? undefined)).toEqual({ listener: "loopback", proof: "p" });
    headers.set("x-intentic-lan-door", "1");
    expect(presentedBy((name) => headers.get(name) ?? undefined)).toEqual({ listener: undefined, proof: "p" });
});
