import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { S2S_CONTACTS } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup, provided } from "../../testing/inSetup";
import { forgetOperations } from "../../workbench/operations/operations";
import { useContactRequest, useContactWrite } from "./contactWrites";
import { MESSAGES_API, type MessagesApi } from "./messagesApi";

const open = <T>(api: Partial<MessagesApi>, setup: () => T) =>
    inSetup(setup, { provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, api))] });

afterEach(() => {
    forgetOperations();
    queryClient.removeQueries({ queryKey: S2S_CONTACTS.of() });
});

it(`holds a contact's grant patch across panes and refuses competing presses until it ends`, async () => {
    const change = Promise.withResolvers<S2sContact>();
    const contact = () => open({ changeContact: () => change.promise, blockContact: () => change.promise }, () => useContactWrite(() => `alice`));
    const first = contact();
    const writing = first.result.changeGrants({ wake: true });
    first.stop();
    const back = contact();
    expect(back.result.pending.value).toEqual({ wake: true });
    expect(await back.result.block()).toBeUndefined();
    expect(await back.result.trustKey(`key`)).toBeUndefined();
    change.reject(new Error(`No longer a contact`));
    await writing;
    expect(back.result.pending.value).toBeUndefined();
    expect(back.result.notice.value?.detail).toBe(`No longer a contact`);
    back.stop();
});

it(`refreshes contacts when an addition outlives the composer, and keeps the new id for the pane`, async () => {
    const addition = Promise.withResolvers<S2sContact>();
    const composer = () => open({ addContact: () => addition.promise }, () => useContactRequest(() => `alice.example.org`));
    queryClient.setQueryData(S2S_CONTACTS.of(), []);
    const first = composer();
    const sending = first.result.send(`Hello`);
    first.stop();
    addition.resolve(unstubbed<S2sContact>(`added`, { id: `new-contact` }));
    await sending;
    expect(queryClient.getQueryState(S2S_CONTACTS.of())?.isInvalidated).toBe(true);
    const back = composer();
    expect(back.result.added.value).toBe(`new-contact`);
    back.stop();
});
