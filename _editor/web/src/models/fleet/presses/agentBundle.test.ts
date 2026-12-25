import { appSaves } from "../../../testing/appSaves";

// allow(editor-module-mock): the bundle is one raw read of the sandbox on screen; only the daemon stands in.
jest.doMock("../../../client/sandbox/sandboxRaw", () => ({ sandboxRaw: async () => ({ timeline: [] }) }));
const { downloadBundle } = await import("./agentBundle");

it(`saves a conversation's bundle under its id, in the Android app too`, async () => {
    expect(await appSaves(() => downloadBundle(`cnv-1`))).toEqual([`cnv-1-bundle.json`]);
});
