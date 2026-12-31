import { filesDaemon } from "./files-daemon.testing.js";
import { FILES_RULES, type FilesPlace, filesWorld } from "./files-rules.testing.js";

// The rules of the workspace's file routes, held to by the daemon alone: how every file is served while filesd is off, down
// or leaves a request to it. files-beside-netd.integration.test.ts holds filesd to the same ones.

let place: FilesPlace;

beforeAll(async () => {
    const world = await filesWorld();
    const { app } = filesDaemon(world.root, world.history);
    place = { ...world, beside: false, send: async (path, init) => app.request(path, init) };
});
afterAll(() => place.remove());

for (const { name, run } of FILES_RULES) {
    test(`${name}`, async () => {
        await expect(run(place)).resolves.toBeUndefined();
    });
}
