// What a new sandbox has to do with the person's assistant: connected to it unless they say not to, or made for it to live in.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { ref } from "vue";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes }) }));
const { assistantLivesIn, assistantSandbox, leaveAssistantUnsaid } = await import(`../../../models/home/assistantSandbox`);
const { joinNoMore, joinsWaiting } = await import(`../../../models/home/assistantJoins`);
const { askNewSandbox, closeNewSandbox } = await import(`../../../models/sandbox/addSandbox`);
const { useAddAssistant } = await import(`./useAddAssistant`);

const up = (id: string): SandboxSummary => sandboxSummary({ id, name: id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z` });

beforeEach(() => {
    sandboxes.value = [up(`mine`), up(`shop`)];
    askNewSandbox();
    closeNewSandbox();
    leaveAssistantUnsaid();
    joinsWaiting().forEach(joinNoMore);
});

it(`is connected to where the assistant lives, unless its maker says not to`, () => {
    assistantLivesIn(`mine`);
    const kept = useAddAssistant(sandboxes);
    expect([kept.livesHere, kept.home.value?.id, kept.nameFrom([`workspace`])]).toEqual([false, `mine`, `workspace-2`]);
    kept.made({ id: `new`, tier: `owner` });
    const off = useAddAssistant(sandboxes);
    off.connect.value = false;
    off.made({ id: `alone`, tier: `owner` });
    expect(joinsWaiting()).toEqual([`new`]);
});

it(`says nothing of an assistant to somebody without one`, () => {
    const { home, made } = useAddAssistant(sandboxes);
    made({ id: `new`, tier: `owner` });
    expect([home.value, joinsWaiting()]).toEqual([undefined, []]);
});

it(`is where the assistant lives, named for that, when it was asked for as that`, () => {
    askNewSandbox(`assistant`);
    const add = useAddAssistant(sandboxes);
    // the purpose is this form's: a later one that asks for a plain sandbox does not change it
    askNewSandbox();
    expect([add.livesHere, add.home.value, add.others.value.map(({ id }) => id), add.nameFrom([])]).toEqual([true, undefined, [`mine`, `shop`], `Personal`]);
    sandboxes.value = [...sandboxes.value, up(`new`)];
    add.made({ id: `new`, tier: `owner` });
    expect([assistantSandbox.value?.id, joinsWaiting()]).toEqual([`new`, [`mine`, `shop`]]);
});
