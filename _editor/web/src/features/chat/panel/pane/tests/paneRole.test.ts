import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { nextTick, ref } from "vue";
import * as roleModelOriginal from "../../../../../models/providers/roleModel";
import * as useRolesOriginal from "../../../../../models/sandbox/roles/useRoles";
import { inSetup } from "../../../../../testing/inSetup";

// Pins the role half of a pane: a pick closes its picker, overrules the router and puts the role's own model on;
// the notice speaks only for a card that would fail the turn; a guest's chat wears its first card from the start.

// `backend` brings its own model, the others none.
const roles = ref<Role[]>([
    { id: `backend`, label: `Backend`, capabilities: [], models: [{ provider: `claude`, model: `claude-opus-5`, effort: `max` }] },
    { id: `social`, capabilities: [] },
    { id: `reddit`, label: `Reddit`, capabilities: [`reddit`] },
]);
const signedIn = ref<readonly string[]>([]);
jest.doMock("../../../../../models/sandbox/roles/useRoles", () => ({
    ...useRolesOriginal,
    useRoles: () => ({ roles, isConnected: (capability: string) => signedIn.value.includes(capability) }),
}));
// The role the conversation's last turn wore, or the one a person switched it to.
const lastActsAs = ref<string>();
jest.doMock("../../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ agentById: () => ({ lastActsAs: lastActsAs.value }) }) }));
// Claude connected, so a card's Claude model is one this sandbox can run.
jest.doMock("../../../../../models/providers/roleModel", () => ({ ...roleModelOriginal, roleSources: ref([{ provider: `claude`, ready: true, models: [] }]) }));

const { usePaneRole } = await import("../paneRole");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");

let stop: () => void = () => {};
const roleOf = (guest = false) => {
    const chat = new Conversation(`c1`);
    const route = { byHand: jest.fn() };
    const picked = jest.fn();
    const isGuest = ref(guest);
    const run = inSetup(() => usePaneRole({ conversation: () => chat, route, isGuest, picked }));
    stop = run.stop;
    return { chat, route, picked, isGuest, role: run.result, worn: () => chat.selection.actsAs.value };
};
afterEach(() => {
    stop();
    signedIn.value = [];
    lastActsAs.value = undefined;
    resetSandboxScope();
});

// A grant need's card put the conversation on another role: the pill follows, so the next message keeps it.
it(`follows a switch made elsewhere, and leaves a pick made since alone`, async () => {
    const { role, worn } = roleOf();
    const switched = async (to: string): Promise<string | undefined> => {
        lastActsAs.value = to;
        await nextTick();
        return worn();
    };
    role.pickRole(`social`);
    expect(await switched(`backend`)).toBe(`backend`);
    role.pickRole(`reddit`);
    expect(await switched(`backend`)).toBe(`reddit`);
    expect(await switched(`full-access`)).toBeUndefined();
});

it(`puts a picked role's own model on, closing the picker and overruling the router`, () => {
    const { chat, route, picked, role, worn } = roleOf();
    role.pickRole(`backend`);
    expect([picked.mock.calls.length, route.byHand.mock.calls.length, worn()]).toEqual([1, 1, `backend`]);
    expect([chat.selection.model.value, chat.selection.effortPick.value]).toEqual([`claude-opus-5`, `max`]);
    // One that brings none leaves the chat's alone, and All accounts un-pins.
    role.pickRole(`social`);
    expect([chat.selection.model.value, worn()]).toEqual([`claude-opus-5`, `social`]);
    role.pickRole(undefined);
    expect([worn(), role.roleName.value]).toEqual([undefined, `All accounts`]);
});

it.each<[string | undefined, readonly string[], RegExp | undefined]>([
    [undefined, [], undefined],
    [`no-accounts`, [], undefined],
    [`social`, [], undefined],
    [`reddit`, [`reddit`], undefined],
    [`reddit`, [], /Reddit isn't signed in yet/],
    [`gone`, [], /no longer exists/],
])(`warns of a card that would fail the turn, and of no other: %s signed into %j`, (actsAs, connected, warning) => {
    const { role } = roleOf();
    signedIn.value = connected;
    role.pickRole(actsAs);
    if (warning === undefined) {
        expect(role.roleNotice.value).toBeUndefined();
    } else {
        expect(role.roleNotice.value).toMatch(warning);
    }
});

it(`puts a guest's chat on its first card from the first word, or once they turn out to be one, keeping a card worn`, async () => {
    expect(roleOf(true).worn()).toBe(`backend`);
    stop();
    const { isGuest, role, worn } = roleOf();
    isGuest.value = true;
    await nextTick();
    expect(worn()).toBe(`backend`);
    isGuest.value = false;
    await nextTick();
    role.pickRole(`social`);
    isGuest.value = true;
    await nextTick();
    expect(worn()).toBe(`social`);
});
