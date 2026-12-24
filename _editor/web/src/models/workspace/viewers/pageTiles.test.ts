import "@intentic/testing/dom";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";

// What a tile asks the sandbox for: a page's picture in the look on screen, from the copy the chat reads, once until
// the page changes, and nothing more of one the sandbox says it cannot draw.
const asked: string[] = [];
let answer = async (): Promise<Blob> => new Blob([`webp`]);
jest.doMock(`../../../client/sandbox/sandboxClient`, () => ({
    sandboxBlob: (route: string) => {
        asked.push(route);
        return answer();
    },
}));
const { forgetPageTile, pagePicture } = await import(`./pageTiles`);

let made = 0;
const before = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
beforeAll(() => Object.assign(URL, { createObjectURL: () => `blob:tile-${(made += 1)}`, revokeObjectURL: () => undefined }));
afterAll(() => Object.assign(URL, before));

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
const scope = { agent: `calm-wren-aa11` };

it(`asks once for a page's picture, from the chat's own copy, and again only once it is told the page changed`, async () => {
    expect(pagePicture(scope, `site/index.html`, `dark`, `strip`)).toBeUndefined();
    await settled();
    expect(pagePicture(scope, `site/index.html`, `dark`, `strip`)?.url).toMatch(/^blob:/u);
    expect(asked).toEqual([`/pages/picture?path=site%2Findex.html&appearance=dark&size=strip&agent=calm-wren-aa11`]);
    forgetPageTile(scope, `site/index.html`);
    pagePicture(scope, `site/index.html`, `dark`, `strip`);
    expect(asked).toHaveLength(2);
    // The artifacts folder is one for every copy.
    pagePicture(scope, `${ARTIFACTS_DIR}audit/index.html`, `light`, `large`);
    expect(asked.at(-1)).not.toContain(`agent=`);
    await settled();
});

it(`takes a page with nothing to draw, or a sandbox from before there were pictures, as the last word`, async () => {
    answer = async () => {
        throw new SandboxHttpError(404, `not found`);
    };
    pagePicture({}, `app/index.html`, `dark`, `strip`);
    await settled();
    expect(pagePicture({}, `app/index.html`, `dark`, `strip`)).toEqual({ url: undefined });
});
