// A vouch left while it goes out: it is signed and sent whatever its form does, so the words the form keeps for a reader
// who comes back (useKeptForm) go with it, and the next opening is not the same vouch a press from being sent again.
import type { S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { leftOpen, remember } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { vouchDraft } from "../../../models/messages/attestations";
import { MESSAGES_API, type MessagesApi } from "../../../models/messages/messagesApi";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import { forgetOperations } from "../../../workbench/operations/operations";
import VouchForm from "./VouchForm.vue";

const DRAFT = vouchDraft(`ada`);
const mount = mounting();
const form = (outcome: Promise<S2sMessageSendOutcome>, done?: () => void): HTMLElement =>
    mount(VouchForm, { contact: `ada`, contactName: `Ada`, onDone: done }, {
        provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, { issueVouch: () => outcome }))],
        plugins: [(app) => app.use(PrimeVue)],
    });
const note = (el: HTMLElement): HTMLTextAreaElement => el.querySelector(`textarea`)!;
const send = async (el: HTMLElement, words: string): Promise<void> => {
    note(el).value = words;
    note(el).dispatchEvent(new Event(`input`));
    await nextTick();
    el.querySelector(`form`)!.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await nextTick();
};
const SENT: S2sMessageSendOutcome = { state: `queued`, id: `m1`, thread: `t1` };

afterEach(() => {
    mount.unmount();
    forgetOperations();
    remember(DRAFT, `draft`, undefined);
});

it(`keeps no words of a vouch that went out after its form was left`, async () => {
    const outcome = Promise.withResolvers<S2sMessageSendOutcome>();
    await send(form(outcome.promise), `Met in person`);
    mount.unmount();
    expect(leftOpen(DRAFT)).toBe(true);
    outcome.resolve(SENT);
    await waitFor(() => expect(leftOpen(DRAFT)).toBe(false));
    expect(note(form(outcome.promise)).value).toBe(``);
});

it(`closes the form reopened while it goes out, and keeps the words of one that was refused`, async () => {
    const outcome = Promise.withResolvers<S2sMessageSendOutcome>();
    await send(form(outcome.promise), `Met in person`);
    mount.unmount();
    const done = jest.fn();
    form(outcome.promise, done);
    outcome.resolve(SENT);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    mount.unmount();
    expect(leftOpen(DRAFT)).toBe(false);

    await send(form(Promise.resolve({ state: `refused`, reason: `Not a contact` })), `Met in person`);
    await waitFor(() => expect(document.body.textContent).toContain(`Not a contact`));
    mount.unmount();
    expect(leftOpen(DRAFT)).toBe(true);
});
