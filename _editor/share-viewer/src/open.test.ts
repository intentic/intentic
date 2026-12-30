import {
    base64UrlToBytes,
    bytesToBase64Url,
    ISHARE_CHUNK_BYTES,
    ishareManifestBlobId,
    ishareMasterKey,
    isharePasswordCheck,
    isharePasswordCheckDigest,
    isharePasswordKey,
    ishareSeal,
    newContentKey,
    newLinkSecret,
    newPasswordSalt,
    newShareId,
} from "@intentic/sandbox-contract/protocol/crypto/ishare";
import type { ShareManifest } from "@intentic/sandbox-contract/schemas/share-link";
import type { SharePass, ShareViewerStatus } from "@intentic/api-contract/ingress/share-schemas";
import { type ByteRange, ShareApiError, type ShareApi } from "./api";
import { filesReader, OpenError, openFile, openManifest, WHOLE_MAX_BYTES } from "./open";
import { createShareSession, type LiveStatus } from "./session";

// The open pipeline against blobs sealed the way the sandbox seals them (ishareSeal), served by a stand-in for the
// share host that honours Range the way the platform does, or ignores it the way a careless proxy might.

interface Host {
    readonly api: ShareApi;
    readonly ranges: ByteRange[];
}

const hostOf = (
    blobs: ReadonlyMap<string, Uint8Array>,
    options: { readonly ignoreRange?: boolean; readonly status?: ShareViewerStatus; readonly unlock?: (check: string) => SharePass } = {},
): Host => {
    const ranges: ByteRange[] = [];
    const api: ShareApi = {
        status: async () => options.status ?? { state: `unknown` },
        unlock: async (check) => {
            if (options.unlock === undefined) {
                throw new ShareApiError(`bad-request`);
            }
            return options.unlock(check);
        },
        emailCode: async () => undefined,
        emailVerify: async () => {
            throw new ShareApiError(`wrong-code`);
        },
        google: async () => {
            throw new ShareApiError(`not-invited`);
        },
        blob: async (blobId, request = {}) => {
            const blob = blobs.get(blobId);
            if (blob === undefined) {
                throw new ShareApiError(`not-found`);
            }
            if (request.range === undefined || options.ignoreRange === true) {
                return new Response(blob.slice(), { status: 200 });
            }
            ranges.push(request.range);
            return new Response(blob.slice(request.range.start, request.range.end), { status: 206 });
        },
        report: async () => undefined,
    };
    return { api, ranges };
};

const id = newShareId();
const secret = newLinkSecret();
const master = ishareMasterKey({ id, secret });
// The key a version's files are sealed under, which its manifest carries.
const content = newContentKey();
const bytesOf = (length: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at * 7 + 3) % 253);

const manifestOf = (files: ShareManifest[`files`]): ShareManifest => ({
    suite: `ishare/1`,
    version: 1,
    kind: `file`,
    title: `Quarterly plan`,
    createdAt: 1,
    updatedAt: 1,
    entry: files[0]?.path ?? `a.txt`,
    key: bytesToBase64Url(content),
    files,
});

describe(`opening a shared file`, () => {
    it(`opens a small file fetched whole, and an empty one`, async () => {
        const plain = bytesOf(ISHARE_CHUNK_BYTES * 2 + 17);
        const { api, ranges } = hostOf(new Map([[`f1`, ishareSeal(master, `f1`, plain)]]));
        const progress: number[] = [];
        const opened = await openFile({ api, key: master }, { blob: `f1`, size: plain.length }, { onProgress: (done) => progress.push(done) });
        expect(opened).toEqual(plain);
        expect(ranges).toHaveLength(0);
        expect(progress.at(-1)).toBe(plain.length);
        const { api: bare } = hostOf(new Map([[`empty`, ishareSeal(master, `empty`, new Uint8Array())]]));
        expect(await openFile({ api: bare, key: master }, { blob: `empty`, size: 0 })).toEqual(new Uint8Array());
    });

    it(`opens a large file by ranges, chunk by chunk, and reports its progress`, async () => {
        const plain = bytesOf(WHOLE_MAX_BYTES + ISHARE_CHUNK_BYTES * 40 + 999);
        const { api, ranges } = hostOf(new Map([[`big`, ishareSeal(master, `big`, plain)]]));
        const progress: number[] = [];
        const opened = await openFile({ api, key: master }, { blob: `big`, size: plain.length }, { onProgress: (done) => progress.push(done) });
        expect(opened).toEqual(plain);
        expect(ranges.length).toBeGreaterThan(2);
        // The first range starts at the header; together they cover the blob without a gap.
        const sorted = ranges.toSorted((a, b) => a.start - b.start);
        expect(sorted[0]?.start).toBe(0);
        sorted.slice(1).forEach((range, at) => expect(range.start).toBe(sorted[at]?.end ?? -1));
        expect(progress.at(-1)).toBe(plain.length);
    });

    it(`fetches a range again when its connection drops while the bytes arrive, and gives up after a few tries`, async () => {
        const plain = bytesOf(WHOLE_MAX_BYTES + ISHARE_CHUNK_BYTES * 3);
        const { api } = hostOf(new Map([[`big`, ishareSeal(master, `big`, plain)]]));
        let drops = 2;
        let asked = 0;
        const flaky: ShareApi = {
            ...api,
            blob: async (blobId, request) => {
                asked += 1;
                drops -= 1;
                // The answer's headers are in and its body breaks off, as a phone losing its signal sees it.
                return drops >= 0 ? new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError(`dropped`)) }), { status: 206 }) : api.blob(blobId, request);
            },
        };
        expect(await openFile({ api: flaky, key: master }, { blob: `big`, size: plain.length })).toEqual(plain);
        drops = Number.POSITIVE_INFINITY;
        asked = 0;
        await expect(openFile({ api: flaky, key: master }, { blob: `big`, size: plain.length })).rejects.toMatchObject({ code: `network` });
        expect(asked).toBe(3);
    });

    it(`opens a large file from a host that ignores Range`, async () => {
        const plain = bytesOf(WHOLE_MAX_BYTES + ISHARE_CHUNK_BYTES * 3);
        const { api } = hostOf(new Map([[`big`, ishareSeal(master, `big`, plain)]]), { ignoreRange: true });
        expect(await openFile({ api, key: master }, { blob: `big`, size: plain.length })).toEqual(plain);
    });

    it(`refuses a blob with a changed byte, whole or ranged`, async () => {
        for (const size of [ISHARE_CHUNK_BYTES * 2, WHOLE_MAX_BYTES + ISHARE_CHUNK_BYTES * 2]) {
            const blob = ishareSeal(master, `f`, bytesOf(size));
            blob[blob.length - 40] = (blob.at(-40) ?? 0) ^ 1;
            const { api } = hostOf(new Map([[`f`, blob]]));
            await expect(openFile({ api, key: master }, { blob: `f`, size })).rejects.toBeInstanceOf(OpenError);
        }
    });

    it(`refuses one file's bytes handed out as another's`, async () => {
        const plain = bytesOf(1000);
        // The host answers blob `b` with the bytes sealed as `a`: the blob id is in the key, so it does not open.
        const { api } = hostOf(new Map([[`b`, ishareSeal(master, `a`, plain)]]));
        await expect(openFile({ api, key: master }, { blob: `b`, size: plain.length })).rejects.toMatchObject({ reason: `sealed` });
    });

    it(`refuses a blob cut short or of another size than the manifest says`, async () => {
        const plain = bytesOf(ISHARE_CHUNK_BYTES + 10);
        const blob = ishareSeal(master, `f`, plain);
        const { api } = hostOf(new Map([[`f`, blob.subarray(0, blob.length - 5)]]));
        await expect(openFile({ api, key: master }, { blob: `f`, size: plain.length })).rejects.toBeInstanceOf(OpenError);
        const { api: longer } = hostOf(new Map([[`f`, blob]]));
        await expect(openFile({ api: longer, key: master }, { blob: `f`, size: plain.length + 1 })).rejects.toBeInstanceOf(OpenError);
    });

    it(`opens the manifest, and refuses it under another link's key`, async () => {
        const manifest = manifestOf([{ path: `notes.md`, type: `text/markdown`, size: 3, blob: `f1` }]);
        const blob = ishareSeal(master, `manifest-1`, new TextEncoder().encode(JSON.stringify(manifest)));
        const { api } = hostOf(new Map([[`manifest-1`, blob]]));
        const opened = await openManifest({ api, key: master }, `manifest-1`);
        expect(opened).toEqual(manifest);
        // Its files open under the content key it carries, not the master.
        expect(filesReader({ api, key: master }, opened).key).toEqual(content);
        const other = ishareMasterKey({ id, secret: newLinkSecret() });
        await expect(openManifest({ api, key: other }, `manifest-1`)).rejects.toMatchObject({ reason: `sealed` });
    });

    it(`refuses an authenticated file or a different version as the manifest`, async () => {
        const plain = new TextEncoder().encode(JSON.stringify(manifestOf([{ path: `plan.txt`, type: `text/plain`, size: 2, blob: `f1-0` }])));
        for (const blob of [`f1-0`, `manifest-2`]) {
            const { api } = hostOf(new Map([[blob, ishareSeal(master, blob, plain)]]));
            await expect(openManifest({ api, key: master }, blob)).rejects.toMatchObject({ reason: `manifest` });
        }
    });
});

describe(`a password share`, () => {
    const live = (passwordSalt: Uint8Array): LiveStatus => ({
        state: `live`,
        id,
        suite: `ishare/1`,
        version: 1,
        gate: `password`,
        manifest: null,
        passwordSalt: bytesToBase64Url(passwordSalt),
        googleClientId: null,
        sender: { name: `Ana`, email: null },
        updatedAt: 1,
        expiresAt: null,
    });

    it(`refuses an invalid salt without throwing during password entry`, async () => {
        const { api } = hostOf(new Map(), { status: live(new Uint8Array(1)) });
        const session = createShareSession({ id, secret }, api);
        await session.start();
        expect(await session.unlock(`anything`, () => undefined)).toEqual({ ok: false, code: `unexpected` });
    });

    it(`offers a retry if access changes or the manifest download breaks while opening`, async () => {
        const { api } = hostOf(new Map(), { status: { ...live(newPasswordSalt()), state: `live`, gate: `none`, manifest: `manifest-1` } });
        for (const code of [`pass-required`, `not-found`, `gone`, `interrupted`] as const) {
            const session = createShareSession({ id, secret }, {
                ...api,
                blob: async () => {
                    if (code === `interrupted`) {
                        return new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError(`dropped`)) }));
                    }
                    throw new ShareApiError(code);
                },
            });
            await session.start();
            expect(session.state.value.kind).toBe(`unreachable`);
        }
    });

    it(`opens the new version's bytes after signing in again with an unchanged path`, async () => {
        const status = { ...live(newPasswordSalt()), state: `live`, gate: `sign-in`, passwordSalt: null } as const;
        const blobs = new Map<string, Uint8Array>();
        const { api } = hostOf(blobs, { status });
        let version = 0;
        const session = createShareSession({ id, secret }, {
            ...api,
            emailVerify: async () => ({ pass: `pass`, manifest: ishareManifestBlobId(++version), expiresAt: 2 }),
        });
        await session.start();
        for (const v of [1, 2]) {
            const file = { path: `plan.txt`, type: `text/plain`, size: 1, blob: `f${v}-0` };
            const manifest = ishareManifestBlobId(v);
            blobs.set(manifest, ishareSeal(master, manifest, new TextEncoder().encode(JSON.stringify({ ...manifestOf([file]), version: v }))));
            blobs.set(file.blob, ishareSeal(content, file.blob, new Uint8Array([v])));
            await session.emailVerify(`ana@example.org`, `000000`);
            expect(await session.file(file)).toEqual(new Uint8Array([v]));
        }
    });

    it(`opens with the right password and not with a wrong one`, async () => {
        const salt = newPasswordSalt();
        const passwordKey = await isharePasswordKey({ id, password: `correct horse`, salt });
        const digest = bytesToBase64Url(isharePasswordCheckDigest(isharePasswordCheck(id, passwordKey)));
        const passwordMaster = ishareMasterKey({ id, secret, passwordKey });
        const manifestId = ishareManifestBlobId(1);
        const manifest = manifestOf([{ path: `plan.pdf`, type: `application/pdf`, size: 4, blob: `f1` }]);
        const blobs = new Map([[manifestId, ishareSeal(passwordMaster, manifestId, new TextEncoder().encode(JSON.stringify(manifest)))]]);
        // The platform keeps only the check's digest and compares what a visitor presents against it.
        const host = hostOf(blobs, {
            status: live(salt),
            unlock: (check) => {
                const presented = base64UrlToBytes(check);
                if (presented === undefined || bytesToBase64Url(isharePasswordCheckDigest(presented)) !== digest) {
                    throw new ShareApiError(`wrong-password`);
                }
                return { pass: `pass-1`, manifest: manifestId, expiresAt: 2 };
            },
        });
        const session = createShareSession({ id, secret }, host.api);
        await session.start();
        expect(session.state.value.kind).toBe(`password`);

        expect(await session.unlock(`wrong horse`, () => undefined)).toEqual({ ok: false, code: `wrong-password` });
        expect(session.state.value.kind).toBe(`password`);

        const fractions: number[] = [];
        expect(await session.unlock(`correct horse`, (fraction) => fractions.push(fraction))).toEqual({ ok: true });
        expect(fractions.at(-1)).toBe(1);
        expect(session.state.value).toMatchObject({ kind: `open`, manifest: { title: `Quarterly plan` } });
        // allow(timing-hazards): two real scrypt stretches at the production cost, about a second each on a slow runner
    }, 30_000);
});
