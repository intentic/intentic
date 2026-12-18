import { decideChunkReload, type ChunkReloadDeps } from "./chunkRecovery";

// Origin-aware chunk recovery: a dead app.intentic.dev (Cloudflare 530, 502–599, network error) must never reload the
// page into the same cached shell, while a genuine redeploy (404 or a different buildId) still reloads once.

const deps = (over: Partial<ChunkReloadDeps> = {}): ChunkReloadDeps => ({
    online: () => true,
    runningBuild: () => `1700000000000`,
    probeBuild: jest.fn(async () => ({ status: 200, buildId: `1700000000000` })),
    noteOutageStatus: jest.fn(),
    noteUnreachable: jest.fn(),
    ...over,
});

describe(`decideChunkReload`, () => {
    it(`skips reloading immediately when the browser reports offline`, async () => {
        const d = deps({ online: () => false });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: false }, d)).toBe(`skip`);
        expect(d.noteUnreachable).toHaveBeenCalledTimes(1);
        expect(d.probeBuild).not.toHaveBeenCalled();
    });

    it(`reloads immediately without probing when Resource Timing saw a 404/410`, async () => {
        const d = deps();
        expect(await decideChunkReload({ hasMissingAsset: true, hasOutageAsset: false }, d)).toBe(`reload`);
        expect(d.probeBuild).not.toHaveBeenCalled();
    });

    it.each([500, 502, 503, 504, 522, 530])(`skips reloading and reports the outage when build.json answers %i`, async (status) => {
        const d = deps({ probeBuild: jest.fn(async () => ({ status })) });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: true }, d)).toBe(`skip`);
        expect(d.noteOutageStatus).toHaveBeenCalledWith(status);
    });

    it(`skips reloading and marks unreachable when probing build.json throws`, async () => {
        const d = deps({
            probeBuild: jest.fn(async () => {
                throw new TypeError(`Failed to fetch`);
            }),
        });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: false }, d)).toBe(`skip`);
        expect(d.noteUnreachable).toHaveBeenCalledTimes(1);
    });

    it(`reloads when build.json answers with a different build (redeploy or newer edge copy)`, async () => {
        const d = deps({ probeBuild: jest.fn(async () => ({ status: 200, buildId: `1700000009999` })) });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: true }, d)).toBe(`reload`);
        expect(d.noteOutageStatus).not.toHaveBeenCalled();
    });

    it(`retries the dynamic import once without reloading when build.json answers with the same build`, async () => {
        const d = deps({ probeBuild: jest.fn(async () => ({ status: 200, buildId: `1700000000000` })) });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: false }, d)).toBe(`retry`);
    });

    it(`falls back to reloading when build.json is absent on a host that does not serve it`, async () => {
        const d = deps({ probeBuild: jest.fn(async () => ({ status: 404 })) });
        expect(await decideChunkReload({ hasMissingAsset: false, hasOutageAsset: false }, d)).toBe(`reload`);
    });
});
