import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { ref } from "vue";

const reachable = ref(true);
const currentRoute = ref();
const startAgent = jest.fn(() => `c-1`);
const [say, warn] = [jest.fn(), jest.fn()];
jest.doMock("../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ activeSandboxId: ref(`box-1`), reachable }) }));
jest.doMock("../../../models/conversations/run/chatEcho", () => ({ drawsChat: ref(true) }));
jest.doMock("../../../workbench/navigation/navigation", () => ({ navigation: () => ({ currentRoute }) }));
jest.doMock("../../../models/fleet/agentActions", () => ({ startAgent }));
jest.doMock("../../../workbench/notifications/notifications", () => ({ useNotifications: () => ({ say, warn }) }));

const { handoffWaiting, keepHandoff } = await import("./localHandoff");
const { takeQueuedAttachments } = await import("./pendingAttachments");
const { startLocalHandoff } = await import("./localHandoffArrival");

// A file from the reader's own computer into a new chat: read with its one-file bearer once the window can show a chat,
// queued for that chat's composer, and nothing opened when it cannot be read.
const HANDOFF = { url: `http://127.0.0.1:47123/workspace/raw?path=Q3.docx`, token: `aB3_-`.repeat(8), name: `Q3.docx` };
const SHELL = { matched: [{ path: `/` }, { path: `/workspace/:path(.*)*` }] };
const fetched = jest.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const arrive = async (): Promise<void> => {
    keepHandoff(HANDOFF);
    startLocalHandoff(() => true);
    await settle();
};
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
    jest.clearAllMocks();
    currentRoute.value = SHELL;
    fetched.mockResolvedValue(new Response(`the document's bytes`, { headers: { "content-type": `application/msword` } }));
    stubGlobal(`fetch`, fetched);
});
afterEach(() => unstubAllGlobals());

it(`waits for a sandbox that answers and a screen of the shell, then queues the file for a new chat`, async () => {
    reachable.value = false;
    currentRoute.value = { matched: [{ path: `/setup` }] };
    await arrive();
    reachable.value = true;
    await settle();
    expect([fetched.mock.calls.length, handoffWaiting()]).toEqual([0, true]);

    currentRoute.value = SHELL;
    await settle();
    expect(fetched.mock.calls).toEqual([[HANDOFF.url, { headers: { Authorization: `Bearer ${HANDOFF.token}` } }]]);
    expect([startAgent.mock.calls.length, handoffWaiting()]).toEqual([1, false]);
    const [queued] = takeQueuedAttachments(`c-1`);
    expect([queued?.file.name, queued?.file.type, await queued?.file.text()]).toEqual([`Q3.docx`, `application/msword`, `the document's bytes`]);
    // Said only once the composer has it.
    expect(say).not.toHaveBeenCalled();
    queued?.taken?.();
    expect(say).toHaveBeenCalledTimes(1);
});

it(`says it couldn't, and lets the handoff go, when the file server refuses`, async () => {
    fetched.mockResolvedValue(new Response(`token expired`, { status: 401 }));
    await arrive();
    expect([startAgent.mock.calls.length, warn.mock.calls.length, handoffWaiting()]).toEqual([0, 1, false]);
});
