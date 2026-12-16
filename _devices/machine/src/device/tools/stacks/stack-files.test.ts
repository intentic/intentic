import { StackFileSchema, StackFilesSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { pack, type Pack } from "tar-stream";
import { dockerAnswered, fakeDocker, grantWith } from "../../device-testing.js";
import type { CopyArchive } from "./stack-archive.js";
import { DIRECTORY_SCRIPT, filePreview, parseDirectory, stackFile } from "./stack-files.js";
import { stackInspect } from "./stack-inspect.js";
import { READ_TIMEOUT_MS } from "./stacks.js";

const path = "/data";
const name = "shop";
const service = "web";
const sandbox = "https://sandbox.example.dev";
const shell = { ...grantWith(), shell: "on" } as const;
const ps = (state: string) => dockerAnswered(JSON.stringify({ project: name, id: "abcdef", container: "shop-web-1", service, state }));
const files = { name, service, path, view: "files" } as const;

// Real tar headers, PAX names, and body padding. The chunks need not line up with the headers.
const archive =
    (fill: (tar: Pack) => void): CopyArchive =>
    async (_args, _timeout, signal, write) => {
        const tar = pack();
        fill(tar);
        tar.finalize();
        for await (const chunk of tar) {
            if (signal.aborted) {
                break;
            }
            if (Buffer.isBuffer(chunk)) {
                write(chunk.subarray(0, 21));
                write(chunk.subarray(21));
            }
        }
    };

test("a running service takes its directory as an argument and preserves embedded spaces and newlines", async () => {
    const printed = "81a4 2 123\na\nb\x00\x0041ed 4096 345\nz\x00\x00a1ff 4 200\nlink\x00a\nb\n\x0011a4 0 300\npipe\x00\x00";
    const { docker, calls } = fakeDocker({ ps: ps("running"), respond: (args) => (args[0] === "exec" ? dockerAnswered(printed) : undefined) });
    const weird = "/data $HOME; echo hi";
    const copied: CopyArchive = async () => {
        throw new Error("unexpected docker cp");
    };
    const result = StackFilesSchema.parse(JSON.parse(await stackInspect({ ...files, path: weird }, shell, sandbox, docker, copied)));
    expect(calls.at(-1)?.args).toEqual(["exec", "abcdef", "sh", "-c", DIRECTORY_SCRIPT, "sh", weird]);
    expect(result).toEqual({
        path: weird,
        entries: [
            { name: "z", kind: "dir", size: 4096, modifiedAt: 345000 },
            { name: "a\nb", kind: "file", size: 2, modifiedAt: 123000 },
            { name: "link", kind: "link", size: 4, modifiedAt: 200000, target: "a\nb" },
            { name: "pipe", kind: "other", size: 0, modifiedAt: 300000 },
        ],
        truncated: false,
    });
});

test("one level is bounded at 1000, and a missing or unfamiliar stat format asks for the fallback", () => {
    const entry = "81a4 3 100\nf\x00\x00";
    expect(parseDirectory(path, "")).toEqual({ path, entries: [], truncated: false });
    expect(parseDirectory(path, "unexpected")).toBeUndefined();
    expect(parseDirectory(path, "wrong\nf\x00\x00")).toBeUndefined();
    expect(parseDirectory(path, entry.repeat(1000))?.truncated).toBe(false);
    const result = parseDirectory(path, entry.repeat(1001));
    expect(result?.entries).toHaveLength(1000);
    expect(result?.truncated).toBe(true);
});

test("a stopped service or one without sh lists just tar children, including long names, directories and links", async () => {
    const mtime = new Date(5000);
    const long = "x".repeat(150);
    const tar = archive((out) => {
        out.entry({ name: "data/", type: "directory", mtime });
        out.entry({ name: `data/${long}`, mtime }, "file bytes");
        out.entry({ name: "data/z/", type: "directory", mtime });
        out.entry({ name: "data/z/child", mtime }, "ignored");
        out.entry({ name: "data/link", type: "symlink", linkname: "../file", mtime });
    });
    for (const state of ["running", "exited"]) {
        const { docker, calls } = fakeDocker({
            ps: ps(state),
            respond: (args) => (args[0] === "exec" ? { status: 127, stdout: "", stderr: "no sh" } : undefined),
        });
        const copied: CopyArchive = async (args, timeout, signal, write) => {
            expect(args).toEqual(["cp", "abcdef:/data", "-"]);
            expect(timeout).toBeLessThanOrEqual(READ_TIMEOUT_MS);
            await tar(args, timeout, signal, write);
        };
        const result = StackFilesSchema.parse(JSON.parse(await stackInspect(files, shell, sandbox, docker, copied)));
        expect(calls.some(({ args }) => args[0] === "exec")).toBe(state === "running");
        expect(result).toEqual({
            path,
            entries: [
                { name: "z", kind: "dir", size: 0, modifiedAt: 5000 },
                { name: "link", kind: "link", size: 0, modifiedAt: 5000, target: "../file" },
                { name: long, kind: "file", size: 10, modifiedAt: 5000 },
            ],
            truncated: false,
        });
    }
});

test("a copy stopped inside a large child still reports the root's complete headers as truncated", async () => {
    const { docker } = fakeDocker({ ps: ps("exited") });
    // Send the same chunk repeatedly to keep the fixture small while cutting inside a real 65 MiB member.
    const copy = archive((out) => {
        out.entry({ name: "./", type: "directory" });
        const chunk = Buffer.alloc(1024 * 1024);
        const file = out.entry({ name: "./large", size: 65 * chunk.length });
        for (let i = 0; i < 65; i++) {
            file.write(chunk);
        }
        file.end(chunk.subarray(0, 0));
    });
    const result = StackFilesSchema.parse(JSON.parse(await stackInspect({ ...files, path: "/" }, shell, sandbox, docker, copy)));
    expect(result.truncated).toBe(true);
    expect(result.entries.map((entry) => entry.name)).toEqual(["large"]);
});

test("a regular file reads its declared size, including empty files, and refuses a directory or a broken copy", async () => {
    const { docker } = fakeDocker({ ps: ps("exited") });
    for (const text of ["", "café\n"]) {
        const copy = archive((tar) => tar.entry({ name: "test" }, text));
        const answer = await stackInspect({ ...files, view: "file", path: "/test" }, shell, sandbox, docker, copy);
        expect(StackFileSchema.parse(JSON.parse(answer))).toEqual({
            path: "/test",
            size: Buffer.byteLength(text),
            binary: false,
            text,
            truncated: false,
        });
    }
    await expect(
        stackFile(
            "abc",
            path,
            archive((tar) => tar.entry({ name: "data/", type: "directory" })),
        ),
    ).rejects.toThrow("is a directory");
    await expect(
        stackFile("abc", path, async () => {
            throw new Error("docker cp failed");
        }),
    ).rejects.toThrow("docker cp failed");
});

test("NUL in the first 8 KiB and invalid UTF-8 both omit the text, even when the file is short", () => {
    expect(filePreview(path, 2, Buffer.from([97, 0]))).toEqual({ path, size: 2, binary: true, truncated: false });
    expect(filePreview(path, 2, Buffer.from([0xc3, 0x28]))).toEqual({ path, size: 2, binary: true, truncated: false });
    expect(filePreview(path, 1, Buffer.from([0xc3])).binary).toBe(true);
    const later = Buffer.alloc(8193, 97);
    later[8192] = 0;
    expect(filePreview(path, later.length, later).binary).toBe(false);
});

test("the 512 KiB text limit counts bytes and does not mistake a split UTF-8 character for binary", async () => {
    const prefix = "a".repeat(512 * 1024 - 1);
    const result = await stackFile(
        "abc",
        path,
        archive((tar) => tar.entry({ name: "data" }, `${prefix}ébc`)),
    );
    expect(result.size).toBe(prefix.length + 4);
    expect(result.binary).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe(prefix);
});
