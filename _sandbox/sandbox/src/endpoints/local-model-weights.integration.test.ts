import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { LOCAL_MODEL_INSTANT, LOCAL_MODEL_WINDOW_DEFAULT } from "@intentic/sandbox-contract/schemas/capabilities";
import { type LocalModelSource, localModelSource, localModelWeightsPath } from "./local-model.js";
import { deleteLocalModelWeights, ensureWeights, verifyWeights, weightsTrusted } from "./local-model-weights.js";

// A pinned download against a real loopback server and a real cache directory: the digest is checked on the bytes that
// reached the disk, a resumed transfer included, and bytes that do not match are never left where a start would serve
// them.

const WEIGHTS = Buffer.from("GGUF".repeat(4096));
const sha256Of = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

let server: Server;
let base = "";

beforeAll(async () => {
    // Honours a Range the way a model host does, so a resume appends rather than starts over.
    server = createServer((request, response) => {
        const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
        if (from >= WEIGHTS.length) {
            response.writeHead(416, { "content-range": `bytes */${WEIGHTS.length}` }).end();
            return;
        }
        const body = WEIGHTS.subarray(from);
        response.writeHead(from > 0 ? 206 : 200, { "content-length": String(body.length) });
        response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port answers address() with an AddressInfo, never a pipe name or null.
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

const cacheDir = async (): Promise<string> => {
    const dir = join(await mkdtemp(join(tmpdir(), "weights-")), "models");
    await mkdir(dir, { recursive: true });
    return dir;
};

const exists = async (path: string): Promise<boolean> =>
    stat(path).then(
        () => true,
        () => false,
    );

const pinned = (sha256: string): LocalModelSource => ({ url: `${base}/m.gguf`, file: "m.gguf", sha256 });

test("bytes that hash to the pin land in the cache and are trusted from then on without another read", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await ensureWeights(pinned(sha256Of(WEIGHTS)), destination);
    expect(await readFile(destination)).toEqual(WEIGHTS);
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), destination)).toBe(true);
    // Another pin is another file, whatever the name on disk says, and so are other bytes under the same name.
    expect(await weightsTrusted(pinned("0".repeat(64)), destination)).toBe(false);
    await writeFile(destination, "a custom GGUF that happens to share the name");
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), destination)).toBe(false);
});

test("bytes that do not hash to the pin are deleted and the download fails, saying so", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await expect(ensureWeights(pinned("0".repeat(64)), destination)).rejects.toThrow("did not match the checksum");
    expect(await exists(destination)).toBe(false);
    // The part goes too: resuming from bytes already known to be wrong would fail the same way forever.
    expect(await exists(`${destination}.part`)).toBe(false);
});

test("a resumed download is checked over the whole file, and a part longer than the file is started over", async () => {
    const resumed = join(await cacheDir(), "m.gguf");
    await writeFile(`${resumed}.part`, WEIGHTS.subarray(0, 5000));
    await ensureWeights(pinned(sha256Of(WEIGHTS)), resumed);
    expect(await readFile(resumed)).toEqual(WEIGHTS);

    const destination = join(await cacheDir(), "m.gguf");
    await writeFile(`${destination}.part`, Buffer.concat([WEIGHTS, Buffer.from("more")]));
    await ensureWeights(pinned(sha256Of(WEIGHTS)), destination);
    expect(await readFile(destination)).toEqual(WEIGHTS);
});

// A branch would hand a pinned pick other bytes than its digest names.
test("a pinned pick is asked of Hugging Face at its commit", async () => {
    const asked: string[] = [];
    stubGlobal("fetch", async (url: string) => {
        asked.push(url);
        return new Response("no", { status: 404 });
    });
    const source: LocalModelSource = { repo: "someone/some-GGUF", path: "sub dir/m.gguf", file: "m.gguf", revision: "a".repeat(40) };
    await expect(ensureWeights(source, join(await cacheDir(), "m.gguf"))).rejects.toThrow("someone/some-GGUF has no sub dir/m.gguf");
    expect(asked).toEqual([`https://huggingface.co/someone/some-GGUF/resolve/${"a".repeat(40)}/sub%20dir/m.gguf`]);
    unstubAllGlobals();
});

// A file fetched before the pin existed is read once, before its first start.
test("weights already on disk are held to the pin once: kept and recorded when they match, deleted when they do not", async () => {
    const dir = await cacheDir();
    const matching = join(dir, "m.gguf");
    await writeFile(matching, WEIGHTS);
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), matching)).toBe(false);
    await verifyWeights(pinned(sha256Of(WEIGHTS)), matching);
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), matching)).toBe(true);

    const other = join(await cacheDir(), "m.gguf");
    await writeFile(other, Buffer.from("not these weights"));
    await expect(verifyWeights(pinned(sha256Of(WEIGHTS)), other)).rejects.toThrow("did not match the checksum");
    expect(await exists(other)).toBe(false);
});

// DELETING A DOWNLOAD: the gigabytes a model took are given back on request, the part a stopped transfer left included,
// but never from under a connection that still runs on them.
describe("deleting a curated model's weights", () => {
    const model = LOCAL_MODEL_INSTANT.id;
    const seeded = async (): Promise<{ root: string; files: string[] }> => {
        const root = await mkdtemp(join(tmpdir(), "weights-root-"));
        const source = localModelSource({ model, context: LOCAL_MODEL_WINDOW_DEFAULT })!;
        const destination = localModelWeightsPath(root, source);
        const record = join(dirname(dirname(destination)), "model-digests", `${source.file}.sha256`);
        const files = [destination, `${destination}.part`, record];
        for (const file of files) {
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, "bytes");
        }
        return { root, files };
    };

    test("takes the file, its part and its digest record out of the cache", async () => {
        const { root, files } = await seeded();
        expect(await deleteLocalModelWeights(root, model, [])).toBeUndefined();
        for (const file of files) {
            expect(await exists(file)).toBe(false);
        }
    });

    test("refuses while a connection runs on those weights, and leaves them", async () => {
        const { root, files } = await seeded();
        const running = { id: "local", kind: "localmodel" as const, config: { model, context: "32768" as const } };
        expect(await deleteLocalModelWeights(root, model, [running])).toBe("in-use");
        expect(await exists(files[0]!)).toBe(true);
    });

    test("names only a curated model: a typed path is not this route's to delete", async () => {
        const root = await mkdtemp(join(tmpdir(), "weights-root-"));
        expect(await deleteLocalModelWeights(root, "someone/repo/../../escape.gguf", [])).toBe("unknown-model");
    });
});
