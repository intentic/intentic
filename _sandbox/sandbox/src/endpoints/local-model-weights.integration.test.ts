import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join,dirname } from "node:path";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { LOCAL_MODEL_INSTANT, LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { type LocalModelSource, localModelSource, localModelWeightsPath } from "./local-model.js";
import { deleteLocalModelWeights, ensureWeights, verifyWeights, weightsTrusted } from "./local-model-weights.js";

// A pinned download against a real loopback server and a real cache directory: the digest is checked on the bytes that
// reached the disk, a resumed transfer included, and bytes that do not match are never left where a start would serve
// them. Hugging Face is the same transfer at an address of its own, asked here through a stubbed fetch.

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
    // Another pin is another file, whatever the name on disk says.
    expect(await weightsTrusted(pinned("0".repeat(64)), destination)).toBe(false);
});

test("bytes that do not hash to the pin are deleted and the download fails, saying so", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await expect(ensureWeights(pinned("0".repeat(64)), destination)).rejects.toThrow(
        "m.gguf did not match the checksum published for it, so it was deleted rather than served; press Update to download it again.",
    );
    expect(await exists(destination)).toBe(false);
    // The part goes too: resuming from bytes already known to be wrong would fail the same way forever.
    expect(await exists(`${destination}.part`)).toBe(false);
});

test("a resumed download is checked over the whole file, the part already on disk included", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await writeFile(`${destination}.part`, WEIGHTS.subarray(0, 5000));
    await ensureWeights(pinned(sha256Of(WEIGHTS)), destination);
    expect(await readFile(destination)).toEqual(WEIGHTS);
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), destination)).toBe(true);
});

test("a part longer than the file is started over within the same download", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await writeFile(`${destination}.part`, Buffer.concat([WEIGHTS, Buffer.from("more")]));
    await ensureWeights(pinned(sha256Of(WEIGHTS)), destination);
    expect(await readFile(destination)).toEqual(WEIGHTS);
});

describe("weights from Hugging Face", () => {
    const asked: string[] = [];
    const answering = (status: number): void => {
        asked.length = 0;
        stubGlobal("fetch", async (url: string) => {
            asked.push(url);
            return new Response(status === 200 ? WEIGHTS : "no", { status });
        });
    };
    afterEach(() => unstubAllGlobals());

    test("a pinned pick is asked for at its commit, a typed path at the default branch", async () => {
        answering(200);
        const destination = join(await cacheDir(), "m.gguf");
        await ensureWeights({ repo: "someone/some-GGUF", path: "sub dir/m.gguf", file: "m.gguf", revision: "a".repeat(40), sha256: sha256Of(WEIGHTS) }, destination);
        expect(await readFile(destination)).toEqual(WEIGHTS);
        await ensureWeights({ repo: "someone/some-GGUF", path: "m.gguf", file: "m.gguf" }, join(await cacheDir(), "m.gguf"));
        expect(asked).toEqual([
            `https://huggingface.co/someone/some-GGUF/resolve/${"a".repeat(40)}/sub%20dir/m.gguf`,
            "https://huggingface.co/someone/some-GGUF/resolve/main/m.gguf",
        ]);
    });

    test("a path the repository does not have is said as that, any other refusal with its status", async () => {
        const source: LocalModelSource = { repo: "someone/some-GGUF", path: "nope.gguf", file: "nope.gguf" };
        const destination = join(await cacheDir(), "nope.gguf");
        answering(404);
        await expect(ensureWeights(source, destination)).rejects.toThrow("someone/some-GGUF has no nope.gguf, check the model path on the card.");
        answering(401);
        await expect(ensureWeights(source, destination)).rejects.toThrow("Hugging Face answered 401 for someone/some-GGUF");
        expect(await exists(destination)).toBe(false);
    });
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

// A verdict is about bytes, not a name: a same-named file from somewhere else must be read again.
test("a verified file replaced under the same name is no longer trusted", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    await ensureWeights(pinned(sha256Of(WEIGHTS)), destination);
    await writeFile(destination, Buffer.from("a custom GGUF that happens to share the name"));
    expect(await weightsTrusted(pinned(sha256Of(WEIGHTS)), destination)).toBe(false);
});

test("an unpinned source has nothing to be held to and is served as fetched", async () => {
    const destination = join(await cacheDir(), "m.gguf");
    const unpinned: LocalModelSource = { url: `${base}/m.gguf`, file: "m.gguf" };
    await ensureWeights(unpinned, destination);
    expect(await weightsTrusted(unpinned, destination)).toBe(true);
    await verifyWeights(unpinned, destination);
    expect(await readFile(destination)).toEqual(WEIGHTS);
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

    test("a connection on other weights does not hold these back", async () => {
        const { root } = await seeded();
        const other = LOCAL_MODELS.find((choice) => choice.id !== model)!.id;
        expect(await deleteLocalModelWeights(root, model, [{ id: "other", kind: "localmodel", config: { model: other, context: "32768" as const } }])).toBeUndefined();
    });

    test("names only a curated model: a typed path is not this route's to delete", async () => {
        const root = await mkdtemp(join(tmpdir(), "weights-root-"));
        expect(await deleteLocalModelWeights(root, "someone/repo/../../escape.gguf", [])).toBe("unknown-model");
    });
});
