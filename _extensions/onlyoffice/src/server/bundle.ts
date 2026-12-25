import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { download, type DownloadFetch, DownloadRefused } from "@intentic/base/download";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { renameOver } from "@intentic/base/fs";
import type { BundlePin } from "./bundle-pin.js";
import { readTar, type TarBody } from "./tar.js";

// The browser engine's editor bundle on this machine's disk. It is fetched once per pin, every kept file hashed on the
// way in, and the tree becomes the one the listener serves only once all of it matched the pin: an interrupted or
// altered download is never half-served. In a sandbox it lives in the workspace's rebuildable cache, which the watcher
// ignores; on the desktop app, in the app's own cache.

export type BundleState =
    | { readonly state: "absent" }
    | { readonly state: "downloading"; readonly percent: number | undefined }
    // The archive is here and its files are being written: on a slow disk, or one a virus scanner reads along with, as
    // long as the download or longer.
    | { readonly state: "unpacking"; readonly percent: number }
    | { readonly state: "ready"; readonly dir: string }
    | { readonly state: "failed"; readonly detail: string };

export interface BundleDeps {
    // The directory pins are kept in, one subdirectory each; anything else found there is a pin no longer in use.
    readonly root: string;
    readonly pin: BundlePin;
    readonly log: (line: string) => void;
    readonly fetch?: DownloadFetch | undefined;
    // How long a download may receive nothing before it is taken for stalled; a test's own, shorter.
    readonly stallMs?: number | undefined;
}

// Written last, inside the tree, naming the digest it was verified against.
const MARKER = ".verified";

// Windows moves no folder while its virus scanner reads anything in it, and thousands of files were just written there:
// about half a minute of tries.
const MOVE_ATTEMPTS = 1200;

// A relative, forward-slash path that cannot leave the directory it is joined to.
export const isSafeRelative = (path: string): boolean =>
    path !== "" &&
    !path.includes("\0") &&
    !path.includes("\\") &&
    !path.startsWith("/") &&
    path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

// Where an archive entry is kept in the bundle, or undefined for one that is not kept or whose path cannot be trusted.
export const keptPath = (pin: BundlePin, entry: string): string | undefined => {
    if (!entry.startsWith(pin.stripPrefix)) {
        return undefined;
    }
    const inner = entry.slice(pin.stripPrefix.length);
    for (const [from, to] of pin.keep) {
        const kept = from.endsWith("/") ? inner.startsWith(from) && inner.length > from.length : inner === from;
        if (kept) {
            const path = `${to}${inner.slice(from.length)}`;
            return isSafeRelative(path) ? path : undefined;
        }
    }
    return undefined;
};

// The digest a pin names: each kept file's bundle path and sha256 (hex), one line each, in path order.
export const treeDigest = (files: ReadonlyMap<string, string>): string => {
    const hash = createHash("sha256");
    for (const path of [...files.keys()].sort()) {
        hash.update(`${path}\0${files.get(path) ?? ""}\n`);
    }
    return hash.digest("hex");
};

// The files a pin patches, with its patches made; each must find its text exactly once. `held` has them as they came.
const patchedFiles = (pin: BundlePin, held: ReadonlyMap<string, Buffer>): Map<string, string> => {
    const patched = new Map<string, string>();
    for (const patch of pin.patches) {
        const source = patched.get(patch.file) ?? held.get(patch.file)?.toString("utf8") ?? "";
        const at = source.indexOf(patch.find);
        if (at === -1 || source.includes(patch.find, at + 1)) {
            throw new Error(`the editor bundle's ${patch.file} no longer reads as its patch expects (${patch.why})`);
        }
        patched.set(patch.file, `${source.slice(0, at)}${patch.replace}${source.slice(at + patch.find.length)}`);
    }
    return patched;
};

// Writes one entry's bytes to `target` and answers their sha256.
const writeHashed = async (body: TarBody, target: string): Promise<string> => {
    await mkdir(dirname(target), { recursive: true });
    const hash = createHash("sha256");
    await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
            for await (const chunk of chunks) {
                hash.update(chunk);
                yield chunk;
            }
        },
        createWriteStream(target),
    );
    return hash.digest("hex");
};

export class BundleStore {
    private current: BundleState = { state: "absent" };
    private inspected: Promise<void> | undefined;
    private fetching: Promise<void> | undefined;

    constructor(private readonly deps: BundleDeps) {}

    // The segment the tree is served under, /bundle/<id>/.
    get pinId(): string {
        return this.deps.pin.id;
    }

    private get dir(): string {
        return join(this.deps.root, this.deps.pin.id);
    }

    private get partial(): string {
        return `${this.dir}.partial`;
    }

    // Where things stand, as last known; `load` first for the answer the disk gives.
    state(): BundleState {
        return this.current;
    }

    // Reads the disk once: this pin's verified tree is ready at once. An interrupted download and every other pin's tree
    // are removed, since nothing will serve them again.
    async load(): Promise<BundleState> {
        // A look that failed is taken again by the next ask rather than remembered.
        this.inspected ??= this.inspect().catch((error: unknown) => {
            this.inspected = undefined;
            throw error;
        });
        await this.inspected;
        return this.current;
    }

    // Starts the download unless the tree is here or already on its way, and answers where things stand right after.
    async ensure(): Promise<BundleState> {
        await this.load();
        if (this.fetching === undefined && (this.current.state === "absent" || this.current.state === "failed")) {
            this.current = { state: "downloading", percent: 0 };
            this.fetching = this.fetchTree().finally(() => {
                this.fetching = undefined;
            });
        }
        return this.current;
    }

    // Settles when the download in flight, if any, has ended.
    async settled(): Promise<BundleState> {
        await this.fetching;
        return this.current;
    }

    private async inspect(): Promise<void> {
        const { root, pin, log } = this.deps;
        await mkdir(root, { recursive: true });
        for (const entry of await readdir(root)) {
            if (entry !== pin.id) {
                log(`removing ${entry} from the editor bundle cache: not the pinned bundle`);
                await rm(join(root, entry), { recursive: true, force: true });
            }
        }
        let marker: string | undefined;
        try {
            marker = (await readFile(join(this.dir, MARKER), "utf8")).trim();
        } catch (error) {
            if (errnoCode(error) !== "ENOENT") {
                throw error;
            }
        }
        if (marker === pin.digest) {
            this.current = { state: "ready", dir: this.dir };
            return;
        }
        // A tree without its marker (or with another digest's) was never finished here; it goes.
        await rm(this.dir, { recursive: true, force: true });
    }

    // The archive, whole on the disk before anything of it is unpacked. A connection that stalls or breaks is opened
    // again: codeload ignores the range it is asked from, so that is the archive from its start.
    private async fetchArchive(archive: string): Promise<void> {
        const { pin, fetch, stallMs } = this.deps;
        const onProgress = (received: number): void => {
            const percent = pin.approximateBytes > 0 ? Math.min(99, Math.floor((received / pin.approximateBytes) * 100)) : undefined;
            this.current = { state: "downloading", percent };
        };
        try {
            await download(pin.url, archive, { resume: true, onProgress, fetch, stallMs });
        } catch (error) {
            throw error instanceof DownloadRefused ? new Error(`the download answered ${error.status}`, { cause: error }) : error;
        }
    }

    private async fetchTree(): Promise<void> {
        const { pin, log } = this.deps;
        log(`downloading the editor bundle ${pin.id}`);
        try {
            await rm(this.partial, { recursive: true, force: true });
            const archive = join(this.partial, "archive.tar.gz");
            await this.fetchArchive(archive);
            this.current = { state: "unpacking", percent: 0 };
            const files = new Map<string, string>();
            // Kept off the disk until they are patched: Windows' virus scanner reads a file again before it lets anyone
            // open it, and reading these few back took up to ten seconds (2026-12-25).
            const toPatch = new Set(pin.patches.map((patch) => patch.file));
            const held = new Map<string, Buffer>();
            const gunzip = createGunzip();
            const compressed = createReadStream(archive).on("error", (error) => gunzip.destroy(error));
            await readTar(compressed.pipe(gunzip), async (entry, body) => {
                const path = entry.type === "file" ? keptPath(pin, entry.name) : undefined;
                if (path !== undefined) {
                    if (toPatch.has(path)) {
                        const bytes = Buffer.concat(await Array.fromAsync(body));
                        held.set(path, bytes);
                        files.set(path, createHash("sha256").update(bytes).digest("hex"));
                    } else {
                        files.set(path, await writeHashed(body, join(this.partial, path)));
                    }
                    this.current = { state: "unpacking", percent: Math.min(99, Math.floor((files.size / pin.files) * 100)) };
                }
            });
            if (files.size !== pin.files || treeDigest(files) !== pin.digest) {
                throw new Error(`the downloaded files do not match the pinned bundle (${files.size} of ${pin.files} files)`);
            }
            await rm(archive);
            for (const [path, source] of patchedFiles(pin, held)) {
                const target = join(this.partial, path);
                await mkdir(dirname(target), { recursive: true });
                await writeFile(target, source);
            }
            await writeFile(join(this.partial, MARKER), `${pin.digest}\n`);
            await renameOver(this.partial, this.dir, MOVE_ATTEMPTS);
            this.current = { state: "ready", dir: this.dir };
            log(`editor bundle ${pin.id} ready: ${files.size} files`);
        } catch (error) {
            const detail = errorMessage(error);
            this.current = { state: "failed", detail: `The editor could not be downloaded: ${detail}.` };
            log(`editor bundle download failed: ${detail}`);
            await rm(this.partial, { recursive: true, force: true }).catch((cleanup: Error) => {
                log(`could not remove the partial editor bundle: ${cleanup.message}`);
            });
        }
    }
}
