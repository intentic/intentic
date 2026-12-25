import { appSaves } from "../../../testing/appSaves";
import { SHARED_SCOPE } from "../../../app/workspaceScope";
import * as actualRoutes from "../../../client/sandbox/useDaemonRoutes";

let tickets = true;
const realRoutes = { ...actualRoutes };
// allow(editor-module-mock): which routes the sandbox on screen has, its bytes and its tickets; only the daemon stands in.
jest.doMock("../../../client/sandbox/useDaemonRoutes", () => ({ ...realRoutes, supportsRoute: () => tickets }));
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxBlob: async () => new Blob([`a`]) }));
jest.doMock("../../../models/workspace/files/mediaUrl", () => ({ mediaUrl: async () => `https://sandbox-1.example/media?ticket=t-1` }));
const { downloadEntries } = await import("./downloadEntries");

it.each([
    [`from the address its ticket opens`, true],
    [`from its bytes, where the sandbox gives no tickets`, false],
])(`saves a file under its own name in the Android app, %s`, async (_, given) => {
    tickets = given;
    expect(await appSaves(() => downloadEntries([{ path: `docs/plan b.md`, type: `file` }], SHARED_SCOPE))).toEqual([`plan b.md`]);
});
