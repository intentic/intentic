import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunHere, type BunOptions } from "../bun.js";

// The Bun fetched for a reader's harnesses, against a registry of the test's own: what it downloads, what it refuses,
// and what it leaves on disk. The real registry's integrities are the tool pins' to check (tool-pins.mjs).

const VERSION = `9.8.7`;
const TARBALL = `/@oven/bun-linux-x64/-/bun-linux-x64-${VERSION}.tgz`;

let root: string;
let asked: string[];
let answer: (path: string) => Response | Promise<Response>;
let server: ReturnType<typeof Bun.serve>;

// npm's own layout for the platform package, with a program that says its version in place of the 150 MB one.
const tarball = async (says: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Bun.Archive({ "package/package.json": `{}`, "package/bin/bun": `#!/bin/sh\necho ${says}\n` }, { compress: `gzip` }).bytes();
const integrityOf = (bytes: Uint8Array): string => `sha512-${createHash(`sha512`).update(bytes).digest(`base64`)}`;

beforeEach(async () => {
    root = join(await mkdtemp(join(tmpdir(), `host-agents-bun-`)), `bun`);
    asked = [];
    server = Bun.serve({
        port: 0,
        hostname: `127.0.0.1`,
        fetch: (request) => {
            const path = new URL(request.url).pathname;
            asked.push(path);
            return answer(path);
        },
    });
});
afterEach(async () => {
    await server.stop(true);
    await rm(join(root, `..`), { recursive: true, force: true });
});

const compiledBun = (integrity: string, more: BunOptions = {}) => {
    const bun = bunHere({
        root,
        platform: `linux`,
        arch: `x64`,
        compiled: true,
        registry: `http://127.0.0.1:${server.port}`,
        version: VERSION,
        builds: { "linux-x64": { pkg: `bun-linux-x64`, integrity } },
        ...more,
    });
    if (bun === undefined) {
        throw new Error(`no Bun for this platform`);
    }
    return bun;
};

const lines = (): { readonly said: string[]; readonly onLine: (line: string) => void } => {
    const said: string[] = [];
    return { said, onLine: (line) => said.push(line) };
};

describe(`Bun for a reader's harnesses`, () => {
    it(`is the one a run from source is under, and nothing is fetched`, async () => {
        const bun = bunHere({ root, compiled: false });
        expect(await bun?.program()).toBe(process.execPath);
        expect(await bun?.fetch(() => undefined)).toBe(process.execPath);
        expect(existsSync(root)).toBe(false);
    });

    it(`is nothing on a platform Bun has no build for`, () => {
        expect(bunHere({ root, compiled: true, platform: `freebsd`, arch: `x64` })).toBeUndefined();
    });

    it(`is fetched once, checked, and kept as a program that runs`, async () => {
        const bytes = await tarball(VERSION);
        answer = () => new Response(bytes);
        const bun = compiledBun(integrityOf(bytes));
        expect(await bun.program()).toBeUndefined();
        const { said, onLine } = lines();
        // Two harnesses set up at once.
        const [first, second] = await Promise.all([bun.fetch(onLine), bun.fetch(onLine)]);
        expect(first).toBe(join(root, VERSION, `bun`));
        expect(second).toBe(first);
        expect(asked).toEqual([TARBALL]);
        expect(said).toEqual([`fetching Bun ${VERSION}`]);
        // The stand-in is a shell script, which Windows does not start.
        if (process.platform !== `win32`) {
            expect((await stat(first)).mode & 0o111).not.toBe(0);
            expect(await new Response(Bun.spawn([first], { stdout: `pipe` }).stdout).text()).toBe(`${VERSION}\n`);
        }
        expect(await readdir(root)).toEqual([VERSION]);
        expect(await bun.program()).toBe(first);
        expect(await bun.fetch(onLine)).toBe(first);
        expect(asked).toHaveLength(1);
    });

    it(`refuses bytes that are not the pinned ones, and leaves nothing that could be run`, async () => {
        answer = async () => new Response(await tarball(`someone else's`));
        const bun = compiledBun(integrityOf(await tarball(VERSION)));
        await expect(bun.fetch(() => undefined)).rejects.toThrow(/Fetching Bun, which sets this up, failed: what npm sent is not the Bun 9\.8\.7 this app was built with/);
        expect(await bun.program()).toBeUndefined();
        expect(await readdir(root)).toEqual([]);
    });

    it(`says what npm answered when it has no such version, and asks again the next time`, async () => {
        const bytes = await tarball(VERSION);
        answer = () => new Response(`no`, { status: 404 });
        const bun = compiledBun(integrityOf(bytes));
        await expect(bun.fetch(() => undefined)).rejects.toThrow(/npm answered 404/);
        answer = () => new Response(bytes);
        expect(await bun.fetch(() => undefined)).toBe(join(root, VERSION, `bun`));
    });

    it(`gives up on a download that stopped arriving`, async () => {
        answer = () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new Uint8Array([31, 139])) }));
        const bun = compiledBun(integrityOf(await tarball(VERSION)), { stallMs: 200 });
        await expect(bun.fetch(() => undefined)).rejects.toThrow(/the download stopped arriving/);
        expect(await readdir(root)).toEqual([]);
    });

    it(`goes on running what an earlier app version fetched, and replaces it with the next fetch`, async () => {
        for (const older of [`9.8.5`, `9.8.10`]) {
            await mkdir(join(root, older), { recursive: true });
            await writeFile(join(root, older, `bun`), older);
        }
        // An app that quit while it was fetching.
        await mkdir(join(root, `9.8.10.part-7`));
        const bytes = await tarball(VERSION);
        answer = () => new Response(bytes);
        const bun = compiledBun(integrityOf(bytes));
        const before = await bun.program();
        expect(before).toBe(join(root, `9.8.10`, `bun`));
        expect(await readFile(before ?? ``, `utf8`)).toBe(`9.8.10`);
        const fetched = await bun.fetch(() => undefined);
        expect(await bun.program()).toBe(fetched);
        expect(existsSync(before ?? ``)).toBe(false);
        expect(await readdir(root)).toEqual([VERSION]);
    });
});
