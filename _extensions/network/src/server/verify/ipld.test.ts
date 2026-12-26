import { readCar } from "./car.js";
import { CborLink, type CborValue, decodeCbor, encodeCbor } from "./cbor.js";
import { blockMatches, cidOf, cidString, DAG_CBOR, parseCid, parseCidString, RAW } from "./cid.js";
import { mstLookup } from "./mst.js";
import { buildMst, carOf, postRecord } from "./repo.testing.js";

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
});

describe(`CIDs`, () => {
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
    it(`refuses a block whose bytes do not hash to its CID, and a CAR over its bounds`, () => {
        const one = encodeCbor(postRecord(`one`));
        const cid = cidOf(DAG_CBOR, one);
        const tampered = encodeCbor(postRecord(`two`));
        expect(() => readCar(carOf(cid, [[cid, tampered]]))).toThrow(`does not hash`);
        expect(() => readCar(new Uint8Array(1024 * 1024 + 1))).toThrow(`larger than 1024 KB`);
    });
});

describe(`the Merkle Search Tree`, () => {
    const keys = Array.from({ length: 40 }, (_, index) => `app.bsky.feed.post/3k${String(index).padStart(4, `0`)}`);
    const value = (key: string): Uint8Array => cidOf(DAG_CBOR, encodeCbor(key));
    const blocks = new Map<string, Uint8Array>();
    const root = buildMst(new Map(keys.map((key) => [key, value(key)])), blocks);

    it(`finds every key's value, and proves a key that is not there absent`, () => {
        for (const key of keys) {
            expect(mstLookup(root, key, blocks)).toMatchObject({ kind: `found`, value: value(key), path: expect.arrayContaining([cidString(root)]) });
        }
        expect(mstLookup(root, `app.bsky.feed.post/3k0005x`, blocks)).toMatchObject({ kind: `absent` });
        expect(mstLookup(root, `app.bsky.feed.like/0`, blocks)).toMatchObject({ kind: `absent` });
        expect(mstLookup(root, `zzz`, blocks)).toMatchObject({ kind: `absent` });
    });
});
