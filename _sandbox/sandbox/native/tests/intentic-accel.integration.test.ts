import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readlink, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSI, cleanToolText } from "../../../output-cleaners/src/cleaners.mjs";
import { detectorCandidates } from "../../../privacy-detect/src/detect.js";
import { builtInLexicon } from "../../../privacy-detect/src/lexicon.js";
import { PERSONAL_DATA_CLASSES, type PersonalDataClass } from "@intentic/sandbox-contract/schemas/privacy";
import { requires } from "@intentic/testing/requires";
import { findAddresses } from "../../../privacy-detect/src/address.js";
import { findEmails, findPhones } from "../../../privacy-detect/src/contact.js";
import { findBankAccounts, findPaymentCards, findIdentityDocuments, findNip, findPesel } from "../../../privacy-detect/src/identifiers.js";
import { findNames } from "../../../privacy-detect/src/names.js";
import { documentNumber, iban, luhn, nip, nrb, pesel } from "../../../privacy-detect/src/tests/ids.testing.js";
import { compile, compiler, nodeHeaders } from "./compile.js";
import { randomOf } from "./vt-streams.js";

// The addon held against what it stands in for: the kernel's own files, and the patterns of the two packages that ask it.

const cc = compiler();
const headers = nodeHeaders();
const native = requires(cc !== undefined && headers !== undefined, "a C compiler and Node's headers", {
    absentOnCi: "the image builds the native helpers with its own compiler",
});

interface Accel {
    readonly abi: number;
    readonly setIoPriority: (pid: number, ioClass: number, data: number) => boolean;
    readonly listeningSockets: () => readonly (string | number)[] | undefined;
    readonly findSocketHolders: (inodes: readonly string[]) => Promise<readonly (string | number)[]>;
    readonly stripAnsi: (text: string) => string;
    readonly piiMask: (text: string) => number;
}

// Untyped view of the two argument-checked native exports, to verify N-API rejects wrong runtime types cleanly.
interface RawAccel {
    readonly setIoPriority: (pid: unknown, ioClass: number, data: number) => boolean;
    readonly stripAnsi: (text: unknown) => string;
}

let root = "";
let accel: Accel;
let rawAccel: RawAccel;
const loads: string[] = [];
const { dlopen } = process;
beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-accel-"));
    if (cc === undefined || headers === undefined) {
        return;
    }
    const addon = join(root, "intentic_accel.node");
    compile(cc, "intentic_accel.c", addon, ["-shared", "-fPIC", "-isystem", headers]);
    const loading = { exports: {} };
    dlopen(loading, addon);
    // SAFETY: intentic_accel.c compiled above exports the Accel interface (verified by accel.abi === 1).
    accel = loading.exports as Accel;
    // SAFETY: same compiled addon exports, widened only for negative runtime-type tests below.
    rawAccel = loading.exports as RawAccel;
    // The packages look for a built addon beside their sources; here each finds the one just built.
    process.dlopen = (module: object, path: string) => {
        loads.push(path);
        // SAFETY: Node passes a module-like object `{ exports }` to process.dlopen, matching dlopen's target.
        dlopen(module as NodeJS.Module, addon);
    };
});
afterAll(async () => {
    process.dlopen = dlopen;
    await rm(root, { recursive: true, force: true });
});

const threes = (flat: readonly (string | number)[]) => Array.from({ length: flat.length / 3 }, (_, at) => flat.slice(3 * at, 3 * at + 3));

const listening = async (host: string): Promise<Server> => {
    const server = createServer();
    await new Promise<void>((settle, fail) => server.once("error", fail).listen(0, host, settle));
    return server;
};

describe.skipIf(!native.runs)(native.title("the native addon"), () => {
    it("puts a process where ionice would", () => {
        expect(accel.abi).toBe(1);
        const child = spawn("/bin/sleep", ["60"]);
        try {
            // Two levels, since the child may have started at either.
            for (const level of [3, 7]) {
                expect(accel.setIoPriority(child.pid ?? 0, 2, level)).toBe(true);
                expect(execFileSync("ionice", ["-p", String(child.pid)], { encoding: "utf8" })).toBe(`best-effort: prio ${String(level)}\n`);
            }
        } finally {
            child.kill("SIGKILL");
        }
        expect(accel.setIoPriority(2 ** 30, 2, 7)).toBe(false);
        expect(() => rawAccel.setIoPriority("1", 2, 7)).toThrow();
    });

    it("names every listening socket as /proc/net does, and who holds it", async () => {
        const servers = [await listening("127.0.0.1"), await listening("0.0.0.0"), await listening("::1"), await listening("::")];
        try {
            const ports = new Set(
                servers.map((server) => {
                    // SAFETY: listening() binds a TCP host/port, so address() always yields an AddressInfo object.
                    return (server.address() as AddressInfo).port;
                }),
            );
            const tables = (await Promise.all(["tcp", "tcp6"].map((name) => readFile(`/proc/net/${name}`, "utf8")))).join("\n");
            const rows = tables
                .split("\n")
                .map((line) => line.trim().split(/\s+/))
                .filter((fields) => fields[3] === "0A")
                .map((fields) => [fields[1]?.split(":")[0], Number.parseInt(fields[1]?.split(":")[1] ?? "", 16), fields[9]])
                .filter(([, port]) => ports.has(Number(port)));
            expect(rows).toHaveLength(4);
            const found = threes(accel.listeningSockets() ?? []).filter(([, port]) => ports.has(Number(port)));
            expect(found.map(String).sort()).toEqual(rows.map(String).sort());

            const inodes = rows.map((row) => String(row[2]));
            const holders = threes(await accel.findSocketHolders([...inodes, "1", "not an inode"]));
            expect(holders.map(([inode]) => inode).sort()).toEqual([...inodes].sort());
            for (const [inode, pid, fd] of holders) {
                expect(pid).toBe(process.pid);
                expect(await readlink(`/proc/${String(pid)}/fd/${String(fd)}`)).toBe(`socket:[${String(inode)}]`);
            }
            expect(await accel.findSocketHolders([])).toEqual([]);
        } finally {
            servers.forEach((server) => server.close());
        }
    });

    it("strips what the cleaners' pattern does, from any string", () => {
        const pieces = ["\x1b[31m", "\x1b[0m", "\x1b[38;5;12m", "\x1b", "[", "\x1b]0;title\x07", "\x1b]8;;x\x1b\\", "\x1b]", "\x1b[?25l", "\x1b[<5h", "\x1bM", "\x1b(B", "\x07", ";1m",
            "text", "a longer stretch of text, more than one block", "\n", " ", "żółć", "日本", "👍", "\ud83d", "\udc4d", "\u001b\u011b", "\ufffd", "\0"]; // prettier-ignore
        for (let seed = 0; seed < 20_000; seed++) {
            const random = randomOf(seed);
            const text = Array.from({ length: random(24) }, () => pieces[random(pieces.length)]).join("");
            const wanted = text.replaceAll(ANSI, "");
            if (accel.stripAnsi(text) !== wanted) {
                expect({ seed, text, stripped: accel.stripAnsi(text) }).toEqual({ seed, text, stripped: wanted });
            }
            if (cleanToolText(text, { enabled: new Set() }) !== wanted.split("\n").join("\n")) {
                expect({ seed, text, cleaned: cleanToolText(text, { enabled: new Set() }) }).toEqual({ seed, text, cleaned: wanted });
            }
        }
        expect(accel.stripAnsi("")).toBe("");
        const long = "\x1b[32m✔\x1b[39m passed in 5 ms\r\n".repeat(50_000);
        expect(accel.stripAnsi(long)).toBe(long.replaceAll(ANSI, ""));
        expect(() => rawAccel.stripAnsi(5)).toThrow();
    });

    // The detectors as detect.ts runs them, none of them held back.
    const FINDERS = [findPesel, findNip, findIdentityDocuments, findBankAccounts, findPaymentCards, findEmails, findPhones, findAddresses, findNames];
    type Found = readonly [number, number, PersonalDataClass];
    const unfiltered = (text: string): string[] => {
        const found: Found[] = [];
        for (const find of FINDERS) {
            find(text, (start, end, kind) => found.push([start, end, kind]), builtInLexicon());
        }
        return found.map(String).sort();
    };
    const filtered = (text: string): string[] =>
        detectorCandidates(text, { classes: new Set(PERSONAL_DATA_CLASSES), lexicon: builtInLexicon() })
            .map((found) => String([found.start, found.end, found.class] satisfies Found))
            .sort();

    it("holds back no detector that would have found something", () => {
        const values = [pesel(1985, 1, 1), nip("525248149"), documentNumber("ABA", "30000"), iban("DE", "370400440532013000"), nrb("109010140000071219812874"), luhn("411111111111111"),
            "jan.kowalski@onet.pl", "anna%40poczta.pl", "ola\\u0040wp.pl", "+48 600 100 200", "601-200-300", "(22) 123 45 67", "tel. 512345678", "+34612345678", "ul. Długa 5", "Os. Kwiatowe 3/4",
            "oſ. Kwiatowe 3", "ALEJA Róż 7", "00-950 Warszawa", "Jan Kowalski", "Łucja Żak", "Kowalski Jan"]; // prettier-ignore
        const around = [" ", "\n", "\\n", ", ", "|", "-", ".", "\t", "\u00a0", "(", ")", '"', "pesel ", "nip: ", "x", "7", "ż", "_", "the build passed in ", "error at line ", "A", "_-", "0"];
        const found = new Map<string, number>();
        let held = 0;
        for (let seed = 0; seed < 6_000; seed++) {
            const random = randomOf(seed);
            // A value split by the marks people put into one, whole, or with one character of it changed.
            const value = (): string => {
                const chosen = values[random(values.length)] ?? "";
                const cut = random(chosen.length);
                const change = random(6);
                const spaced = chosen.replaceAll(/([\dA-Z]{4})(?=[\dA-Z])/gu, `$1${random(2) === 0 ? " " : "-"}`);
                return change === 0 ? spaced : change === 1 ? chosen.slice(0, cut) + (around[random(around.length)] ?? "") + chosen.slice(cut + 1) : change === 2 ? chosen.toLowerCase() : chosen;
            };
            const text = Array.from({ length: 1 + random(7) }, () => (random(3) === 0 ? value() : (around[random(around.length)] ?? ""))).join("");
            const wanted = unfiltered(text);
            const got = filtered(text);
            if (String(got) !== String(wanted)) {
                expect({ seed, text, got }).toEqual({ seed, text, got: wanted });
            }
            held += accel.piiMask(text) === 511 ? 0 : 1;
            for (const each of wanted) {
                const kind = each.slice(each.lastIndexOf(",") + 1);
                found.set(kind, (found.get(kind) ?? 0) + 1);
            }
        }
        // Every kind was there to be missed, and most texts did hold some detector back.
        expect([...found.keys()].sort()).toEqual([...PERSONAL_DATA_CLASSES].sort());
        expect(held).toBeGreaterThan(3_000);
        expect(loads.filter((path) => path.endsWith("/native/build/intentic_accel.node"))).toHaveLength(2);
    });
});
