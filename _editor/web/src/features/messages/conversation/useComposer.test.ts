import type { S2sMessageSendOutcome, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { S2S_MESSAGE_BYTES_MAX, S2S_MESSAGE_FILES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { nextTick } from "vue";
import { inSetup, provided } from "../../../testing/inSetup";
import { MESSAGES_API, type MessagesApi, type S2sMessageSendInput } from "../../../models/messages/messagesApi";
import { forgetOperations, operationAt, useOperation } from "../../../workbench/operations/operations";
import { type ComposerTarget, base64Of, filesProblem, resendKey, resendMessage, useComposer } from "./useComposer";

// One message being written: held to the drops' limits before anything is sent, its files carried as base64 under their
// own names, a reply sent into its thread without a subject of its own, and the draft cleared only once the outbox took it.
// The send is the ledger's, so a composer that goes away mid-send (the reader looking at another contact) loses nothing:
// the draft still empties, and the composer opened next shows the send going, then how it ended.

const THREAD = `t-research`;

type Answer = (message: S2sMessageSendInput) => S2sMessageSendOutcome | Promise<S2sMessageSendOutcome>;

const apiAnswering = (answer: Answer) => {
    const sent: S2sMessageSendInput[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        send: async (message) => {
            sent.push(message);
            return answer(message);
        },
    });
    return { api, sent };
};

const composerWith = (answer: Answer, target: ComposerTarget = { to: `c-research`, thread: undefined }, draft?: string) => {
    const { api, sent } = apiAnswering(answer);
    const { result, stop } = inSetup(() => useComposer(target, draft), { provides: [provided(MESSAGES_API, api)] });
    return { composer: result, sent, stop };
};

// An answer this test gives by hand, so a send can be left out while composers come and go.
const later = (): { promise: Promise<S2sMessageSendOutcome>; resolve: (outcome: S2sMessageSendOutcome) => void } => {
    let resolve!: (outcome: S2sMessageSendOutcome) => void;
    const promise = new Promise<S2sMessageSendOutcome>((yes) => {
        resolve = yes;
    });
    return { promise, resolve };
};

afterEach(() => forgetOperations());

const queued = (): S2sMessageSendOutcome => ({ state: `queued`, id: `0190a5b2-0000-7000-8000-000000000001`, thread: THREAD });

it(`sends a new thread's subject, the words and each file as base64 under its own name`, async () => {
    const { composer, sent } = composerWith(queued);
    composer.text.value = `The figures for October`;
    composer.subject.value = `  October  `;
    composer.addFiles([new File([`a,b\n1,2\n`], `october.csv`)]);
    expect(await composer.send()).toEqual({ state: `queued`, thread: THREAD });
    expect(sent).toEqual([{ to: `c-research`, text: `The figures for October`, subject: `October`, files: [{ name: `october.csv`, data: btoa(`a,b\n1,2\n`) }] }]);
    // Taken by the outbox: the draft is empty again.
    expect([composer.text.value, composer.subject.value, composer.files.value.length]).toEqual([``, ``, 0]);
});

it(`sends a reply into its thread, with no subject of its own`, async () => {
    const { composer, sent } = composerWith(queued, { to: `c-research`, thread: THREAD });
    composer.text.value = `Thanks`;
    composer.subject.value = `ignored`;
    await composer.send();
    expect(sent).toEqual([{ to: `c-research`, text: `Thanks`, thread: THREAD, files: [] }]);
});

it(`sends an answer to one message into that message's own thread, and the next one is a message like any other`, async () => {
    const { composer, sent } = composerWith(queued, { to: `c-research`, thread: THREAD }, `box/c-answers`);
    const asked: S2sThreadMessage = {
        id: `0190a5b2-0000-7000-8000-00000000000a`,
        thread: `t-older`,
        contact: `c-research`,
        direction: `in`,
        kind: `message`,
        text: `Which two?`,
        attachments: [],
        sentAt: 1,
        read: true,
    };
    composer.answers.value = asked;
    // What is being answered is part of the draft, there again on coming back to the contact.
    expect(composerWith(queued, undefined, `box/c-answers`).composer.answers.value?.id).toBe(asked.id);
    composer.text.value = `Both of them`;
    await composer.send();
    expect(composer.answers.value).toBeUndefined();
    composer.text.value = `And one more thing`;
    await composer.send();
    expect(sent).toEqual([
        { to: `c-research`, text: `Both of them`, thread: `t-older`, replyTo: asked.id, files: [] },
        { to: `c-research`, text: `And one more thing`, thread: THREAD, files: [] },
    ]);
});

it(`keeps the draft when the send is refused, and says why`, async () => {
    const { composer } = composerWith(() => ({ state: `refused`, reason: `They no longer take messages from this sandbox.` }));
    composer.text.value = `Hello?`;
    expect(await composer.send()).toEqual({ state: `refused`, reason: `They no longer take messages from this sandbox.` });
    expect(composer.text.value).toBe(`Hello?`);
});

it(`keeps an unsent draft and its files for the next composer of the same name, and forgets it once sent`, async () => {
    const first = composerWith(queued, undefined, `box/c-research`);
    first.composer.text.value = `Half a thought`;
    first.composer.subject.value = `Pricing`;
    first.composer.addFiles([new File([`a`], `events.csv`)]);
    await nextTick();
    const back = composerWith(queued, undefined, `box/c-research`);
    expect([back.composer.text.value, back.composer.subject.value, back.composer.files.value.map((file) => file.name)]).toEqual([`Half a thought`, `Pricing`, [`events.csv`]]);
    // Another contact's composer starts empty.
    expect(composerWith(queued, undefined, `box/c-billing`).composer.text.value).toBe(``);
    await back.composer.send();
    await nextTick();
    expect(composerWith(queued, undefined, `box/c-research`).composer.text.value).toBe(``);
});

it(`goes on with a send whose composer went away: the draft empties once taken, and a composer opened meanwhile shows it going`, async () => {
    const answer = later();
    const first = composerWith(() => answer.promise, undefined, `box/c-away`);
    first.composer.text.value = `See you at ten`;
    const pressed = first.composer.send();
    // The reader looks at another contact: the composer that pressed Send goes with its conversation.
    first.stop();
    const back = composerWith(queued, undefined, `box/c-away`);
    expect([back.composer.sending.value, back.composer.text.value]).toEqual([true, `See you at ten`]);
    // Send pressed again on the words still going sends nothing more.
    expect(await back.composer.send()).toBeUndefined();
    answer.resolve(queued());
    expect(await pressed).toEqual({ state: `queued`, thread: THREAD });
    expect([back.composer.sending.value, back.composer.text.value, back.composer.result.value]).toEqual([false, ``, { state: `queued`, thread: THREAD }]);
    expect([first.sent.length, back.sent.length]).toEqual([1, 0]);
    // Coming back once more finds nothing to send twice.
    expect(composerWith(queued, undefined, `box/c-away`).composer.text.value).toBe(``);
});

it(`keeps how a send ended with no composer open for the one that opens next`, async () => {
    const asked = later();
    const first = composerWith(() => asked.promise, undefined, `box/c-guarded`);
    first.composer.text.value = `Can we talk?`;
    const pressed = first.composer.send();
    first.stop();
    asked.resolve({ state: `asked`, reason: `Held for a person's yes.`, needId: `need-1` });
    await pressed;
    const back = composerWith(queued, undefined, `box/c-guarded`);
    expect(back.composer.result.value).toEqual({ state: `asked`, reason: `Held for a person's yes.` });
    // Not taken, so the words are still there.
    expect(back.composer.text.value).toBe(`Can we talk?`);

    const broken = composerWith(
        () => {
            throw new Error(`outbox unreachable`);
        },
        { to: `c-broken`, thread: undefined },
        `box/c-broken`,
    );
    broken.composer.text.value = `Hello`;
    const failing = broken.composer.send();
    broken.stop();
    expect(await failing).toBeUndefined();
    const again = composerWith(queued, { to: `c-broken`, thread: undefined }, `box/c-broken`);
    expect([again.composer.failure.value?.title, again.composer.failure.value?.detail, again.composer.text.value]).toEqual([`Couldn't send`, `outbox unreachable`, `Hello`]);
});

it(`keeps words typed while the send was out, as the next message`, async () => {
    const answer = later();
    const { composer } = composerWith(() => answer.promise, undefined, `box/c-typing`);
    composer.text.value = `First thought`;
    const pressed = composer.send();
    composer.text.value = `First thought, and a second`;
    answer.resolve(queued());
    await pressed;
    expect(composer.text.value).toBe(`First thought, and a second`);
});

it(`sends an undelivered message's words again once, however often Send again is pressed, and remembers it went`, async () => {
    const answer = later();
    const { api, sent } = apiAnswering(() => answer.promise);
    const message = { id: `m-undelivered`, contact: `c-research`, thread: THREAD, text: `Still there?` };
    const pressed = resendMessage(api, message);
    expect(await resendMessage(api, message)).toBeUndefined();
    answer.resolve(queued());
    expect((await pressed)?.value).toEqual(queued());
    // Read and left (the conversation shown, then another), it is still known to have gone: no second go is offered.
    inSetup(() => useOperation(resendKey(`m-undelivered`))).stop();
    expect(operationAt(resendKey(`m-undelivered`))?.state).toBe(`done`);
    expect(sent).toEqual([{ to: `c-research`, thread: THREAD, text: `Still there?`, files: [] }]);
});

it(`sends nothing with no contact, no words and no files`, async () => {
    const { composer, sent } = composerWith(queued, { to: undefined, thread: undefined });
    composer.text.value = `to nobody`;
    expect(composer.ready.value).toBe(false);
    expect(await composer.send()).toBeUndefined();
    const empty = composerWith(queued);
    expect(empty.composer.ready.value).toBe(false);
    expect([sent.length, empty.sent.length]).toEqual([0, 0]);
});

it(`replaces a picked file of the same name rather than sending it twice`, () => {
    const { composer } = composerWith(queued);
    composer.addFiles([new File([`one`], `notes.txt`), new File([`x`], `a.png`)]);
    composer.addFiles([new File([`two`], `notes.txt`)]);
    expect(composer.files.value.map((file) => [file.name, file.size])).toEqual([
        [`a.png`, 1],
        [`notes.txt`, 3],
    ]);
    composer.removeFile(`a.png`);
    expect(composer.files.value.map((file) => file.name)).toEqual([`notes.txt`]);
});

it(`holds files past the drops' limits, at the limit itself still going`, () => {
    const sized = (size: number) => ({ size });
    expect(filesProblem(Array.from({ length: S2S_MESSAGE_FILES_MAX }, () => sized(1)))).toBeUndefined();
    expect(filesProblem(Array.from({ length: S2S_MESSAGE_FILES_MAX + 1 }, () => sized(1)))).toBe(`At most 20 files in one message`);
    expect(filesProblem([sized(S2S_MESSAGE_BYTES_MAX)])).toBeUndefined();
    expect(filesProblem([sized(S2S_MESSAGE_BYTES_MAX), sized(1)])).toBe(`At most 10 MB of files in one message`);
});

it(`carries bytes past one slice of the reader whole`, async () => {
    const bytes = new Uint8Array(0x8000 * 2 + 7).map((_, at) => at % 251);
    const decoded = Uint8Array.from(atob(await base64Of(new Blob([bytes]))), (char) => char.charCodeAt(0));
    expect(decoded).toEqual(bytes);
});
