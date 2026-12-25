import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    pathExists,
    pathPresence,
    queueOnFile,
    readJsonIfExists,
    readTextIfExists,
    readTextIfExistsSync,
    syncDirectories,
    writeChunksAtomic,
    writeFileAtomic,
    writeFileAtomicSync,
} from "./fs.js";

const dir = (): string => mkdtempSync(join(tmpdir(), "fs-"));

describe("atomic writes", () => {
    test.each<[string, (path: string) => Promise<void> | void]>([
        ["writeFileAtomic", async (path) => await writeFileAtomic(path, "new")],
        ["writeFileAtomic, durable", async (path) => await writeFileAtomic(path, "new", undefined, { durable: true, syncUpTo: "/" })],
        ["writeFileAtomicSync", (path) => writeFileAtomicSync(path, "new")],
        ["writeChunksAtomic", async (path) => await writeChunksAtomic(path, [Buffer.from("n"), Buffer.from("ew")])],
    ])("%s replaces the file whole, and leaves no staging file whether or not it lands", async (_name, write) => {
        const at = dir();
        writeFileSync(join(at, "state.json"), "old and longer");
        mkdirSync(join(at, "taken", "inside"), { recursive: true });

        await write(join(at, "state.json"));
        await expect((async () => await write(join(at, "taken")))()).rejects.toThrow(/EISDIR|ENOTEMPTY|EEXIST|EPERM/);

        expect(readFileSync(join(at, "state.json"), "utf8")).toBe("new");
        expect(readdirSync(at).toSorted()).toEqual(["state.json", "taken"]);
    });

    // Every reader of these files acts on what it read, and the one that read a torn device.json wiped every link.
    it("never shows a reader anything but one whole version while writes race, and leaves nothing beside it", async () => {
        const at = dir();
        const path = join(at, "state.json");
        const versions = Array.from({ length: 20 }, (_, index) => JSON.stringify({ index, pad: "x".repeat(50_000) }));
        writeFileSync(path, versions[0] ?? "");

        const seen: string[] = [];
        await Promise.all([
            ...versions.map(async (body) => await writeFileAtomic(path, body)),
            (async () => {
                for (let read = 0; read < 50; read++) {
                    // reads interleaved with the writes on purpose
                    seen.push(await Bun.file(path).text());
                }
            })(),
        ]);

        expect(seen.filter((body) => !versions.includes(body))).toEqual([]);
        expect(readdirSync(at)).toEqual(["state.json"]);
    });

    it("creates the directories it writes into, except synchronously, where a missing one is the caller's news", async () => {
        const at = dir();
        await writeFileAtomic(join(at, "a", "b", "blob.bin"), new Uint8Array([0, 255, 10]));
        expect([...readFileSync(join(at, "a", "b", "blob.bin"))]).toEqual([0, 255, 10]);
        expect(() => writeFileAtomicSync(join(at, "absent", "boot-failure.json"), "{}")).toThrow(/ENOENT/);
        expect(readdirSync(at)).toEqual(["a"]);
    });

    it("publishes nothing when a source of chunks throws part-way", async () => {
        const at = dir();
        const path = join(at, "record.bin");
        writeFileSync(path, "old");
        const failing = (function* () {
            yield Buffer.from("partial");
            throw new Error("frame failed");
        })();

        await expect(writeChunksAtomic(path, failing)).rejects.toThrow("frame failed");

        expect(readFileSync(path, "utf8")).toBe("old");
        expect(readdirSync(at)).toEqual(["record.bin"]);
    });

    test.skipIf(process.platform === "win32")("the mode asked for is exact whatever the umask, which decides only when none is", async () => {
        const at = dir();
        writeFileSync(join(at, "secret.json"), "{}", { mode: 0o644 });
        const umask = process.umask(0o027);
        try {
            await writeFileAtomic(join(at, "secret.json"), "{}", 0o660, { durable: true });
            writeFileAtomicSync(join(at, "sync.json"), "{}", 0o660);
            await writeFileAtomic(join(at, "plain.txt"), "text");
        } finally {
            process.umask(umask);
        }
        expect(["secret.json", "sync.json", "plain.txt"].map((name) => statSync(join(at, name)).mode & 0o777)).toEqual([0o660, 0o660, 0o640]);
    });
});

// It follows a write that already happened: a directory it cannot open or flush is never that write's failure.
test("syncDirectories never throws, for a missing directory, a file, or a walk up to the root", async () => {
    const at = dir();
    writeFileSync(join(at, "file"), "");
    await expect(syncDirectories([join(at, "missing", "deeper"), join(at, "file"), at], { upTo: "/" })).resolves.toBeUndefined();
});

describe("queueOnFile", () => {
    it("runs one path's tasks one at a time in order, however it is spelled, past one that failed, and other paths apart", async () => {
        const at = dir();
        const order: string[] = [];
        const gate = Promise.withResolvers<void>();
        const held = queueOnFile(join(at, "one.json"), async () => {
            await gate.promise;
            order.push("first");
            throw new Error("first failed");
        });
        // Spelled by hand: `join` would normalize the `..` away before the queue ever saw it.
        const next = queueOnFile(`${at}/sub/../one.json`, async () => {
            order.push("second");
            return "second ran";
        });
        await queueOnFile(join(at, "two.json"), async () => void order.push("other file"));
        gate.resolve();

        await expect(held).rejects.toThrow("first failed");
        expect(await next).toBe("second ran");
        expect(order).toEqual(["other file", "first", "second"]);
    });
});

// Below a file is ENOTDIR: a sweep acting on "absent" there would archive what it never saw.
test("pathPresence answers absent for ENOENT alone, where pathExists answers only whether it can be reached", async () => {
    const at = dir();
    writeFileSync(join(at, "file"), "");
    const paths = [at, join(at, "file"), join(at, "missing"), join(at, "file", "child")];

    expect(await Promise.all(paths.map(pathPresence))).toEqual(["present", "present", "absent", "unknown"]);
    expect(await Promise.all(paths.map(pathExists))).toEqual([true, true, false, false]);
});

describe("reading a file that may not be there", () => {
    test.each<[string, (path: string) => Promise<string | undefined>]>([
        ["readTextIfExists", readTextIfExists],
        ["readTextIfExistsSync", async (path) => readTextIfExistsSync(path)],
    ])("%s answers the text, undefined where nothing is, and throws any other failure", async (_name, read) => {
        const at = dir();
        writeFileSync(join(at, "note.txt"), "żółw\n");
        writeFileSync(join(at, "empty.txt"), "");
        symlinkSync(join(at, "loop"), join(at, "loop"));

        expect(await read(join(at, "note.txt"))).toBe("żółw\n");
        expect(await read(join(at, "empty.txt"))).toBe("");
        expect(await read(join(at, "absent.txt"))).toBeUndefined();
        expect(await read(join(at, "note.txt", "below.txt"))).toBeUndefined();
        await expect(read(at)).rejects.toMatchObject({ code: "EISDIR" });
        await expect(read(join(at, "loop"))).rejects.toMatchObject({ code: "ELOOP" });
    });

    it("readJsonIfExists answers undefined for a torn file and for JSON the schema refuses", async () => {
        const at = dir();
        const schema = { safeParse: (value: unknown) => (value === 8080 ? { success: true as const, data: value } : { success: false as const }) };
        const read = async (text: string) => {
            writeFileSync(join(at, "port.json"), text);
            return await readJsonIfExists(join(at, "port.json"), schema);
        };
        expect([await read("8080"), await read('{"port":'), await read('"8080"')]).toEqual([8080, undefined, undefined]);
    });
});
