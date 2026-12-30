// Checks what a machine running Intentic OS says about itself (`os attest <random bytes>`), on somebody else's computer.
//
// The answer is signed by the machine's security chip. It holds five of the chip's registers, and register 4 is worked out
// here from the release's kernel file, which has the hash of every other file of the system in it, and from the program that
// starts it. So a machine that passes runs exactly that release, was asked just now, and is the one that was enrolled.
//
// Runs wherever WebCrypto does: Node, Deno, a browser, a worker.

/** What `os attest` prints inside `{"Attested": ...}`. */
export interface Proof {
    key: string;
    statement: string;
    signature: string;
    registers: { number: number; holds: string }[];
}

/** What is kept about a machine from the first time it was seen, when somebody could vouch for it. */
export interface Enrolled {
    key: string;
    /** Registers 0, 2 and 7: the firmware, what cards brought with them, and Secure Boot's state and keys. */
    firmware: Record<string, string>;
}

export interface Ask {
    /** The random bytes sent to the machine, 16 to 64 of them, used once. */
    nonce: Uint8Array;
    /** What register 4 can hold under each release that is accepted (`startsOf`), and what to call it. */
    releases: Map<string, string>;
    /** Left out, the machine is a stranger: the answer then says what to keep, and proves nothing about the chip. */
    enrolled?: Enrolled;
}

export type Verdict = { good: true; release: string; machine: Enrolled; starts: number } | { good: false; why: string };

const encoder = new TextEncoder();
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(s.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
const unbase64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const joined = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};
const sha256 = async (b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** A register after these sums went into it one by one. */
const after = async (sums: Uint8Array[]): Promise<Uint8Array> => {
    let held: Uint8Array = new Uint8Array(32);
    for (const s of sums) {
        held = await sha256(joined(held, s));
    }
    return held;
};

/** The sum the firmware takes of a program: all of it but its check number and its signature. */
const programSum = async (program: Uint8Array): Promise<Uint8Array> => {
    const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
    const more = view.getUint32(60, true) + 24;
    if (program[more - 24] !== 0x50 || program[more - 23] !== 0x45) {
        throw new Error("this is not a kernel file");
    }
    const check = more + 64;
    const entry = more + (view.getUint16(more, true) === 0x20b ? 144 : 128);
    const signature = view.getUint32(entry + 4, true);
    return sha256(joined(program.subarray(0, check), program.subarray(check + 4, entry), program.subarray(entry + 8, program.length - signature)));
};

/**
 * What register 4 can hold, in hexadecimal, once this `kernel.efi` was started from the disk: by `shim`, the `shimx64.efi` of a
 * release, or, on a machine installed before there was one, by the firmware itself. An update is started by the shim of the
 * release before it, so where two releases have different ones, the starts of both are good.
 *
 * Firmwares differ in two things, and every one of these numbers stands for these two files alone. Not all of them write down
 * first that they start something. And shim has them sum up the kernel, which some refuse to do as for a signed program: then
 * it is the sum of the whole file (AMI's on an ASUS G731GV does both).
 */
export const startsOf = async (kernel: Uint8Array, shim?: Uint8Array): Promise<string[]> => {
    const line = await sha256(new Uint8Array(4));
    const said = await sha256(encoder.encode("Calling EFI Application from Boot Option"));
    const before = shim ? [await programSum(shim)] : [];
    const kernels = [await programSum(kernel), ...(shim ? [await sha256(joined(kernel))] : [])];
    const starts = [[said, line], [line]].flatMap((first) => kernels.map((last) => after([...first, ...before, last])));
    return (await Promise.all(starts)).map(hex);
};

/** Register 11 once the system closed its disk's key to everything that starts later. */
const closed = async (): Promise<string> => hex(await after([await sha256(encoder.encode("intentic: the data had its chance"))]));

interface Statement {
    nonce: Uint8Array;
    starts: number;
    registers: number[];
    sum: Uint8Array;
}

/** `TPMS_ATTEST` of a quote, as TPM 2.0 lays it out. */
const read = (b: Uint8Array): Statement => {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let at = 0;
    const number = (bytes: 1 | 2 | 4): number => {
        const v = bytes === 1 ? view.getUint8(at) : bytes === 2 ? view.getUint16(at) : view.getUint32(at);
        at += bytes;
        return v;
    };
    const sized = (): Uint8Array => {
        const size = number(2);
        if (at + size > b.length) {
            throw new RangeError("cut short");
        }
        at += size;
        return b.slice(at - size, at);
    };
    if (number(4) !== 0xff544347 || number(2) !== 0x8018) {
        throw new Error("not a statement about registers");
    }
    sized();
    const nonce = sized();
    at += 8;
    const starts = number(4);
    at += 4 + 1 + 8;
    if (number(4) !== 1 || number(2) !== 0x000b) {
        throw new Error("not about the SHA-256 registers alone");
    }
    const registers: number[] = [];
    const size = number(1);
    for (let i = 0; i < size; i++) {
        const bits = number(1);
        for (let j = 0; j < 8; j++) {
            if (bits & (1 << j)) {
                registers.push(i * 8 + j);
            }
        }
    }
    const sum = sized();
    if (at !== b.length) {
        throw new Error("more than a statement");
    }
    return { nonce, starts, registers, sum };
};

const no = (why: string): Verdict => ({ good: false, why });

export const checkMachine = async (proof: Proof, ask: Ask): Promise<Verdict> => {
    let said: Statement;
    const statement = unbase64(proof.statement);
    try {
        const point = unbase64(proof.key);
        // allow(crypto-primitives): the security chip (TPM) made this signature, and ECDSA P-256 is what such chips sign with (rule 7)
        const key = await crypto.subtle.importKey("raw", joined(Uint8Array.of(4), point), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unbase64(proof.signature), statement))) {
            return no("the signature is not the key's");
        }
        said = read(statement);
    } catch (e) {
        return no(`the answer cannot be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!same(said.nonce, ask.nonce)) {
        return no("this answers another question");
    }
    const held = new Map(proof.registers.map((r) => [r.number, r.holds.toLowerCase()]));
    if (said.registers.join(",") !== "0,2,4,7,11") {
        return no("the chip was asked for other registers");
    }
    if (!same(said.sum, await sha256(joined(...said.registers.map((n) => unhex(held.get(n) ?? "")))))) {
        return no("the registers are not the ones the chip signed");
    }
    const release = ask.releases.get(held.get(4) ?? "");
    if (release === undefined) {
        return no("it did not start an accepted release");
    }
    if (held.get(11) !== (await closed())) {
        return no("its start is not finished, or was not this system's");
    }
    const machine: Enrolled = { key: proof.key, firmware: Object.fromEntries([0, 2, 7].map((n) => [String(n), held.get(n) ?? ""])) };
    if (ask.enrolled) {
        if (ask.enrolled.key !== machine.key) {
            return no("this is another machine");
        }
        const changed = Object.keys(ask.enrolled.firmware).filter((n) => ask.enrolled?.firmware[n] !== machine.firmware[n]);
        if (changed.length > 0) {
            return no(`the firmware or its settings changed (register ${changed.join(", ")})`);
        }
    }
    return { good: true, release, machine, starts: said.starts };
};
