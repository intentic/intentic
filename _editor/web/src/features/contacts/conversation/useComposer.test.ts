import type { S2sMessageSendOutcome, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { S2S_MESSAGE_BYTES_MAX, S2S_MESSAGE_FILES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { SEND_FILE_BYTES_MAX } from "@intentic/sandbox-contract/schemas/sends";
import { unstubbed } from "@intentic/testing";
import { inSetup, provided } from "../../../testing/inSetup";
import type { DraftPlace } from "../../../models/contacts/messageDrafts";
import { MESSAGES_API, type MessagesApi, type S2sMessageSendInput } from "../../../models/contacts/messagesApi";
import { forgetOperations, operationAt, useOperation } from "../../../workbench/operations/operations";
import { base64Of, filesProblem, resendKey, resendMessage, useComposer } from "./useComposer";

// One message being written: the draft is emptied only once the outbox took it. The send is the ledger's, so a composer
// that goes away mid-send (the reader looking at another contact) loses nothing: the draft still empties, and the
// composer opened next shows the send going, then how it ended.

const THREAD = `t-research`;
const QUEUED: S2sMessageSendOutcome = { state: `queued`, id: `0190a5b2-0000-7000-8000-000000000001`, thread: THREAD };
type Answer = () => S2sMessageSendOutcome | Promise<S2sMessageSendOutcome>;

const apiAnswering = (answer: Answer) => {
    const sent: S2sMessageSendInput[] = [];
    const send = async (message: S2sMessageSendInput): Promise<S2sMessageSendOutcome> => {
        sent.push(message);
        return answer();
    };
    return { api: unstubbed<MessagesApi>(`messages`, { send }), sent };
};
const draftTo = (contact: string): DraftPlace => ({ sandbox: `box`, contact });
const composerWith = (answer: Answer = () => QUEUED, draft?: DraftPlace, thread?: string) => {
    const { api, sent } = apiAnswering(answer);
    const { result, stop } = inSetup(() => useComposer({ to: `c-research`, thread }, draft), { provides: [provided(MESSAGES_API, api)] });
    return { composer: result, sent, stop };
};

afterEach(() => forgetOperations());

it(`sends a new thread its subject and its files as base64, a reply only its words`, async () => {
    const opening = composerWith();
    opening.composer.text.value = `The figures`;
    opening.composer.subject.value = `  October  `;
    opening.composer.addFiles([new File([`old`], `october.csv`)]);
    // A picked file of the same name replaces the first rather than going twice.
    opening.composer.addFiles([new File([`a,b\n`], `october.csv`)]);
    expect(await opening.composer.send()).toEqual({ state: `queued`, thread: THREAD });
    expect(opening.sent).toEqual([{ to: `c-research`, text: `The figures`, subject: `October`, files: [{ name: `october.csv`, data: btoa(`a,b\n`) }] }]);
    expect([opening.composer.text.value, opening.composer.subject.value, opening.composer.files.value.length]).toEqual([``, ``, 0]);

    const reply = composerWith(undefined, undefined, THREAD);
    reply.composer.text.value = `Thanks`;
    reply.composer.subject.value = `ignored`;
    await reply.composer.send();
    expect(reply.sent).toEqual([{ to: `c-research`, text: `Thanks`, thread: THREAD, files: [] }]);
});

it(`sends an answer to one message into that message's own thread, and the next one into the conversation's`, async () => {
    const { composer, sent } = composerWith(undefined, draftTo(`c-answers`), THREAD);
    const asked = unstubbed<S2sThreadMessage>(`asked`, { id: `m-asked`, thread: `t-older`, direction: `in`, text: `Which two?`, attachments: [] });
    composer.answers.value = asked;
    expect(composerWith(undefined, draftTo(`c-answers`)).composer.answers.value?.id).toBe(asked.id);
    composer.text.value = `Both of them`;
    await composer.send();
    composer.text.value = `And one more thing`;
    await composer.send();
    expect(sent).toEqual([
        { to: `c-research`, text: `Both of them`, thread: `t-older`, replyTo: asked.id, files: [] },
        { to: `c-research`, text: `And one more thing`, thread: THREAD, files: [] },
    ]);
});

it(`names the chat over there a message is for once one was picked, for that message alone`, async () => {
    const { composer, sent } = composerWith(undefined, draftTo(`c-chat`), THREAD);
    composer.chat.value = `quiet-finch`;
    composer.text.value = `For you`;
    await composer.send();
    composer.text.value = `For whoever is answering`;
    await composer.send();
    expect(sent).toEqual([
        { to: `c-research`, text: `For you`, thread: THREAD, chat: `quiet-finch`, files: [] },
        { to: `c-research`, text: `For whoever is answering`, thread: THREAD, files: [] },
    ]);
});

it(`keeps an unsent draft under its own name, through a refusal, for the next composer of that name`, async () => {
    const refusal = { state: `refused`, reason: `They no longer take messages from this sandbox.` } as const;
    const first = composerWith(() => refusal, draftTo(`c-research`));
    first.composer.text.value = `Half a thought`;
    first.composer.addFiles([new File([`a`], `events.csv`)]);
    expect(await first.composer.send()).toEqual(refusal);
    first.stop();
    const back = composerWith(undefined, draftTo(`c-research`)).composer;
    expect([back.text.value, back.files.value.map((file) => file.name)]).toEqual([`Half a thought`, [`events.csv`]]);
    expect(composerWith(undefined, draftTo(`c-billing`)).composer.text.value).toBe(``);
});

it(`goes on with a send whose composer went away: a composer opened meanwhile shows it going, sends no second, and empties`, async () => {
    const answer = Promise.withResolvers<S2sMessageSendOutcome>();
    const first = composerWith(() => answer.promise, draftTo(`c-away`));
    first.composer.text.value = `See you at ten`;
    const pressed = first.composer.send();
    first.stop();
    const back = composerWith(undefined, draftTo(`c-away`));
    expect([back.composer.sending.value, back.composer.text.value]).toEqual([true, `See you at ten`]);
    expect(await back.composer.send()).toBeUndefined();
    answer.resolve(QUEUED);
    await pressed;
    expect([back.composer.sending.value, back.composer.text.value, back.composer.result.value]).toEqual([false, ``, { state: `queued`, thread: THREAD }]);
    expect([first.sent.length, back.sent.length]).toEqual([1, 0]);
});

it(`keeps how a send failed with no composer open, and its words, for the one that opens next`, async () => {
    const broken = composerWith(() => Promise.reject(new Error(`outbox unreachable`)), draftTo(`c-broken`));
    broken.composer.text.value = `Hello`;
    const failing = broken.composer.send();
    broken.stop();
    await failing;
    const again = composerWith(undefined, draftTo(`c-broken`)).composer;
    expect([again.failure.value?.detail, again.text.value]).toEqual([`outbox unreachable`, `Hello`]);
});

it(`keeps words typed while the send was out, as the next message`, async () => {
    const answer = Promise.withResolvers<S2sMessageSendOutcome>();
    const { composer } = composerWith(() => answer.promise);
    composer.text.value = `First thought`;
    const pressed = composer.send();
    composer.text.value = `First thought, and a second`;
    answer.resolve(QUEUED);
    await pressed;
    expect(composer.text.value).toBe(`First thought, and a second`);
});

it(`sends an undelivered message again once, however often Send again is pressed, and remembers it went`, async () => {
    const answer = Promise.withResolvers<S2sMessageSendOutcome>();
    const { api, sent } = apiAnswering(() => answer.promise);
    const message = { id: `m-undelivered`, contact: `c-research`, thread: THREAD, text: `Still there?` };
    const pressed = resendMessage(api, message);
    expect(await resendMessage(api, message)).toBeUndefined();
    answer.resolve(QUEUED);
    await pressed;
    // Read and left (the conversation shown, then another), it is still known to have gone: no second go is offered.
    inSetup(() => useOperation(resendKey(message.id))).stop();
    expect(operationAt(resendKey(message.id))?.state).toBe(`done`);
    expect(sent).toHaveLength(1);
});

it(`sends nothing that is empty or past the drops' limits`, async () => {
    const { composer, sent } = composerWith();
    expect([composer.ready.value, await composer.send(), sent]).toEqual([false, undefined, []]);
    const full = Array.from({ length: S2S_MESSAGE_FILES_MAX }, () => ({ size: 1 }));
    expect([full, [{ size: S2S_MESSAGE_BYTES_MAX }]].map((files) => filesProblem(files, false))).toEqual([undefined, undefined]);
    expect([[...full, { size: 1 }], [{ size: S2S_MESSAGE_BYTES_MAX }, { size: 1 }]].map((files) => filesProblem(files, false) !== undefined)).toEqual([true, true]);
    // The sandbox carries what a message does not hold itself.
    expect([[{ size: S2S_MESSAGE_BYTES_MAX }, { size: 1 }], [{ size: SEND_FILE_BYTES_MAX + 1 }]].map((files) => filesProblem(files, true) !== undefined)).toEqual([false, true]);
});

it(`carries bytes past one slice of the reader whole`, async () => {
    const bytes = new Uint8Array(0x8000 * 2 + 7).map((_, at) => at % 251);
    expect(Uint8Array.from(atob(await base64Of(new Blob([bytes]))), (char) => char.charCodeAt(0))).toEqual(bytes);
});
