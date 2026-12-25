import type { AuditRecord } from "@intentic/sandbox-contract/schemas/audit";
import { canonicalJson, checkChain, GENESIS_HASH, sealRecord } from "./audit-chain.js";

const chain = (count: number, start = GENESIS_HASH): AuditRecord[] => {
    const records: AuditRecord[] = [];
    let previous = start;
    for (let index = 0; index < count; index += 1) {
        const record = sealRecord({
            v: 1,
            id: `r${index}`,
            at: 1000 + index,
            actor: { kind: "member", email: "a@example.com", role: "owner" },
            action: "settings.change",
            details: { changed: [{ key: "chatPages", from: true, to: false }] },
            prevHash: previous,
        });
        records.push(record);
        previous = record.hash;
    }
    return records;
};

const text = (records: readonly AuditRecord[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join("");

test("canonical JSON sorts keys at every depth, so field order never changes a hash", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: "x" } })).toBe('{"a":{"c":"x","d":[2,{"e":0,"f":1}]},"b":1}');
});

test("a record removed from the middle breaks the link of the one after it", () => {
    const records = chain(4);
    const result = checkChain([{ name: "2026-10.jsonl", text: text([records[0], records[2], records[3]].flatMap((record) => record ?? [])) }], GENESIS_HASH);
    expect(result.broken).toEqual({ segment: "2026-10.jsonl", line: 2, id: "r2", at: 1002, reason: "chain-break" });
});

test("a fragment is a torn write at the end of the newest segment, and unreadable in a closed one", () => {
    const [first, second] = chain(2).map((record) => JSON.stringify(record));
    const segments = (closed: string, newest: string) => [
        { name: "2026-09.jsonl", text: closed },
        { name: "2026-10.jsonl", text: newest },
    ];
    expect(checkChain(segments(`${first}\n`, `${second}\n{"v":1,"id":"half`), GENESIS_HASH)).toMatchObject({ checked: 2, broken: undefined, torn: true });
    expect(checkChain(segments(`${first}\n{"v":1,"id":"half`, `${second}\n`), GENESIS_HASH)).toMatchObject({ checked: 1, broken: { segment: "2026-09.jsonl", line: 2, reason: "unreadable" } });
});

test("a line that is not a record is unreadable, not skipped", () => {
    const records = chain(2);
    const result = checkChain([{ name: "2026-10.jsonl", text: `${JSON.stringify(records[0])}\nnot json\n${JSON.stringify(records[1])}\n` }], GENESIS_HASH);
    expect(result.broken).toEqual({ segment: "2026-10.jsonl", line: 2, reason: "unreadable", id: undefined, at: undefined });
});
