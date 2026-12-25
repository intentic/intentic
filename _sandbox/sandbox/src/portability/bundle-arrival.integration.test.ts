import { lstat, mkdir, readdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";
import { extract, pack } from "tar-stream";
import { webStream } from "@intentic/base/web-stream";
import { BUNDLE_MANIFEST_ENTRY } from "./bundle.js";
import { applyBundle, arrivalsDir, bundleItems, dropSpool, spoolBundle } from "./bundle-arrival.js";
import { BUNDLE_LIMIT, bundleOf, fill, makeRoots, removeRoots } from "./portability.testing.js";

// A bundle is a file somebody hands over, so a crafted one is the case that matters: a symlink entry, then an entry
// written through it, must never put a byte outside the root it names. The manifest comes from the real packer, so only
// the entries after it are hand-made.

let work = "";
let history = "";
let outside = "";

beforeEach(async () => {
    ({ work, history } = await makeRoots());
    outside = join(work, "../outside");
    await mkdir(outside);
});

afterEach(removeRoots);

// The manifest a real, empty export writes first.
const realManifest = async (): Promise<Buffer> => {
    const tar = extract();
    Readable.from(Buffer.from(await new Response(bundleOf(await makeRoots(), false)).arrayBuffer()))
        .pipe(createGunzip())
        .pipe(tar);
    for await (const entry of tar) {
        return Buffer.concat(await Array.fromAsync(entry as AsyncIterable<Buffer>));
    }
    throw new Error("no manifest in the real bundle");
};

type Crafted = { readonly name: string; readonly linkname: string } | { readonly name: string; readonly body: string };

const crafted = async (entries: readonly Crafted[]): Promise<ReadableStream<Uint8Array>> => {
    const manifest = await realManifest();
    const packer = pack();
    packer.entry({ name: BUNDLE_MANIFEST_ENTRY, type: "file" }, manifest);
    for (const entry of entries) {
        if ("linkname" in entry) {
            packer.entry({ name: entry.name, type: "symlink", linkname: entry.linkname });
        } else {
            packer.entry({ name: entry.name, type: "file" }, entry.body);
        }
    }
    packer.finalize();
    return webStream<Uint8Array>(Readable.toWeb(packer.pipe(createGzip())));
};

const arrive = async (bundle: ReadableStream<Uint8Array>) => {
    const held = await spoolBundle(bundle, history, BUNDLE_LIMIT);
    const report = await applyBundle(
        held,
        { workspaceRoot: work, historyRoot: history },
        { items: bundleItems(held.index).map((item) => item.id), includeSecrets: true },
        BUNDLE_LIMIT,
        async () => {},
        async () => {},
    );
    await dropSpool(held.spool);
    return { indexRefused: held.index.refused, report };
};

test("a symlink out of the root, and the file written through it, are refused before anything lands", async () => {
    const { indexRefused, report } = await arrive(
        await crafted([
            { name: "workspace/x", linkname: outside },
            { name: "workspace/x/passwd", body: "root::0:0::/root:/bin/sh\n" },
            { name: "workspace/up", linkname: "../outside" },
            { name: "workspace/notes.md", body: "# kept\n" },
        ]),
    );
    expect(await readdir(outside)).toEqual([]);
    // Told in the plan, before the owner applies anything, and again in the report.
    expect(indexRefused).toEqual(["workspace/x", "workspace/x/passwd", "workspace/up"]);
    expect(report.refused).toEqual(["workspace/x", "workspace/x/passwd", "workspace/up"]);
    await expect(lstat(join(work, "x"))).rejects.toThrow(/ENOENT/);
    expect(await readFile(join(work, "notes.md"), "utf8")).toBe("# kept\n");
});

// Each link reads as inside on its own text; together they climb out, which only the path through the first shows.
test("a chain of links that each look inside is refused at the entry written through them", async () => {
    const { indexRefused } = await arrive(
        await crafted([
            { name: "workspace/d/s", linkname: ".." },
            { name: "workspace/x", linkname: "d/s/.." },
            { name: "workspace/x/outside/planted", body: "planted\n" },
        ]),
    );
    expect(indexRefused).toEqual(["workspace/x/outside/planted"]);
    expect(await readdir(outside)).toEqual([]);
});

// A link the bundle never declared, already on disk: only the apply pass can see it, and it reports it the same way.
test("a link already on disk is never written through", async () => {
    await symlink(outside, join(work, "pre"));
    const { indexRefused, report } = await arrive(await crafted([{ name: "workspace/pre/planted", body: "planted\n" }]));
    expect(indexRefused).toEqual([]);
    expect(report.refused).toEqual(["workspace/pre/planted"]);
    expect(await readdir(outside)).toEqual([]);
});

test("a file arriving where a dangling link stands replaces the link instead of creating its target", async () => {
    await symlink(join(outside, "created"), join(work, "dangling"));
    const { report } = await arrive(await crafted([{ name: "workspace/dangling", body: "mine\n" }]));
    expect(report.refused).toEqual([]);
    expect(await readdir(outside)).toEqual([]);
    expect((await lstat(join(work, "dangling"))).isFile()).toBe(true);
});

// Placement reads the member path every tar reader shares, so a name that climbs is refused in the plan, not only at
// apply, where the owner would never see it.
test("an entry whose name climbs out of its root is refused in the plan", async () => {
    const { indexRefused, report } = await arrive(await crafted([{ name: "workspace/../history/planted", body: "planted\n" }]));
    expect(indexRefused).toEqual(["workspace/../history/planted"]);
    expect(report.refused).toEqual(["workspace/../history/planted"]);
    expect(await readdir(history)).not.toContain("planted");
});

// The tables that keep identity out of an export are asked again on the way in: a bundle is hand-editable.
test("another sandbox's identity is refused even when a bundle carries it, as is a git dir for a repository it does not declare", async () => {
    const names = ["workspace/.intentic/identity/owner.json", "history/session-secret", "history/gits/undeclared/HEAD"];
    const { report } = await arrive(await crafted(names.map((name) => ({ name, body: "theirs\n" }))));
    expect(report.refused).toEqual(names);
    expect(await readdir(work)).toEqual([]);
    expect(await readdir(history)).not.toContain("session-secret");
});

test("an upload that is no bundle, or that is cut short, ends refused and leaves no spool behind", async () => {
    await expect(spoolBundle(new Blob([new Uint8Array([1, 2, 3, 4])]).stream(), history, BUNDLE_LIMIT)).rejects.toThrow(/not a gzipped/);

    const source = await makeRoots();
    // Incompressible, so the walk is still waiting for the rest of it when the upload stops.
    await fill(source.work, { "blob.txt": Array.from({ length: 40_000 }, () => Math.random()).join(",") });
    const whole = Buffer.from(await new Response(bundleOf(source, false)).arrayBuffer());
    const cutShort = Readable.from(
        (async function* () {
            yield whole.subarray(0, whole.length / 2);
            throw new Error("the browser went away");
        })(),
    );
    await expect(spoolBundle(webStream<Uint8Array>(Readable.toWeb(cutShort)), history, BUNDLE_LIMIT)).rejects.toThrow("the browser went away");
    expect(await readdir(arrivalsDir(history))).toEqual([]);
});
