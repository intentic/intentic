// The strip's wiring, over the review and the push flow it reads: which commit the press asks for (this chat's origin,
// staged first, under the drafted message or the reader's own), and that the push goes through the one door every push
// does, from the shared tree. What it shows and when is shipStrip.test.ts's; what it remembers of a commit,
// shipStripCommits.test.ts's.
import "@intentic/testing/dom";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import { nextTick, ref } from "vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { holdQuestions } from "../../../../models/changes/indexRuns";
import { mounting } from "../../../../testing/mounting";
import { forgetOperations, startOperation } from "../../../../workbench/operations/operations";

const ID = `brave-otter`;
const LANDED: RepoChanges = {
    repo: `root`,
    conflicted: [],
    staged: [],
    unstaged: [
        {
            path: `src/a.ts`,
            status: `modified`,
        },
        {
            path: `notes.md`,
            status: `modified`,
        },
    ],
    origins: { "src/a.ts": [ID] },
    remote: {
        remote: `origin`,
        upstream: `origin/main`,
        ahead: 0,
        behind: 0,
    },
};
const repos = ref<RepoChanges[]>([]);
const committing = ref<string[]>([]);
// Answers as the commit run does: a passed commit leaves the branch one ahead and the session's files gone, and is counted.
const commitRepos = jest.fn(async (..._asked: unknown[]) => {
    recordSessionCommit(ID, [`root`]);
    repos.value = [{ ...LANDED, unstaged: [], origins: {}, remote: { ...LANDED.remote!, ahead: 1 } }];
    return true;
});
jest.doMock(`../../../../models/changes/useChanges`, () => ({
    COMMIT_RUN: `changes/commit`,
    useChanges: () => ({ repos, committing, commitRepos, actionBusy: ref(false), loaded: ref(true) }),
}));
const askSync = jest.fn();
jest.doMock(`../../../../models/changes/usePushFlow`, () => ({
    usePushFlow: () => ({ running: ref(false), pending: ref(), pushed: ref(), question: ref(), held: ref(), askSync, reopen: jest.fn() }),
}));
jest.doMock(`../../../../models/changes/openChanges`, () => ({ openChanges: jest.fn() }));

const { default: ChatShipStrip } = await import("./ChatShipStrip.vue");
const { SHARED_SCOPE } = await import("../../../../app/workspaceScope");
const { forgetSessionCommits, recordSessionCommit } = await import("../../../../models/changes/sessionCommits");

const mount = mounting();
const strip = (over: Partial<FleetAgent> = {}) => {
    const agent: FleetAgent = {
        id: ID,
        title: `Ship from the chat`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 0,
        attention: NO_ATTENTION,
        open: true,
        unread: false,
        unsent: false,
        landedMessage: { subject: `Add the strip` },
        ...over,
    };
    const element = mount(ChatShipStrip, { agent });
    const button = (label: string) => [...element.querySelectorAll(`button`)].find((control) => control.textContent?.includes(label));
    return {
        element,
        button,
        press: async (label: string): Promise<void> => {
            button(label)!.click();
            await nextTick();
            await nextTick();
        },
    };
};
const SCOPED = [{ repo: `root`, scope: { origin: ID } }];

beforeEach(() => {
    repos.value = [LANDED];
    committing.value = [];
    forgetOperations();
    holdQuestions.value = [];
    commitRepos.mockClear();
    forgetSessionCommits(ID);
});

it(`commits this chat's files alone, staged first, under the drafted message, then pushes that from the shared tree`, async () => {
    const { press } = strip();
    await press(`Commit`);
    expect(commitRepos.mock.calls).toEqual([[SCOPED, `Add the strip`, true, { label: `Commit`, count: 1, chatId: ID }]]);
    await press(`Push`);
    expect(askSync).toHaveBeenCalledWith(`Push`, `1 commit`, [{ repo: `root`, pull: false, push: true }], SHARED_SCOPE);
});

it(`waits on a message still being written, and commits under the reader's own where none was`, async () => {
    const writing = strip({ landedMessage: undefined, landedMessageDraft: { startedAt: 0, steps: [] } });
    expect([writing.button(`Commit`)?.disabled, writing.element.querySelector(`input`)]).toEqual([true, null]);

    const { element, button, press } = strip({
        landedMessage: undefined,
        landedMessageDraft: { startedAt: 0, steps: [], outcome: `failed`, reason: `every model refused` },
    });
    expect(button(`Commit`)?.disabled).toBe(true);
    const input = element.querySelector<HTMLInputElement>(`input[data-ship-message]`)!;
    input.value = `Ship from the chat`;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
    await press(`Commit`);
    expect(commitRepos.mock.calls.map(([scope, message]) => [scope, message])).toEqual([[SCOPED, `Ship from the chat`]]);
});

it(`shows this chat's guardrail hold and refusal even if the strip was gone for both`, async () => {
    const pending = Promise.withResolvers<void>();
    const sent = startOperation(`changes/commit`, {
        what: `Commit`,
        failed: `Commit failed`,
        task: () => pending.promise,
        quiet: true,
        progress: {
            repos: [`root`],
            face: {
                chatId: ID,
                label: `Commit`,
                count: 1,
            },
        },
    });
    committing.value = [`root`];
    holdQuestions.value = [{ id: 1, repo: `root`, op: `commit`, hold: { files: 1, dirs: [] }, answer: () => {} }];
    expect(strip().element.textContent).toContain(`Waiting on your answer in Changes`);
    pending.reject(new Error(`hook refused`));
    await sent;
    committing.value = [];
    holdQuestions.value = [];
    expect(strip().element.querySelector(`[role="alert"]`)?.textContent).toContain(`hook refused`);
});
