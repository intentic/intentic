import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Archives } from "../archives/archives.js";
import { NoTool, unpackWithTool } from "../archives/tools.js";
import { ArchiveError } from "../archives/trouble.js";
import { memberPath } from "../archives/zip.js";
import { grantFor, type GrantAsk, Grants } from "../grants.js";
import { APP, type Ask, askerOf, localServer, zipOf } from "../testing.js";

// An archive read as the folder of what it holds, on a real disk: one dropped on the app's browser, and one opened in place
// in a folder's tree.

const TOKEN = `a`.repeat(64);
const HELD = { "readme.md": `# Hello`, "notes/today.txt": `soon `.repeat(500) };

let base: string;
let cache: string;
let logged: string[];
let archives: Archives;
beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), `local-files-archives-`)));
    cache = join(base, `cache`);
    logged = [];
    archives = new Archives({ dir: cache, log: (line) => logged.push(line) });
    mkdirSync(join(base, `drop`));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const put = (name: string, bytes: Uint8Array): string => {
    const abs = join(base, `drop`, name);
    writeFileSync(abs, bytes);
    return abs;
};

const tarOf = (name: string, files: Readonly<Record<string, string>>): string => {
    const from = mkdtempSync(join(base, `from-`));
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(from, path, `..`), { recursive: true });
        writeFileSync(join(from, path), text);
    }
    const abs = join(base, `drop`, name);
    execFileSync(`tar`, [`-czf`, abs, `-C`, from, ...new Set(Object.keys(files).map((path) => path.split(`/`)[0] ?? path))]);
    return abs;
};

const troubleOf = async (opening: Promise<unknown>): Promise<string> => {
    try {
        await opening;
        return `opened`;
    } catch (error) {
        return error instanceof ArchiveError ? error.trouble : String(error);
    }
};

// The flag of a member that needs a password, set on every one of a zip `zipOf` made.
const lockedZip = (zip: Uint8Array): Uint8Array => {
    const bytes = Buffer.from(zip);
    for (let at = 0; at + 4 <= bytes.length; at++) {
        const signature = bytes.readUInt32LE(at);
        const flags = signature === 0x04_03_4b_50 ? at + 6 : signature === 0x02_01_4b_50 ? at + 8 : undefined;
        if (flags !== undefined) {
            bytes.writeUInt16LE(bytes.readUInt16LE(flags) | 1, flags);
        }
    }
    return bytes;
};

describe(`Archives`, () => {
    it.each([
        [`a stored zip`, () => put(`a.zip`, zipOf(HELD))],
        [`a deflated zip`, () => put(`a.zip`, zipOf(HELD, { deflated: true }))],
        [`a zip behind a program that unpacks it`, () => put(`a.zip`, Buffer.concat([Buffer.alloc(5000, 7), zipOf(HELD)]))],
        [`a compressed tar`, () => tarOf(`a.tar.gz`, HELD)],
    ])(`unpacks %s`, async (_, made) => {
        const dir = await archives.folderOf(made());
        expect([readFileSync(join(dir, `readme.md`), `utf8`), readFileSync(join(dir, `notes`, `today.txt`), `utf8`)]).toEqual(Object.values(HELD));
    });

    it(`unpacks a folder alone in an archive of its own name as that folder`, async () => {
        const own = await archives.folderOf(put(`site (2).zip`, zipOf({ "site/index.html": `x`, "site/site/a.css": `y`, "__MACOSX/._x": `z` })));
        expect(readdirSync(own).toSorted()).toEqual([`index.html`, `site`]);
        const other = await archives.folderOf(put(`holiday.zip`, zipOf({ "photos/a.jpg": `x` })));
        expect(readdirSync(other)).toEqual([`photos`]);
    });

    it(`writes nothing outside its folder, whatever an archive names`, async () => {
        const dir = await archives.folderOf(put(`a.zip`, zipOf({ "../../out.txt": `x`, "in/../../out.txt": `x`, "/abs.txt": `y`, "ok.txt": `z` })));
        expect(readdirSync(dir).toSorted()).toEqual([`abs.txt`, `ok.txt`]);
        expect([existsSync(join(base, `out.txt`)), existsSync(join(cache, `out.txt`))]).toEqual([false, false]);
    });

    it(`says why an archive does not open, and leaves nothing of it behind`, async () => {
        const small = new Archives({ dir: cache, log: () => undefined, limits: { maxBytes: 1000, maxFiles: 3 } });
        await small.ready();
        const many = Object.fromEntries([1, 2, 3, 4].map((n) => [`${n}.txt`, `x`]));
        expect([
            await troubleOf(small.folderOf(put(`locked.zip`, lockedZip(zipOf({ "a.txt": `x` }))))),
            await troubleOf(small.folderOf(put(`big.zip`, zipOf(HELD, { deflated: true })))),
            await troubleOf(small.folderOf(put(`many.zip`, zipOf(many)))),
            await troubleOf(small.folderOf(put(`big.txt.gz`, gzipSync(`x`.repeat(5000))))),
            await troubleOf(small.folderOf(tarOf(`big.tar.gz`, { "a.txt": `x`.repeat(5000) }))),
            await troubleOf(small.folderOf(put(`not.zip`, Buffer.from(`no zip at all`)))),
            await troubleOf(small.folderOf(put(`not.tar`, Buffer.from(`no tar at all`)))),
        ]).toEqual([`locked`, `too-large`, `too-large`, `too-large`, `too-large`, `unreadable`, `unreadable`]);
        expect(readdirSync(cache)).toEqual([]);
    });

    it(`unpacks one archive once for everybody who asks, and afresh once it changed`, async () => {
        const abs = put(`a.zip`, zipOf({ "a.txt": `one` }));
        const [first, second] = await Promise.all([archives.folderOf(abs), archives.folderOf(abs)]);
        expect(second).toBe(first);
        put(`a.zip`, zipOf({ "a.txt": `another` }));
        expect(readFileSync(join(await archives.folderOf(abs), `a.txt`), `utf8`)).toBe(`another`);
    });

    it(`takes a copy away with the last window on it, and an earlier run's at the start`, async () => {
        mkdirSync(join(cache, `left`), { recursive: true });
        const outer = await archives.folderOf(put(`a.zip`, zipOf({ "b.txt": `x` })));
        expect(readdirSync(cache)).toHaveLength(1);
        writeFileSync(join(outer, `in.zip`), zipOf({ "c.txt": `x` }));
        await archives.keepFor([outer]);
        const inner = await archives.folderOf(join(outer, `in.zip`));
        await archives.keepFor([outer, join(base, `drop`)]);
        expect([existsSync(outer), existsSync(inner)]).toEqual([true, true]);
        await archives.keepFor([]);
        expect(readdirSync(cache)).toEqual([]);
    });

    it(`has no answer of its own for an archive nothing here opens`, async () => {
        const path = process.env[`PATH`];
        process.env[`PATH`] = base;
        try {
            await expect(unpackWithTool(`any`, put(`a.rar`, Buffer.from(`Rar!`)), base, { maxBytes: 10, maxFiles: 10 })).rejects.toThrow(NoTool);
        } finally {
            process.env[`PATH`] = path;
        }
    });
});

describe(`memberPath`, () => {
    it(`keeps a name inside the folder, and one Windows cannot hold under one it can`, () => {
        expect(memberPath(`a/./b\\c.txt`, `linux`)).toEqual([`a`, `b`, `c.txt`]);
        expect([memberPath(`../a`, `linux`), memberPath(`/`, `linux`), memberPath(`a/..`, `linux`)]).toEqual([undefined, undefined, undefined]);
        expect(memberPath(`C:/what?/con`, `win32`)).toEqual([`_C_`, `_what_`, `_con`]);
    });
});

describe(`an archive's own window`, () => {
    const ask = (path: string, more: Partial<GrantAsk> = {}): GrantAsk => ({
        token: TOKEN,
        id: `t1`,
        path,
        kind: `file`,
        readOnly: true,
        unpack: true,
        ...more,
    });

    it(`is a folder of what the archive holds, under the archive's name`, async () => {
        const grant = await grantFor(ask(put(`a.zip`, zipOf(HELD))), undefined, archives);
        expect(grant).toEqual({ token: TOKEN, id: `t1`, root: expect.stringContaining(cache), name: `a.zip`, readOnly: true });
    });

    it(`is the file itself where that is all there is: one compressed on its own, one of another kind`, async () => {
        const packed = await grantFor(ask(put(`log.txt.gz`, gzipSync(`a line`))), undefined, archives);
        expect(packed).toMatchObject({ root: expect.stringContaining(cache), file: `log.txt`, name: `log.txt` });
        const plain = put(`report.pdf`, Buffer.from(`%PDF-`));
        expect(await grantFor(ask(plain), undefined, archives)).toMatchObject({ root: join(base, `drop`), file: `report.pdf` });
    });

    it(`is refused with its reason, and an archive is only itself to a window that may write`, async () => {
        const locked = put(`a.zip`, lockedZip(zipOf(HELD)));
        expect(await grantFor(ask(locked), undefined, archives)).toEqual({ error: `This archive needs a password.`, reason: `locked` });
        expect(await grantFor(ask(locked, { readOnly: false }), undefined, archives)).toMatchObject({ file: `a.zip` });
    });
});

describe(`an archive in a folder's tree`, () => {
    const open = async () => {
        const grants = new Grants();
        const grant = await grantFor({ token: TOKEN, id: `w1`, path: join(base, `drop`), kind: `folder` });
        if (`error` in grant) {
            throw new Error(grant.error);
        }
        grants.add(grant);
        const asked = askerOf(localServer(grants, { archives }));
        return (path: string, init: Ask = {}) => asked(path, { token: TOKEN, origin: APP, ...init });
    };

    it(`lists and reads what it holds, an archive inside it among that`, async () => {
        const inner = Buffer.from(zipOf({ "deep/x.txt": `deep down` })).toString(`latin1`);
        put(`a.zip`, zipOf({ "b/c.txt": `text`, "tar.zip": inner }));
        const request = await open();
        const listed = async (path: string): Promise<readonly string[]> => {
            const answer = await request(`/workspace/children?path=${encodeURIComponent(path)}`);
            const { entries } = (await answer.json()) as { readonly entries: readonly { readonly path: string }[] };
            return entries.map((entry) => entry.path);
        };
        expect(await listed(`a.zip`)).toEqual([`a.zip/b`, `a.zip/tar.zip`]);
        expect(await listed(`a.zip/b`)).toEqual([`a.zip/b/c.txt`]);
        expect(await (await request(`/workspace/raw?path=a.zip/b/c.txt`)).text()).toBe(`text`);
        const file = await request(`/workspace/file?path=${encodeURIComponent(`a.zip/b/c.txt`)}`);
        expect(await file.json()).toMatchObject({ present: true, path: `a.zip/b/c.txt`, content: `text` });
    });

    it(`says why one does not open`, async () => {
        put(`a.zip`, lockedZip(zipOf(HELD)));
        const answer = await (await open())(`/workspace/children?path=a.zip`);
        expect([answer.status, await answer.text()]).toEqual([400, expect.stringContaining(`needs a password`)]);
    });

    it(`takes no write`, async () => {
        const abs = put(`a.zip`, zipOf(HELD));
        const before = readFileSync(abs);
        const request = await open();
        const answer = await request(`/workspace/upload?path=a.zip/readme.md`, { method: `POST`, body: `changed` });
        expect(answer.ok).toBe(false);
        expect(readFileSync(abs).equals(before)).toBe(true);
    });
});
