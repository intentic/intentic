import { readCar } from "./car.js";
import { CborLink, type CborValue, decodeCbor, encodeCbor } from "./cbor.js";
import { blockMatches, cidOf, cidString, DAG_CBOR, parseCid, parseCidString, RAW } from "./cid.js";
import bsky from "./fixtures/bsky-app-post.json" with { type: "json" };
import { mstLookup } from "./mst.js";
import { buildMst, carOf, layerOf, postRecord } from "./repo.testing.js";

const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text.replaceAll(` `, ``), `hex`));

describe(`DAG-CBOR`, () => {
    it(`round-trips every kind of value to the same canonical bytes`, () => {
        const link = new CborLink(cidOf(DAG_CBOR, new Uint8Array([1, 2, 3])));
        const value: CborValue = new Map<string, CborValue>([
            [`text`, `zażółć 🦋`],
            [`a`, 1],
            [`neg`, -1000],
            [`big`, 2n ** 60n],
            [`small`, -(2n ** 60n)],
            [`edge`, -(2n ** 53n)],
            [`safe`, Number.MIN_SAFE_INTEGER],
            [`float`, 1.5],
            [`list`, [null, true, false, 23, 24, 255, 256, 65535, 65536, 4294967296]],
            [`bytes`, new Uint8Array([0, 255])],
            [`link`, link],
            [`nested`, new Map<string, CborValue>([[`bb`, 2], [`c`, 3]])],
        ]);
        const bytes = encodeCbor(value);
        const decoded = decodeCbor(bytes);
        expect(decoded).toEqual(value);
        expect(encodeCbor(decoded)).toEqual(bytes);
    });

    it(`writes map keys by encoded length, then bytes, and integers in their shortest head`, () => {
        const value = new Map<string, CborValue>([[`bb`, 1], [`c`, 24], [`a`, 256]]);
        expect(Buffer.from(encodeCbor(value)).toString(`hex`)).toBe(`a3` + `6161` + `190100` + `6163` + `1818` + `626262` + `01`);
    });

    it(`refuses what DAG-CBOR forbids`, () => {
        const cases: [string, string][] = [
            [`9f01ff`, `indefinite`],
            [`1805`, `shortest`],
            [`a2616201616102`, `canonical order`],
            [`a2616101616102`, `repeated`],
            [`fa3fc00000`, `float64`],
            [`f7`, `undefined`],
            [`fb7ff8000000000000`, `NaN`],
            [`c001`, `tag 42`],
            [`a10101`, `keys are text`],
            [`0101`, `left after`],
            [`62c328`, `UTF-8`],
            [`d82a420102`, `0x00`],
            [`5a00010000`, `past the end`],
        ];
        for (const [bytes, message] of cases) {
            expect(() => decodeCbor(hex(bytes))).toThrow(message);
        }
    });

    it(`decodes and re-encodes every block of a real PDS's CAR to the same bytes`, () => {
        const car = readCar(new Uint8Array(Buffer.from(bsky.car, `base64`)));
        expect(car.blocks.size).toBeGreaterThan(2);
        for (const block of car.blocks.values()) {
            expect(encodeCbor(decodeCbor(block))).toEqual(block);
        }
    });
});

describe(`CIDs`, () => {
    it(`parses a real record CID and writes it back`, () => {
        const bytes = parseCidString(bsky.cid);
        expect(parseCid(bytes).codec).toBe(DAG_CBOR);
        expect(cidString(bytes)).toBe(bsky.cid);
    });

    it(`checks a block against its CID, and refuses other versions, codecs and hashes`, () => {
        const block = new Uint8Array([9, 9, 9]);
        expect(blockMatches(cidOf(RAW, block), block)).toBe(true);
        expect(blockMatches(cidOf(RAW, block), new Uint8Array([9, 9]))).toBe(false);
        expect(() => parseCid(hex(`1220${`00`.repeat(32)}`))).toThrow(`CIDv0`);
        expect(() => parseCid(hex(`0170 1220${`00`.repeat(32)}`))).toThrow(`codec`);
        expect(() => parseCid(hex(`0171 1314${`00`.repeat(20)}`))).toThrow(`SHA-256`);
        expect(() => parseCidString(`Bafy`)).toThrow(`base32`);
    });
});

describe(`CAR files`, () => {
    it(`reads the root and blocks, each checked`, () => {
        const one = encodeCbor(postRecord(`one`));
        const cid = cidOf(DAG_CBOR, one);
        const car = readCar(carOf(cid, [[cid, one]]));
        expect(car.roots).toEqual([cid]);
        expect(car.blocks.get(cidString(cid))).toEqual(one);
    });

    it(`refuses a block whose bytes do not hash to its CID, and a CAR over its bounds`, () => {
        const one = encodeCbor(postRecord(`one`));
        const cid = cidOf(DAG_CBOR, one);
        const tampered = encodeCbor(postRecord(`two`));
        expect(() => readCar(carOf(cid, [[cid, tampered]]))).toThrow(`does not hash`);
        expect(() => readCar(new Uint8Array(1024 * 1024 + 1))).toThrow(`larger than 1024 KB`);
        const many = Array.from({ length: 3 }, (_, index) => {
            const bytes = encodeCbor(index);
            return [cidOf(DAG_CBOR, bytes), bytes] as const;
        });
        expect(() => readCar(carOf(cid, many), { bytes: 1024 * 1024, blocks: 2 })).toThrow(`more than 2 blocks`);
    });
});

describe(`the Merkle Search Tree`, () => {
    const keys = Array.from({ length: 40 }, (_, index) => `app.bsky.feed.post/3k${String(index).padStart(4, `0`)}`);
    const value = (key: string): Uint8Array => cidOf(DAG_CBOR, encodeCbor(key));
    const blocks = new Map<string, Uint8Array>();
    const root = buildMst(new Map(keys.map((key) => [key, value(key)])), blocks);

    it(`spans more than one layer in this fixture`, () => {
        expect(new Set(keys.map(layerOf)).size).toBeGreaterThan(1);
        expect(blocks.size).toBeGreaterThan(1);
    });

    it(`finds every key's value, and proves a key that is not there absent`, () => {
        for (const key of keys) {
            expect(mstLookup(root, key, blocks)).toMatchObject({ kind: `found`, value: value(key), path: expect.arrayContaining([cidString(root)]) });
        }
        expect(mstLookup(root, `app.bsky.feed.post/3k0005x`, blocks)).toMatchObject({ kind: `absent` });
        expect(mstLookup(root, `app.bsky.feed.like/0`, blocks)).toMatchObject({ kind: `absent` });
        expect(mstLookup(root, `zzz`, blocks)).toMatchObject({ kind: `absent` });
    });

    it(`says the proof is incomplete when a block on the path is missing`, () => {
        const deep = keys.find((key) => layerOf(key) === 0) ?? ``;
        const onlyRoot = new Map([[cidString(root), blocks.get(cidString(root)) ?? new Uint8Array()]]);
        expect(mstLookup(root, deep, onlyRoot).kind).toBe(`missing-block`);
    });

    it(`finds a real record in the real PDS's proof`, () => {
        const car = readCar(new Uint8Array(Buffer.from(bsky.car, `base64`)));
        const commit = decodeCbor(car.blocks.get(cidString(car.roots[0] ?? new Uint8Array())) ?? new Uint8Array());
        const data = commit instanceof Map ? commit.get(`data`) : undefined;
        expect(data).toBeInstanceOf(CborLink);
        const found = mstLookup(data instanceof CborLink ? data.bytes : new Uint8Array(), `app.bsky.feed.post/${bsky.uri.split(`/`).at(-1)}`, car.blocks);
        expect(found).toMatchObject({ kind: `found`, value: parseCidString(bsky.cid) });
    });
});
