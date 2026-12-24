import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { Conversation } from "../../conversations/session/conversation";
import { startFromFacts, startOnBranch, startOnCopy, startOnMainLine, startScopeOf } from "./branchStart";

// How a draft is started from a branch or another agent's copy: one start at a time, a private copy here, and only before
// the first turn is taken.

const BRANCH = { repo: `apps/web`, branch: `feature/login` };

afterEach(() => resetSandboxScope());

it(`moves a draft between its starts, each dropping the one before it`, () => {
    const chat = new Conversation(`c1`);
    expect(startFromFacts(chat)).toEqual({ startOffered: true, startSet: false });

    chat.isolated.value = false;
    startOnCopy(chat, { id: `origin`, actsAs: undefined, startIn: undefined });
    expect(startScopeOf(chat)).toEqual({ agent: `origin` });

    startOnBranch(chat, BRANCH);
    expect(chat.isolated.value).toBe(true);
    expect(chat.pendingFreshOf.value).toBeUndefined();
    expect(chat.pendingFromBranch.value).toEqual(BRANCH);
    expect(chat.selection.startIn.value).toBe(`apps/web`);
    expect(startFromFacts(chat)).toEqual({ startOffered: true, startSet: true });

    // The workspace's own repository starts at its root, not in the folder before it.
    startOnBranch(chat, { repo: `root`, branch: `release` });
    expect(chat.selection.startIn.value).toBe(``);

    startOnCopy(chat, { id: `origin`, actsAs: undefined, startIn: undefined });
    expect(chat.pendingFromBranch.value).toBeUndefined();
    startOnMainLine(chat);
    expect(startScopeOf(chat)).toEqual({});
});

it(`leaves a check's fresh session to its own strip`, () => {
    const check = new Conversation(`c1`);
    check.pendingFreshOf.value = { conversationId: `origin`, kind: `test` };
    expect(startFromFacts(check).startOffered).toBe(false);
    startOnMainLine(check);
    expect(check.pendingFreshOf.value).toEqual({ conversationId: `origin`, kind: `test` });
});

it.each([
    [`ran`, (chat: Conversation) => (chat.registered.value = true)],
    [`runs in another sandbox`, (chat: Conversation) => (chat.box.value = `box-2`)],
])(`offers no start for a chat that %s`, (_case, set) => {
    const chat = new Conversation(`c1`);
    set(chat);
    expect(startFromFacts(chat).startOffered).toBe(false);
});
