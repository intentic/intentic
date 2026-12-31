import { type S2sContact, type S2sFollow, type S2sFollowSet, S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { S2S_FOLLOWS } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { inSetup, provided } from "../../../testing/inSetup";
import { forgetOperations } from "../../../workbench/operations/operations";
import { MESSAGES_API, type MessagesApi } from "../messagesApi";
import { reachesChats, useContactFollows } from "./follows";

// The chats that follow a contact, as its two surfaces and the menus read and change them.

const follow = (id: string, contact: string, extra: Partial<S2sFollow> = {}): S2sFollow => ({ id, contact, chat: `a-${id}`, by: { kind: `person`, email: `me@example.com` }, createdAt: 1, ...extra });
const pane = (api: Partial<MessagesApi>) =>
    inSetup(() => useContactFollows(() => `c-desk`), { provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, api))] });

afterEach(() => {
    forgetOperations();
    queryClient.removeQueries({ queryKey: S2S_FOLLOWS.of() });
});

it(`shows one contact's follows, and keeps each to its thread when its words change`, async () => {
    queryClient.setQueryData(S2S_FOLLOWS.of(), [follow(`f1`, `c-desk`), follow(`f2`, `c-lab`), follow(`f3`, `c-desk`, { thread: `t1`, ask: `Watch it` })]);
    const asked: S2sFollowSet[] = [];
    const { result } = pane({
        follow: async (set) => {
            asked.push(set);
            return follow(`f9`, set.contact);
        },
    });
    expect(result.follows.value.map(({ id }) => id)).toEqual([`f1`, `f3`]);
    await result.add(`a-new`);
    await result.ask(result.follows.value[1]!, `  Tell me when it ships  `);
    // Emptied, it goes back to a chat that decides for itself.
    await result.ask(result.follows.value[1]!, ` `);
    expect(asked).toEqual([
        { contact: `c-desk`, chat: `a-new` },
        { contact: `c-desk`, chat: `a-f3`, thread: `t1`, ask: `Tell me when it ships` },
        { contact: `c-desk`, chat: `a-f3`, thread: `t1` },
    ]);
    expect(queryClient.getQueryState(S2S_FOLLOWS.of())?.isInvalidated).toBe(true);
});

it(`says why a follow was refused, on every surface of the contact that is open`, async () => {
    const pressed = pane({ follow: async () => Promise.reject(new Error(`whoever that chat works for may not read this contact's messages`)) });
    const beside = pane({});
    await pressed.result.add(`a-new`);
    expect([pressed, beside].map(({ result }) => result.failure.value?.detail)).toEqual(Array(2).fill(`whoever that chat works for may not read this contact's messages`));
});

it(`offers a follow only where a contact's messages reach chats at all`, () => {
    const contact = (state: S2sContact[`state`], grants: Partial<S2sContact[`grants`]> = {}) => reachesChats({ state, grants: S2sGrantsSchema.parse(grants) });
    expect([contact(`accepted`), contact(`accepted`, { chats: `named` })]).toEqual([true, true]);
    expect([contact(`accepted`, { chats: `off` }), contact(`accepted`, { message: false }), contact(`key-changed`), reachesChats(undefined)]).toEqual([false, false, false, false]);
});
