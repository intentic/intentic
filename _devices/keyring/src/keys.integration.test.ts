import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSealKeyPair, pqKeyFits, pqPublicKey } from "@intentic/sandbox-contract/keyring-seal";
import { loadKeys } from "./keys.js";

// keys.json from before post-quantum keys: its seal pair keeps its X25519 key, which every sandbox pinned, and gains its
// ML-KEM seed on the first read, written back so it is minted once.

const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("a keys file from before post-quantum keys gets its seal key's seed once, keeping the X25519 pair", async () => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-keyring-keys-"));
    dirs.push(dir);
    const path = join(dir, "keys.json");
    const minted = newSealKeyPair();
    const seal = { publicKey: minted.publicKey, privateKey: minted.privateKey };
    await writeFile(path, JSON.stringify({ v: 1, seal, sandboxes: {} }));
    const loaded = await loadKeys(path, dir);
    expect({ publicKey: loaded.seal.publicKey, privateKey: loaded.seal.privateKey }).toEqual(seal);
    expect(pqKeyFits(seal.publicKey, pqPublicKey(loaded.seal) ?? "")).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ seal: { pq: loaded.seal.pq } });
    expect(await loadKeys(path, dir)).toEqual(loaded);
});
