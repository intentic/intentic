import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Ask, checkMachine, type Proof, startsOf } from "./machine.mjs";

const sha = (...b: Uint8Array[]): Buffer => {
    const h = createHash("sha256");
    for (const x of b) {
        h.update(x);
    }
    return h.digest();
};
const u16 = (n: number): Buffer => Buffer.from([n >> 8, n & 255]);
const sized = (b: Uint8Array): Buffer => Buffer.concat([u16(b.length), b]);
const started = sha(randomBytes(4)).toString("hex");
const closed = sha(Buffer.alloc(32), sha(Buffer.from("intentic: the data had its chance"))).toString("hex");

/** A security chip made of nothing but this file, which says what it is told. */
const chip = (holds: Record<number, string> = {}, pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" })) => {
    const registers = [0, 2, 4, 7, 11].map((number) => ({
        number,
        holds: holds[number] ?? { 4: started, 11: closed }[number] ?? sha(Buffer.from([number])).toString("hex"),
    }));
    const jwk = pair.publicKey.export({ format: "jwk" });
    const key = Buffer.concat([Buffer.from(jwk.x ?? "", "base64url"), Buffer.from(jwk.y ?? "", "base64url")]).toString("base64");
    return (nonce: Uint8Array, kind = 0x8018): Proof => {
        const statement = Buffer.concat([
            Buffer.from("ff544347", "hex"),
            u16(kind),
            sized(randomBytes(34)),
            sized(nonce),
            Buffer.alloc(8),
            Buffer.from([0, 0, 0, 7]),
            Buffer.alloc(4 + 1 + 8),
            Buffer.from([0, 0, 0, 1]),
            u16(0x000b),
            Buffer.from([3, 0b10010101, 0b1000, 0]),
            sized(sha(...registers.map((r) => Buffer.from(r.holds, "hex")))),
        ]);
        return {
            key,
            registers: structuredClone(registers),
            signature: sign("sha256", statement, { key: pair.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64"),
            statement: statement.toString("base64"),
        };
    };
};
const ask = (more: Partial<Ask> = {}): Ask => ({ nonce: randomBytes(32), releases: new Map([[started, "2026.12.1.0"]]), ...more });
const refused = async (proof: Proof, to: Ask, why: RegExp): Promise<void> => {
    const v = await checkMachine(proof, to);
    assert.ok(!v.good);
    assert.match(v.why, why);
};

test("a machine that runs an accepted release passes, and again as itself", async () => {
    const machine = chip();
    const first = ask();
    const seen = await checkMachine(machine(first.nonce), first);
    assert.ok(seen.good);
    assert.equal(seen.release, "2026.12.1.0");
    assert.equal(seen.starts, 7);
    const later = ask({ enrolled: seen.machine });
    assert.ok((await checkMachine(machine(later.nonce), later)).good);
    await refused(chip()(later.nonce), later, /another machine/);
});

test("nothing else passes", async () => {
    const a = ask();
    const machine = chip();
    await refused(machine(randomBytes(32)), a, /another question/);
    await refused(machine(a.nonce, 0x8017), a, /not a statement/);
    await refused(chip({ 4: sha(Buffer.from("another kernel")).toString("hex") })(a.nonce), a, /accepted release/);
    await refused(chip({ 11: "00".repeat(32) })(a.nonce), a, /not finished/);
    const lying = machine(a.nonce);
    lying.registers[1]!.holds = "11".repeat(32);
    await refused(lying, a, /not the ones the chip signed/);
    const forged = machine(a.nonce);
    forged.signature = machine(a.nonce).signature;
    await refused(forged, a, /signature/);
    await refused({ ...machine(a.nonce), statement: "AAAA" }, a, /signature|cannot be read/);
});

test("a change of firmware is noticed", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const first = ask();
    const seen = await checkMachine(chip({}, pair)(first.nonce), first);
    assert.ok(seen.good);
    const later = ask({ enrolled: seen.machine });
    await refused(chip({ 7: "22".repeat(32) }, pair)(later.nonce), later, /register 7/);
});

test("what a real chip said is understood", { skip: !process.env["PROOF"] }, async () => {
    // PROOF is a folder with a machine's answer, the bytes it was asked with, its kernel and its shim: ../test/system.py leaves one.
    const from = process.env["PROOF"] ?? "";
    const { Attested } = JSON.parse(readFileSync(`${from}/proof.json`, "utf8")) as { Attested: Proof };
    const nonce = Buffer.from(readFileSync(`${from}/nonce`, "utf8").trim(), "hex");
    const kernel = readFileSync(`${from}/kernel.efi`);
    const byShim = await startsOf(kernel, readFileSync(`${from}/shimx64.efi`));
    const alone = await startsOf(kernel);
    assert.equal(new Set([...byShim, ...alone]).size, 6);
    await refused(Attested, { nonce, releases: new Map(alone.map((start) => [start, "this one"])) }, /accepted release/);
    const seen = await checkMachine(Attested, { nonce, releases: new Map(byShim.map((start) => [start, "this one"])) });
    assert.deepEqual(seen.good ? seen.release : seen.why, "this one");
});
