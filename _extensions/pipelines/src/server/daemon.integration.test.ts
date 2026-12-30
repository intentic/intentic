import { type FakeExtension, fakeExtensionApi, type FakeManifest } from "@intentic/extension-api/testing";
import manifestFile from "../../intentic-extension.json";
import { daemonOf } from "./daemon.js";

// SAFETY: the manifest as this extension ships it (server.integration.test.ts).
const manifest = manifestFile as FakeManifest;
const running: FakeExtension[] = [];
afterEach(async () => {
    await Promise.all(running.splice(0).map((fake) => fake.dispose()));
});

// Which conversations are filed, off a daemon that answers the archive as `answer` does.
const archivedIds = async (answer: (asked: URLSearchParams) => unknown): Promise<readonly string[]> => {
    const fake = await fakeExtensionApi({
        manifest,
        daemon: (request) => {
            const { pathname, searchParams } = new URL(request.url);
            return pathname === "/agents/archived" ? Response.json(answer(searchParams)) : undefined;
        },
    });
    running.push(fake);
    return daemonOf(fake.api.daemon).archivedIds();
};

const card = (id: string) => ({
    id,
    status: "idle",
    provider: "claude",
    harness: "native",
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    updatedAt: 1,
});

test("asks which conversations are filed for their ids alone, and reads them off the cards of a sandbox older than the question", async () => {
    expect(await archivedIds((asked) => ({ agents: [], rev: 1, ids: asked.get("only") === "ids" ? ["a", "b"] : [] }))).toEqual(["a", "b"]);
    expect(await archivedIds(() => ({ agents: [card("a"), card("b")], rev: 1 }))).toEqual(["a", "b"]);
});
