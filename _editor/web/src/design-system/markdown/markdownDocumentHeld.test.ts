import "@intentic/testing/dom";
import { type Receipt, resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { type App, createApp, effectScope, h, nextTick, ref } from "vue";
import { MarkdownDocument } from "@intentic/ui";
import { SAVE_AFTER_MS, useSaveDraft } from "@intentic/ui/markdown-document";
import { IconStub } from "@intentic/ui/testing";

// AN `auto` DOCUMENT'S WRITES OUTLIVE ITS SURFACE. Typed into and closed within the debounce (an automation's instructions
// folded away, the reader off to another page), the last sentence used to be sent from a component already on its way
// out, and a refusal died with it, taking the text along. Given a key, the kit holds the write: the surface going sends
// it from module scope, leaving the page sends it, and a refusal with nobody looking is a receipt that keeps the text
// for the next surface on the key. No DOM: a surface is an effect scope, and its going is that scope stopping.

const DISK = `# On disk\n`;
const KEY = `automations/nightly/prompt`;

// One surface on the document, as <MarkdownDocument> sets it up; `close` is it unmounting.
const surface = (write: (text: string) => Promise<void>, receipts: Receipt[]) => {
    const scope = effectScope();
    const text = ref(DISK);
    const draft = scope.run(() =>
        useSaveDraft({
            policy: () => `auto`,
            text: () => text.value,
            stored: () => DISK,
            saving: () => false,
            write: () => {
                throw new Error(`a held document never emits its own write`);
            },
            held: { key: () => KEY, options: { write, failed: () => `Couldn't save the instructions.`, receipt: (said) => receipts.push(said) } },
        }),
    )!;
    const type = (value: string): void => {
        text.value = value;
        draft.touched();
    };
    // Unmounting: the component's `leave`, then its scope.
    const close = (): void => {
        draft.leave();
        scope.stop();
    };
    return { ...draft, text, type, close };
};

// Writes that answer when the test says.
const writes = () => {
    const sent: { text: string; answer: PromiseWithResolvers<void> }[] = [];
    const write = (text: string): Promise<void> => {
        const answer = Promise.withResolvers<void>();
        sent.push({ text, answer });
        return answer.promise;
    };
    return { sent, write };
};

const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
});
afterEach(() => jest.useRealTimers());

test(`a surface closed within the debounce sends its last sentence at once, from the kit`, async () => {
    const { sent, write } = writes();
    const open = surface(write, []);
    open.type(`${DISK}half a sen`);
    open.close();
    expect(sent.map((one) => one.text)).toEqual([`${DISK}half a sen`]);

    sent[0]?.answer.resolve();
    await settle();
    // Nothing waits behind it: the timer the surface had started does not send it a second time.
    jest.advanceTimersByTime(SAVE_AFTER_MS * 2);
    expect(sent).toHaveLength(1);
});

test(`a refusal that lands after the surface closed is a receipt, and the next surface opens on the text it refused`, async () => {
    const { sent, write } = writes();
    const receipts: Receipt[] = [];
    const open = surface(write, receipts);
    open.type(`${DISK}the reader's words`);
    open.close();
    sent[0]?.answer.reject(new Error(`The sandbox is offline.`));
    await settle();

    expect(receipts).toEqual([{ tone: `problem`, title: `Couldn't save the instructions.`, detail: `The sandbox is offline.` }]);

    const reopened = surface(write, receipts);
    expect(reopened.kept()).toBe(`${DISK}the reader's words`);
    expect(reopened.failure.value).toBe(`The sandbox is offline.`);
    expect(reopened.status.value).toBe(`The sandbox is offline.`);

    // The next change is the retry, and it carries the refused text with it.
    reopened.type(`${DISK}the reader's words, again`);
    expect(reopened.failure.value).toBeUndefined();
    jest.advanceTimersByTime(SAVE_AFTER_MS);
    expect(sent.at(-1)?.text).toBe(`${DISK}the reader's words, again`);
    reopened.close();
});

test(`a refusal is said on the surface that is open, not as a receipt`, async () => {
    const { sent, write } = writes();
    const receipts: Receipt[] = [];
    const open = surface(write, receipts);
    open.type(`${DISK}words`);
    jest.advanceTimersByTime(SAVE_AFTER_MS);
    expect(open.status.value).toBe(`Saving…`);
    sent[0]?.answer.reject(new Error(``));
    await settle();

    expect(receipts).toEqual([]);
    // A refusal with no message of its own is said in the app's sentence.
    expect(open.status.value).toBe(`Couldn't save the instructions.`);
    open.close();
});

test(`leaving the page sends what still waits, ahead of the timer`, () => {
    const { sent, write } = writes();
    const open = surface(write, []);
    open.type(`${DISK}typed, then the tab closed`);
    window.dispatchEvent(new Event(`pagehide`));
    expect(sent.map((one) => one.text)).toEqual([`${DISK}typed, then the tab closed`]);
    open.close();
});

test(`a second surface on the document reads the write the first one left on its way`, () => {
    const { sent, write } = writes();
    const first = surface(write, []);
    first.type(`${DISK}from the first`);
    first.close();

    const second = surface(write, []);
    expect(second.kept()).toBe(`${DISK}from the first`);
    expect(second.status.value).toBe(`Saving…`);
    expect(sent).toHaveLength(1);
    second.close();
});

test(`typing back to what disk holds drops what waited, and leaving then writes nothing`, () => {
    const { sent, write } = writes();
    const open = surface(write, []);
    open.type(`${DISK}oops`);
    open.type(DISK);
    open.close();
    jest.advanceTimersByTime(SAVE_AFTER_MS * 2);
    expect(sent).toEqual([]);
});

// Mounted for real, as a second view of the document would be: the text it opens on and what its foot says.
describe(`<MarkdownDocument draft-key>`, () => {
    let app: App | undefined;
    afterEach(() => {
        app?.unmount();
        app = undefined;
        document.body.innerHTML = ``;
    });

    const mount = (text: string, write: (text: string) => Promise<void>, receipts: Receipt[]) => {
        const model = ref(text);
        const doc = ref<{ commit: () => void }>();
        const host = document.createElement(`div`);
        document.body.append(host);
        app = createApp({
            render: () =>
                h(MarkdownDocument, {
                    ref: doc,
                    modelValue: model.value,
                    "onUpdate:modelValue": (next: string) => (model.value = next),
                    editable: true,
                    save: `auto`,
                    stored: DISK,
                    draftKey: KEY,
                    write,
                    receipt: (said: Receipt) => receipts.push(said),
                }),
        });
        app.use(PrimeVue);
        app.component(`Icon`, IconStub);
        app.mount(host);
        return { host, model, commit: () => doc.value?.commit() };
    };

    test(`a view opened after a refusal shows the refused text and why, where the first view showed it too`, async () => {
        jest.useRealTimers();
        const receipts: Receipt[] = [];
        const refuse = (): Promise<void> => Promise.reject(new Error(`The sandbox is offline.`));
        const first = mount(`${DISK}typed here`, refuse, receipts);
        first.commit();
        await waitFor(() => expect(first.host.querySelector(`.text-danger`)?.textContent).toBe(`The sandbox is offline.`));
        app?.unmount();
        expect(receipts).toEqual([]);

        const second = mount(DISK, refuse, receipts);
        await nextTick();
        expect(second.model.value).toBe(`${DISK}typed here`);
        expect(second.host.querySelector(`.text-danger`)?.textContent).toBe(`The sandbox is offline.`);
    });
});
