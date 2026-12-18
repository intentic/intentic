import { createHash } from "node:crypto";
import { network } from "@intentic/site-content/network";
import {
    authorIdOf,
    base32,
    bodyHashOf,
    canonical,
    coverageOf,
    cutoffCells,
    keyIdOf,
    likeWeights,
    onceKeyOf,
    percent,
    sizeText,
} from "./network-figures";

describe("the protocol's encodings", () => {
    it("sorts keys at every depth and writes no whitespace", () => {
        expect(canonical({ b: 1, a: { d: [1, "x"], c: null } })).toBe('{"a":{"c":null,"d":[1,"x"]},"b":1}');
    });

    it("writes RFC 4648 base32 in lowercase, unpadded", () => {
        expect(base32(new TextEncoder().encode("foobar"))).toBe("mzxw6ytboi");
        expect(base32(new TextEncoder().encode("f"))).toBe("my");
    });

    it("names keys and authors by a prefix and 52 base32 characters", () => {
        expect(keyIdOf("Ada's sandbox")).toMatch(/^ik[a-z2-7]{52}$/u);
        expect(authorIdOf("Ada")).toMatch(/^ia[a-z2-7]{52}$/u);
        expect(authorIdOf("Ada")).not.toBe(authorIdOf("Ben"));
    });

    it("hashes the record the envelope shows into its head's body", () => {
        const record = network.envelope.record.fields;
        expect(bodyHashOf(record)).toBe(`${createHash("sha256").update(canonical(record)).digest("hex").slice(0, 8)}…`);
    });
});

describe("what the figures measure", () => {
    it("weighs a like against its post-quantum signature", () => {
        const rows = likeWeights(network.envelope.weigh);
        const signature = rows.find((row) => row.part === "signature");
        expect(signature?.bytes).toBe(4691);
        expect(signature?.share).toBe(1);
        for (const row of rows.filter((entry) => entry.part === "carried")) {
            expect(row.bytes).toBeGreaterThan(100);
            expect(row.share).toBeLessThan(0.1);
        }
        expect(sizeText(4691)).toBe("4.7 KB");
        expect(sizeText(167)).toBe("167 B");
    });

    it("keeps what a removed key signed up to its bound and voids the rest", () => {
        const cells = cutoffCells(network.identity.cutoff.upTo, network.identity.cutoff.signed);
        expect(cells.filter((cell) => cell === "kept")).toHaveLength(17);
        expect(cells.slice(17)).toEqual(["void", "void", "void"]);
    });

    it("fills every gap from another holder and ranks the fullest first", () => {
        const coverage = coverageOf(network.counts);
        expect(coverage.holders.map((holder) => holder.held)).toEqual([12, 10, 8]);
        expect(coverage.merged.every((cell) => cell !== "gap")).toBe(true);
        expect(coverage.merged[2]).toBe("husk");
        expect(coverage.ranked.map((holder) => holder.name)).toEqual(["Shelter", "Registry A", "Registry B"]);
        expect(coverage.ranked.map((holder) => percent(holder.ratio))).toEqual(["100%", "83%", "67%"]);
    });

    it("lands a second like on the first: the key comes from the target alone", () => {
        const key = onceKeyOf(network.relations.once.target);
        expect(key).toMatch(/^LikeAction\/[0-9a-f]{32}$/u);
        expect(onceKeyOf(network.relations.once.target)).toBe(key);
        expect(onceKeyOf(`${network.relations.once.target}x`)).not.toBe(key);
    });
});
