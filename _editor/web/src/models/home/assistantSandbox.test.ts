// Where a person's assistant lives: which sandboxes are theirs to say it of, when it is still to be asked, and what each
// home conversation is called beside it. Then the question's own coming and going.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { ref } from "vue";
import { sandboxSummary } from "../../testing/sandboxSummary";

const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes }) }));
const { askWhereAssistantLives, assistantLivesIn, assistantSandbox, assistantUnsaid, assistantWord, leaveAssistantUnsaid, ownSandboxes } =
    await import(`./assistantSandbox`);
const { assistantAnswer, assistantAnswered, assistantAsked, assistantMoving, askToMoveAssistant } = await import(`./assistantQuestion`);

const up = (id: string, over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id, name: id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z`, ...over });

beforeEach(() => {
    sandboxes.value = [up(`shop`), up(`lab`)];
    assistantLivesIn(`shop`);
    askWhereAssistantLives();
    leaveAssistantUnsaid();
    askWhereAssistantLives();
    assistantAnswer(false);
});

it(`counts only the sandboxes that are the person's own and have an address`, () => {
    const rows = [
        up(`mine`),
        up(`shared`, { tier: `maintainer` }),
        up(`firm`, { org: { id: `o`, name: `Acme` } as SandboxSummary[`org`] }),
        up(`trashed`, { removedAt: `2026-12-28T00:00:00.000Z` }),
        up(`making`, { daemonUrl: null }),
    ];
    expect(ownSandboxes(rows).map(({ id }) => id)).toEqual([`mine`]);
});

it(`is asked once there is a second sandbox of their own, and not after Not now`, () => {
    sandboxes.value = [up(`shop`), up(`theirs`, { tier: `writer` })];
    expect(assistantAsked.value).toBe(false);
    sandboxes.value = [up(`shop`), up(`lab`)];
    expect(assistantAsked.value).toBe(true);
    leaveAssistantUnsaid();
    expect([assistantUnsaid.value, assistantAsked.value, assistantSandbox.value]).toEqual([false, false, undefined]);
    // asked for by the person, from a request that reached the wrong sandbox
    askWhereAssistantLives();
    expect(assistantAsked.value).toBe(true);
});

it(`lives where it was said, and is asked for again once that sandbox is gone`, () => {
    assistantLivesIn(`lab`);
    expect([assistantSandbox.value?.id, assistantAsked.value]).toEqual([`lab`, false]);
    // said already: asking for it changes nothing
    askWhereAssistantLives();
    expect(assistantSandbox.value?.id).toBe(`lab`);
    sandboxes.value = [up(`shop`), up(`docs`)];
    expect([assistantSandbox.value, assistantUnsaid.value, assistantAsked.value]).toEqual([undefined, true, true]);
});

it(`asks nothing while the sandbox made for it is on its way`, () => {
    sandboxes.value = [up(`shop`), up(`lab`), up(`personal`, { daemonUrl: null, lastSeenAt: null })];
    assistantLivesIn(`personal`);
    expect([assistantSandbox.value, assistantUnsaid.value, assistantAsked.value]).toEqual([undefined, false, false]);
});

it(`calls one home conversation the person's own, and every other its sandbox's`, () => {
    // Nowhere said: each is the reader's assistant in the sandbox they are in, as ever.
    expect(assistantWord(`shop`)).toBe(`Your assistant`);
    assistantLivesIn(`lab`);
    expect([assistantWord(`lab`), assistantWord(`shop`), assistantWord(`gone`)]).toEqual([`Your assistant`, `Assistant of shop`, `Your assistant`]);
});

it(`is up again while the person moves it, and what a yes set going stays until it is put away`, () => {
    assistantLivesIn(`lab`);
    askToMoveAssistant();
    expect([assistantAsked.value, assistantMoving.value]).toEqual([true, true]);
    assistantAnswer(true);
    expect([assistantAsked.value, assistantMoving.value, assistantAnswered.value]).toEqual([false, false, true]);
    assistantAnswer(false);
    expect(assistantAnswered.value).toBe(false);
});
