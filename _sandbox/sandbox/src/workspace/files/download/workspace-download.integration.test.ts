import { chmod, rm, truncate } from "node:fs/promises";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { createApp } from "../../../app.js";
import { clientFor, errorCode, proven } from "../../../harness/route-client.testing.js";
import { services } from "../../../harness/route-services.testing.js";
import { diskTree } from "../../disk-tree.testing.js";
import { makePipe, unlessWaitingOn } from "../../named-pipe.testing.js";
import { workspacePaths } from "../../workspace.js";
import { fakeFiles } from "../../workspace-slice.testing.js";
import { nameSelection, planEntries } from "./workspace-download.js";
import { zipChunks } from "./workspace-zip.js";
import { statWorkspaceFileSize } from "../workspace-files.js";

// The ZIP download of a selection, driven over HTTP as the browser drives it, against real files: the route walks and
// streams off disk, so a fake would only test the fake. The archive is read back through its central directory, the way
// every desktop unzipper reads it, and each entry's CRC checked against its bytes.

interface Unzipped {
    readonly name: string;
    readonly method: number;
    readonly mode: number;
    readonly bytes: Buffer;
}

const unzip = (zip: Buffer): Unzipped[] => {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = zip.readUInt16LE(end + 10);
    let at = zip.readUInt32LE(end + 16);
    const out: Unzipped[] = [];
    for (let index = 0; index < count; index += 1) {
        expect(zip.readUInt32LE(at)).toBe(0x02014b50);
        const method = zip.readUInt16LE(at + 10);
        const crc = zip.readUInt32LE(at + 16);
        const compressed = zip.readUInt32LE(at + 20);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        const mode = zip.readUInt32LE(at + 38) >>> 16;
        const offset = zip.readUInt32LE(at + 42);
        const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
        const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
        const raw = zip.subarray(dataAt, dataAt + compressed);
        const bytes = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
        expect(crc32(bytes)).toBe(crc);
        out.push({ name, method, mode, bytes });
        at += 46 + nameLength + extraLength + zip.readUInt16LE(at + 32);
    }
    return out;
};

const TREE = {
    "app/src/index.ts": "export const answer = 42;\n".repeat(50),
    "app/src/deep/photo.jpg": Buffer.alloc(4096, 7),
    "app/run.sh": "#!/bin/sh\necho hi\n",
    "app/empty/": "",
    "notes.md": "# notes\n",
    "media/a.mp4": Buffer.alloc(2000, 1),
    "media/b.png": Buffer.alloc(3000, 2),
};

const download = async (tree: Parameters<typeof diskTree>[0] = TREE) => {
    const root = await diskTree(tree);
    const app = createApp(
        services({
            workspace: workspacePaths(root),
            files: fakeFiles({ size: statWorkspaceFileSize }),
            auth: { authorize: async () => proven("o@x.com", "owner"), authorizeOwner: async () => {} },
        }),
    );
    const client = clientFor(app);
    const fetchOf = async (paths: string[]): Promise<Response> =>
        app.request(`/workspace/download?ticket=${(await client.workspace.downloadTicket({ paths })).ticket}`);
    const entriesOf = async (paths: string[]): Promise<Unzipped[]> => unzip(Buffer.from(await (await fetchOf(paths)).arrayBuffer()));
    return { root, app, client, fetchOf, entriesOf };
};

test("a folder and a file download as one ZIP, text worth it deflated, the rest stored, the executable bit kept", async () => {
    const { root, fetchOf } = await download();
    await chmod(join(root, "app/run.sh"), 0o755);
    const response = await fetchOf(["app", "notes.md"]);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "application/zip"]);
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''workspace%20(2%20items).zip`);
    // Something deflates, so the length is only known once written.
    expect(response.headers.get("content-length")).toBeNull();
    const entries = unzip(Buffer.from(await response.arrayBuffer()));
    expect(entries.map(({ name, method }) => [name, method])).toEqual([
        ["app/", 0],
        ["app/empty/", 0],
        ["app/run.sh", 0],
        ["app/src/", 0],
        ["app/src/deep/", 0],
        ["app/src/deep/photo.jpg", 0],
        ["app/src/index.ts", 8],
        ["notes.md", 0],
    ]);
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    expect(byName.get("app/src/index.ts")?.bytes.toString()).toBe(TREE["app/src/index.ts"]);
    expect(byName.get("app/run.sh")?.mode).toBe(0o100755);
    // An empty folder survives as its own entry, typed as a directory.
    expect((byName.get("app/empty/")?.mode ?? 0) & 0o170000).toBe(0o040000);
});

test("an archive of already-compressed files promises its exact length, so the browser can show progress", async () => {
    const { fetchOf } = await download();
    const response = await fetchOf(["media"]);
    const body = Buffer.from(await response.arrayBuffer());
    expect(Number(response.headers.get("content-length"))).toBe(body.length);
    expect(unzip(body).map(({ name, bytes }) => [name, bytes.length])).toEqual([["media/", 0], ["media/a.mp4", 2000], ["media/b.png", 3000]]);
});

test("a symlink is followed only to a file inside the workspace, and a file inside a selected folder rides in it once", async () => {
    const { entriesOf } = await download({
        ...TREE,
        "app/leak": { link: join(await diskTree({ secret: "nope" }), "secret") },
        "app/notes-link.md": { link: "../notes.md" },
        "app/loop": { link: "src" },
    });
    expect((await entriesOf(["app"])).map(({ name }) => name)).toEqual([
        "app/", "app/empty/", "app/notes-link.md", "app/run.sh", "app/src/", "app/src/deep/", "app/src/deep/photo.jpg", "app/src/index.ts",
    ]);
    expect((await entriesOf(["app/src/index.ts", "app/run.sh", "app/src"])).map(({ name }) => name)).toEqual([
        "run.sh", "src/", "src/deep/", "src/deep/photo.jpg", "src/index.ts",
    ]);
});

test("a named pipe in a selected folder, or a link to one, is left out of the ZIP", async () => {
    const { root, entriesOf } = await download({ "app/a.txt": "one", "app/linked": { link: "pipe" } });
    const pipe = makePipe(join(root, "app/pipe"));
    const entries = await unlessWaitingOn([pipe], entriesOf(["app"]));
    expect(typeof entries === "string" ? entries : entries.map((entry) => entry.name)).toEqual(["app/", "app/a.txt"]);
});

// The entries are looked at once, as the download starts, and opened one after another for as long as it lasts: minutes,
// for a folder of any size, in which whatever writes the folder can put a pipe where a file was. A small file is read
// ahead of its turn and a big one streamed, each through an open of its own.
test("a file that became a named pipe, or a link to one, while the ZIP was being sent is left out of it, not waited on", async () => {
    const root = await diskTree({ "app/a.txt": "one", "app/big.bin": "", "app/linked.txt": { link: "small.txt" }, "app/small.txt": "two" });
    await truncate(join(root, "app/big.bin"), 300 * 1024);
    const entries = await planEntries({ items: [{ target: join(root, "app"), name: "app", root }], filename: "app.zip" });
    const pipes: string[] = [];
    for (const name of ["app/big.bin", "app/small.txt"]) {
        await rm(join(root, name));
        pipes.push(makePipe(join(root, name)));
    }
    const zipped = await unlessWaitingOn(pipes, Array.fromAsync(zipChunks(entries, false)));
    expect(typeof zipped === "string" ? zipped : unzip(Buffer.concat(zipped)).map((entry) => entry.name)).toEqual(["app/", "app/a.txt"]);
    // With its length already promised, the download stops instead, as for any file that changed under it.
    for (const at of [entries.filter((entry) => entry.name.endsWith("big.bin")), entries.filter((entry) => entry.name.endsWith("small.txt"))]) {
        const stopped = Array.fromAsync(zipChunks(at, true)).then(() => "sent", (error: Error) => error.message);
        expect(await unlessWaitingOn(pipes, stopped)).toBe(`${at[0]?.name} changed while it was being downloaded`);
    }
});

test("the ticket is the only way in, and a missing or escaping path is refused at the mint", async () => {
    const { root, app, client } = await download();
    const redeemed = async (query: string): Promise<number> => (await app.request(`/workspace/download${query}`)).status;
    expect([await redeemed(""), await redeemed("?ticket=forged")]).toEqual([401, 401]);
    // A media ticket is bound to a path, not a selection: it can't be replayed as a download.
    expect(await redeemed(`?ticket=${(await client.workspace.mediaTicket({ path: "notes.md" })).ticket}`)).toBe(401);
    expect(await errorCode(client.workspace.downloadTicket({ paths: ["missing"] }))).toBe("NOT_FOUND");
    expect(await errorCode(client.workspace.downloadTicket({ paths: ["../../etc"] }))).toBe("BAD_REQUEST");
    // Something selected vanishing between the mint and the download is a 404 before any byte, not a broken file.
    const { ticket } = await client.workspace.downloadTicket({ paths: ["notes.md", "media"] });
    await rm(join(root, "media"), { recursive: true });
    expect(await redeemed(`?ticket=${ticket}`)).toBe(404);
});

test.each<[string[], string, [string, string][]]>([
    [["a/b"], "b.zip", [["a/b", "b"]]],
    [["a/b", "a/c/d"], "a (2 items).zip", [["a/b", "b"], ["a/c/d", "c/d"]]],
    [["x", "y"], "workspace (2 items).zip", [["x", "x"], ["y", "y"]]],
    [["a", "a/b", "a/"], "a.zip", [["a", "a"]]],
])("a selection of %p downloads as %p", (paths, filename, names) => {
    const selection = nameSelection(paths, "workspace");
    expect([selection.filename, [...selection.names]]).toEqual([filename, names]);
});
