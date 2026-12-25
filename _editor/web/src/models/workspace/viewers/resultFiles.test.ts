import { appSaves } from "../../../testing/appSaves";

const asked: string[] = [];
// allow(editor-module-mock): a result's bytes come over the sandbox on screen's raw client; only the daemon stands in.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({
    sandboxBlob: async (path: string) => {
        asked.push(path);
        return new Blob([`%PDF`]);
    },
}));
const { saveResult } = await import("./resultFiles");

it(`saves a result under its file's own name, in the Android app too`, async () => {
    expect(await appSaves(() => saveResult(`cnv-1`, `out/Q3 report.pdf`))).toEqual([`Q3 report.pdf`]);
    expect(asked).toEqual([`/agents/cnv-1/documents/raw?path=out%2FQ3+report.pdf`]);
});
