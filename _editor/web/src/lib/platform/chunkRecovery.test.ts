import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { decideChunkReload } from "./chunkRecovery";
import { platformHealth } from "./platformHealth";

// Origin-aware chunk recovery: a dead app.intentic.dev (Cloudflare 530, 502–599, network error) must never reload the
// page into the same cached shell, while a genuine redeploy (404 or a different buildId) still reloads once.

const RUNNING = `1700000000000`;
const probe = jest.fn<() => Promise<Response>>();
const build = (buildId: string) => async (): Promise<Response> => Response.json({ buildId });
const nothingSeen = { hasMissingAsset: false, hasOutageAsset: false };

beforeEach(() => {
    Object.assign(import.meta.env, { BUILD_ID: RUNNING });
    platformHealth.noteStatus(200);
    probe.mockReset();
    stubGlobal(`fetch`, probe);
});
afterEach(() => {
    Reflect.deleteProperty(import.meta.env, `BUILD_ID`);
    platformHealth.noteStatus(200);
    unstubAllGlobals();
});

it.each<[string, () => Promise<Response>, Awaited<ReturnType<typeof decideChunkReload>>, boolean]>([
    [`an outage status`, async () => new Response(null, { status: 530 }), `skip`, true],
    [`nothing at all`, () => Promise.reject(new TypeError(`Failed to fetch`)), `skip`, true],
    [`another build, a redeploy`, build(`1700000009999`), `reload`, false],
    [`the same build, a blip`, build(RUNNING), `retry`, false],
    [`404, from a host that serves no build.json`, async () => new Response(null, { status: 404 }), `reload`, false],
    [`no readable build`, async () => new Response(`<html>`), `retry`, false],
])(`when build.json answers %s, the chunk's failure means %s`, async (_what, answers, decision, down) => {
    probe.mockImplementation(answers);
    expect(await decideChunkReload(nothingSeen)).toBe(decision);
    expect(platformHealth.down.value).toBe(down);
});

it(`needs no probe for a file the origin said is gone, nor in a browser that says it is offline`, async () => {
    expect(await decideChunkReload({ ...nothingSeen, hasMissingAsset: true })).toBe(`reload`);
    stubGlobal(`navigator`, { onLine: false });
    expect(await decideChunkReload({ ...nothingSeen, hasMissingAsset: true })).toBe(`skip`);
    expect(platformHealth.down.value).toBe(true);
    expect(probe).not.toHaveBeenCalled();
});
