import { createHash } from "node:crypto";

// One part of a whole test run: SUITES_SHARD=2/3 is the second of three, each on its own runner (verify.yml's lanes).
export type Shard = { readonly index: number; readonly count: number };

const SPELLED = /^([1-9]\d*)\/([1-9]\d*)$/u;

// Unset or empty is the whole run. Anything else that is not a part of a whole throws: a shard misread as "everything"
// would only be slow, but one misread as some other part would leave tests that no runner ever ran.
export const shardOf = (raw: string | undefined): Shard | undefined => {
    if (raw === undefined || raw === "") {
        return undefined;
    }
    const [, index, count] = (SPELLED.exec(raw) ?? []).map(Number);
    if (index === undefined || count === undefined || index > count) {
        throw new Error(`SUITES_SHARD is "${raw}", not a part of a whole such as 2/3`);
    }
    return { index, count };
};

// By the path alone. Bun's own `--shard` balances on the timings it is handed, and two runners holding different
// timings then cut the files differently: a file neither of them takes runs nowhere and nothing says so. A path's hash
// is the same on every runner, and keeps a file in its part when others come and go, so what a lane remembers about it
// (its timings, a quarantined test) stays where the file runs.
export const inShard = (path: string, { index, count }: Shard): boolean =>
    createHash("sha256").update(path).digest().readUInt32BE(0) % count === index - 1;
