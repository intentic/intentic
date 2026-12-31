// What a yes leaves to be connected: every other sandbox of the person's, the ones made since, and the sandbox the
// assistant moved out of, which is to let go of them.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { ref } from "vue";
import { sandboxSummary } from "../../testing/sandboxSummary";

const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes }) }));
const { assistantSandbox, leaveAssistantUnsaid } = await import(`./assistantSandbox`);
const { homeIsLeft, homesLeft, joinLater, joinNoMore, joinsWaiting, joinWaits, moveAssistantTo } = await import(`./assistantJoins`);

const up = (id: string, over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z`, ...over });

beforeEach(() => {
    joinsWaiting().forEach(joinNoMore);
    homesLeft().forEach(homeIsLeft);
    leaveAssistantUnsaid();
    sandboxes.value = [up(`shop`), up(`lab`), up(`personal`), up(`theirs`, { tier: `writer` })];
});

it(`has every other sandbox of the person's wait, and nobody else's`, () => {
    moveAssistantTo(`personal`, sandboxes.value);
    expect([assistantSandbox.value?.id, joinsWaiting(), homesLeft()]).toEqual([`personal`, [`shop`, `lab`], []]);
});

it(`has the one it moved out of let go of the others, and work for it instead`, () => {
    moveAssistantTo(`shop`, sandboxes.value);
    joinNoMore(`lab`);
    joinNoMore(`personal`);
    moveAssistantTo(`personal`, sandboxes.value);
    expect([joinsWaiting(), homesLeft()]).toEqual([[`shop`, `lab`], [`shop`]]);
    // back again before anything was done about it: it is no longer one that was left
    moveAssistantTo(`shop`, sandboxes.value);
    expect([joinsWaiting(), homesLeft()]).toEqual([[`lab`, `personal`], [`personal`]]);
});

it(`says yes to where it lives already without leaving it`, () => {
    moveAssistantTo(`shop`, sandboxes.value);
    moveAssistantTo(`shop`, sandboxes.value);
    expect([joinsWaiting(), homesLeft()]).toEqual([[`lab`, `personal`], []]);
});

it(`keeps one waiting once, and none that was taken off`, () => {
    joinLater([`new`]);
    joinLater([`new`]);
    expect([joinsWaiting(), joinWaits(`new`)]).toEqual([[`new`], true]);
    joinNoMore(`new`);
    expect([joinsWaiting(), joinWaits(`new`)]).toEqual([[], false]);
});

it(`keeps within what the account holds, the newest asked for first`, () => {
    // as long as the platform makes them
    const ids = Array.from({ length: 30 }, (_, index) => `cmj${String(index).padStart(22, `0`)}`);
    joinLater(ids);
    expect(joinsWaiting()).toEqual(ids.slice(12));
    expect(joinsWaiting().join(`.`).length).toBeLessThanOrEqual(512);
});
