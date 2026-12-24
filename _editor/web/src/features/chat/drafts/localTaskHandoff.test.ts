import "@intentic/testing/dom";
import { ref, shallowRef } from "vue";
import type { Conversation as ConversationType } from "../../../models/conversations/session/conversation";

const openDesktopLink = jest.fn();
const startAgent = jest.fn<(text: string) => string>();
const conversations = shallowRef<ConversationType[]>([]);
jest.doMock("../../../client/auth/useAuth", () => ({ useAuth: () => ({ user: ref({ id: `u-1` }) }) }));
jest.doMock("../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ activeSandboxId: ref(`box-1`), reachable: ref(true) }) }));
jest.doMock("../../../app/environments/desktop", () => ({ openDesktopLink }));
jest.doMock("../../../models/conversations/run/chatEcho", () => ({ drawsChat: ref(true) }));
jest.doMock("../../../models/conversations/tabs/useChat-tabs", () => ({ conversations }));
jest.doMock("../../../models/fleet/agentActions", () => ({ startAgent }));

const { Conversation } = await import("../../../models/conversations/session/conversation");
const { receiveTaskHandoff } = await import("./localTaskHandoff");

// The first task the desktop app was given, sent into a new chat once and reported back to the app.
const linked = async (task: object): Promise<unknown> => {
    const encoded = Buffer.from(JSON.stringify(task), `utf8`).toString(`base64url`);
    const next = receiveTaskHandoff({ path: `/`, query: { task: encoded, sandbox: `sb1` }, hash: `` }, false, () => `/`);
    // The arrival is a chunk of its own, imported as it starts.
    const { startLocalTask } = await import("./localTaskArrival");
    startLocalTask(() => `/`);
    await new Promise((resolve) => setTimeout(resolve));
    return next;
};

beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    // As the real one does where this window draws the chat: the message is on screen before it returns.
    startAgent.mockImplementation((text) => {
        const chat = new Conversation(`c-1`);
        chat.transcript.append({ role: `user`, text });
        conversations.value = [chat];
        return `c-1`;
    });
});

it(`sends the task once, out of the address, tells the app, and never sends it again after a reload`, async () => {
    const task = { v: 1, id: `task-1`, text: `Ship the feature` };
    expect(await linked(task)).toEqual({ path: `/`, query: { sandbox: `sb1` }, hash: ``, replace: true });
    expect(startAgent.mock.calls).toEqual([[`Ship the feature`]]);
    expect(openDesktopLink.mock.calls).toEqual([[`intentic://first-task?do=sent&id=task-1`]]);
    await linked(task);
    expect(startAgent).toHaveBeenCalledTimes(1);
});

it(`tells the app a task whose send failed, and tries it again from the next link`, async () => {
    startAgent.mockImplementationOnce(() => {
        const chat = new Conversation(`c-1`);
        chat.error.value = `The sandbox did not answer.`;
        conversations.value = [chat];
        return `c-1`;
    });
    const task = { v: 1, id: `task-2`, text: `Ship the feature` };
    await linked(task);
    expect(openDesktopLink.mock.calls).toEqual([[expect.stringMatching(/do=failed&id=task-2&reason=./u)]]);
    await linked(task);
    expect(startAgent).toHaveBeenCalledTimes(2);
});

it.each([{ v: 2, id: `t`, text: `x` }, { v: 1, id: `t`, text: `` }, { v: 1, text: `x` }])(`takes a link it cannot read (%j) out of the address and sends nothing`, async (task) => {
    expect(await linked(task)).toMatchObject({ query: { sandbox: `sb1` } });
    expect(startAgent).not.toHaveBeenCalled();
});
