// The card's keys and what it tells a screen reader. Its keys are taken from the whole window while words wait on it, so
// what it must not take is as much the point as what it does: a reader typing in a composer keeps their Enter.
import "@intentic/testing/dom";
import { t } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import type { Addressed, MissedWake, WakeMode, WakePhase, WakeReadiness } from "../../../models/voice/useWakeListener";
import { mounting } from "../../../testing/mounting";
import type { PendingWake, SentWake } from "./wakeDelivery";

jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
const { default: WakeCard } = await import(`./WakeCard.vue`);

const listener = {
    enabled: ref(true),
    phase: ref<WakePhase>(`listening`),
    mode: ref<WakeMode>(`wake`),
    modeUntil: ref<number>(),
    modeSpan: ref<number>(),
    pausedUntil: ref<number>(),
    error: ref<undefined>(),
    names: ref([`Teni`]),
    word: ref(`Teni`),
    level: ref(0),
    opensAt: ref(0.02),
    speaking: ref(false),
    hearing: ref(0),
    addressed: ref<Addressed>(),
    readiness: ref<WakeReadiness>({ state: `ready` }),
    held: ref(false),
    missed: ref<MissedWake>(),
    deafTo: ref<`dictation` | `voice`>(),
    micLabel: ref<string>(),
};
const pending = ref<PendingWake>();
const did: string[] = [];
// Whether the reader has the card in hand, as last told to the delivery.
let inHand = false;
const delivery = {
    pending,
    sent: ref<SentWake>(),
    cancelled: ref<PendingWake>(),
    putBack: () => did.push(`put back`),
    sendNow: () => did.push(`send`),
    cancel: () => did.push(`cancel`),
    switchRoute: () => did.push(`switch`),
    edit: (text: string) => {
        did.push(`edit ${text}`);
        pending.value = pending.value && { ...pending.value, text };
    },
    keep: (_: `reader` | `speaking`, on: boolean) => {
        inHand = on;
    },
};
const card = (text: string): PendingWake => ({ text, name: `Teni`, next: undefined, to: { route: { kind: `new`, why: `asked` }, title: undefined }, instead: undefined, until: undefined, switched: false, unsure: false });

const mount = mounting();
const cardUp = async (): Promise<void> => {
    mount(WakeCard, { listener, delivery }, { plugins: [(app) => app.use(PrimeVue)] });
    pending.value = card(`Fix the build.`);
    await nextTick();
};
const press = (key: string, on: EventTarget = document.body): KeyboardEvent => {
    const event = new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true });
    on.dispatchEvent(event);
    return event;
};
const words = (): HTMLTextAreaElement | null => document.querySelector(`[data-wake="edit"]`);
const told = (): string | undefined => document.querySelector(`[role="status"]`)?.textContent ?? undefined;
const composer = (): HTMLTextAreaElement => {
    const field = document.createElement(`textarea`);
    document.body.append(field);
    field.focus();
    return field;
};

afterEach(() => {
    pending.value = undefined;
    listener.addressed.value = undefined;
    listener.missed.value = undefined;
    inHand = false;
    did.length = 0;
});

test(`Enter sends and Escape drops while nothing on the page takes keys`, async () => {
    await cardUp();
    expect(press(`Enter`).defaultPrevented).toBe(true);
    expect(press(`Escape`).defaultPrevented).toBe(true);
    expect(did).toEqual([`send`, `cancel`]);
});

test(`words a spoken "cancel" took off the card are shown for a moment with the way to put them back`, async () => {
    await cardUp();
    delivery.cancelled.value = pending.value;
    pending.value = undefined;
    await nextTick();
    expect(document.querySelector(`section[data-wake="cancelled"]`)?.textContent).toContain(`Fix the build.`);
    document.querySelector<HTMLButtonElement>(`section[data-wake="cancelled"] button`)?.click();
    expect(did).toEqual([`put back`]);
    delivery.cancelled.value = undefined;
});

test(`Enter stays with a field the reader is typing in, and coming up never moves them out of it`, async () => {
    const field = composer();
    await cardUp();
    expect(press(`Enter`, field).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field);
    expect(did).toEqual([]);
    press(`Escape`, field);
    expect(did).toEqual([`cancel`]);
});

test(`with no words waiting, neither key is taken`, async () => {
    await cardUp();
    pending.value = undefined;
    await nextTick();
    expect([press(`Enter`), press(`Escape`)].map((event) => event.defaultPrevented)).toEqual([false, false]);
    expect(did).toEqual([]);
});

test(`Escape in the words being corrected leaves them first, and only then drops the card`, async () => {
    await cardUp();
    const field = words();
    field?.focus();
    await nextTick();
    expect(inHand).toBe(true);
    press(`Escape`, field ?? undefined);
    await nextTick();
    expect(document.activeElement).not.toBe(field);
    expect([inHand, did]).toEqual([false, []]);
    press(`Escape`);
    expect(did).toEqual([`cancel`]);
});

test(`a screen reader hears a request once and whole, then only what was added, and never a guess or its own typing`, async () => {
    await cardUp();
    const first = told();
    expect(first).toContain(`Fix the build.`);

    listener.addressed.value = { words: `and run the`, settled: false, name: `Teni` };
    await nextTick();
    expect(told()).toBe(first);

    listener.addressed.value = undefined;
    pending.value = card(`Fix the build. And run the tests.`);
    await nextTick();
    expect(told()).toContain(`And run the tests.`);
    expect(told()).not.toContain(`Fix the build.`);

    const field = words();
    const before = told();
    field?.focus();
    if (field !== null) {
        field.value = `Fix the build. And run all the tests.`;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
    }
    await nextTick();
    expect(did).toContain(`edit Fix the build. And run all the tests.`);
    expect(told()).toBe(before);
});

test(`words said over the card that went nowhere hold it and say why, and ones lost before it came up do not`, async () => {
    const line = (): string | undefined => document.querySelector(`section[data-wake] p`)?.textContent ?? undefined;
    listener.missed.value = { why: `lost`, words: `` };
    await cardUp();
    expect([inHand, line()?.includes(t(`chat.wake.line.lost`))]).toEqual([false, false]);

    listener.missed.value = { why: `misheard`, words: `the onions` };
    await nextTick();
    expect(inHand).toBe(true);
    expect(line()).toContain(t(`chat.wake.line.notAdded`, { word: `Teni` }));
    expect(told()).toContain(t(`chat.wake.line.notAdded`, { word: `Teni` }));

    listener.missed.value = undefined;
    await nextTick();
    expect(inHand).toBe(false);
});

test(`seated in Home's text area, Enter there sends the waiting words until something is typed, and what Home says itself is left out`, async () => {
    mount(WakeCard, { listener, delivery, seated: true }, { plugins: [(app) => app.use(PrimeVue)] });
    // The text area it stands in: a form with a field of its own.
    const form = document.createElement(`form`);
    const field = document.createElement(`textarea`);
    form.append(document.querySelector(`[role="status"]`)?.parentElement ?? ``, field);
    document.body.append(form);
    pending.value = card(`Fix the build.`);
    await nextTick();
    expect(form.querySelector(`section[data-wake]`)).not.toBeNull();

    field.focus();
    expect(press(`Enter`, field).defaultPrevented).toBe(true);
    field.value = `my own words`;
    expect(press(`Enter`, field).defaultPrevented).toBe(false);
    expect(did).toEqual([`send`]);

    pending.value = undefined;
    const went = card(``).to;
    delivery.sent.value = { text: `Fix the build.`, to: { ...went, route: { kind: `continue`, id: `home`, why: `home` } }, id: `home`, at: 0 };
    await nextTick();
    expect(form.querySelector(`section[data-wake="sent"]`)).toBeNull();
    // Another role called there works in a chat of its own, which Home's list of requests does not say.
    delivery.sent.value = { text: `Fix the build.`, to: went, id: `a`, at: 0 };
    await nextTick();
    expect(form.querySelector(`section[data-wake="sent"]`)).not.toBeNull();
    delivery.sent.value = undefined;
    form.remove();
});
