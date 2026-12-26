// What a refused rendition says about its picture: gone, or only not drawn small.
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { GONE, UNJUDGED } from "./shotLook";

jest.doMock("../../../../models/workspace/home/thumbnails", () => ({
    renditionBlob: async (_scope: unknown, path: string) => {
        throw new SandboxHttpError(Number(path), `refused`);
    },
    forgetPicture: () => {},
}));

const { shotLook } = await import("./shotLooks");

it(`calls a picture gone when there is nothing to draw, never when the daemon only draws no rendition of it`, async () => {
    const statuses = [`400`, `403`, `404`, `412`, `413`, `415`];
    for (const status of statuses) {
        expect(shotLook(undefined, status)).toBeUndefined();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(statuses.map((status) => shotLook(undefined, status))).toEqual([GONE, GONE, GONE, GONE, UNJUDGED, UNJUDGED]);
});
