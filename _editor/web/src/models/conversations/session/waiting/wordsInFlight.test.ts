import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { computed, ref, shallowRef } from "vue";
import { HeardQueue } from "./heardQueue";
import { SHOWN_WITHIN_MS, WordsInFlight } from "./wordsInFlight";

// Words between places, against a queue and a transcript that are nothing but refs. Words a refusal hands back are
// unsent.test.ts's, over a whole conversation.

const made = () => {
    const queue = new HeardQueue();
    const drawn = shallowRef<readonly string[]>([]);
    const streaming = ref(false);
    const away = ref(false);
    // How often what the transcript draws is asked for: what a streamed frame would cost.
    const asked = jest.fn();
    const prompts = computed(() => {
        asked();
        return drawn.value;
    });
    const words = new WordsInFlight({ queue, prompts, streaming, away: () => away.value });
    const texts = (): string[] => words.sent.value.map(({ text }) => text);
    return { words, texts, queue, drawn, away, asked };
};
const listing = (...ids: string[]): ConversationQueue => ({ items: ids.map((id) => ({ id, text: id, voice: `person`, queuedAt: 1, revision: 1 })), revision: 1 });

afterEach(() => {
    jest.useRealTimers();
});

it.each<[string, (made: { queue: HeardQueue; drawn: { value: readonly string[] } }) => void]>([
    [`the transcript draws them`, ({ drawn }) => (drawn.value = [`m0`, `m1`])],
    [`the queue lists them`, ({ queue }) => queue.hear(listing(`m1`))],
])(`goes in the same tick %s, and never comes back`, (_name, show) => {
    const { words, texts, queue, drawn } = made();
    const { key } = words.begin(`ship it`, []);
    show({ queue, drawn });
    // Not known by its id yet, so nothing on screen can be told to be it.
    expect(texts()).toEqual([`ship it`]);
    words.named(key, `m1`);
    expect(texts()).toEqual([]);
    drawn.value = [];
    queue.forget();
    words.took(key, `steered`);
    expect(texts()).toEqual([]);
});

// One turn joins what waited together in one row, which names only the first of them.
it(`keeps words that left the queue together until the row that joins them, drawn once and never fading in`, () => {
    const { words, texts, drawn } = made();
    const left = [
        { id: `m1`, text: `ship it` },
        { id: `m2`, text: `and the docs`, attachments: [`a.png`] },
    ];
    words.standOn(left, `taken`);
    // The press's own answer and the roster both say they left.
    words.standOn(left.slice(0, 1), `taken`);
    expect(words.sent.value.map(({ text, attachments, stood }) => [text, attachments, stood])).toEqual([
        [`ship it`, [], true],
        [`and the docs`, [`a.png`], true],
    ]);
    drawn.value = [`m1`];
    expect(texts()).toEqual([]);
});

// The sandbox moves its queue twice before it answers a press: no longer held, then taken.
it(`keeps words a press let go in one place while the sandbox moves them, and out of the queue it still lists them in`, () => {
    const { words, texts, queue, drawn } = made();
    queue.hear({ ...listing(`m1`, `m2`), paused: `refused` });
    const press = words.letGo([{ id: `m1`, text: `ship it` }]);
    const shown = () => [texts(), words.queue.value?.items.map(({ id }) => id)];
    expect(shown()).toEqual([[`ship it`], [`m2`]]);
    queue.hear({ ...listing(`m1`, `m2`), revision: 2 });
    expect(shown()).toEqual([[`ship it`], [`m2`]]);
    queue.hear({ ...listing(`m2`), revision: 3 });
    expect(shown()).toEqual([[`ship it`], [`m2`]]);
    words.letWent(press);
    expect(shown()).toEqual([[`ship it`], [`m2`]]);
    drawn.value = [`m1`];
    expect(shown()).toEqual([[], [`m2`]]);
});

it(`puts words a press let go back where they waited when the sandbox still holds them`, () => {
    const { words, texts, queue } = made();
    queue.hear({ ...listing(`m1`), paused: `refused` });
    words.letWent(words.letGo([{ id: `m1`, text: `ship it` }]));
    expect(texts()).toEqual([]);
    expect(words.queue.value).toBe(queue.value);
});

it(`lets go of taken words never shown here after a while, but not of words nobody answered for, nor while the sandbox is away`, () => {
    jest.useFakeTimers();
    const { words, texts, away } = made();
    words.named(words.begin(`still going`, []).key, `m1`);
    words.standOn([{ id: `m2`, text: `taken` }], `taken`);
    away.value = true;
    jest.advanceTimersByTime(SHOWN_WITHIN_MS);
    expect(texts()).toEqual([`still going`, `taken`]);
    away.value = false;
    jest.advanceTimersByTime(SHOWN_WITHIN_MS - 1);
    expect(texts()).toEqual([`still going`, `taken`]);
    jest.advanceTimersByTime(1);
    expect(texts()).toEqual([`still going`]);
});

// A streamed answer writes the transcript on every frame.
it(`reads nothing of the transcript while no words are in flight`, () => {
    const { words, drawn, asked } = made();
    drawn.value = [`m0`];
    expect(asked).not.toHaveBeenCalled();
    const { key } = words.begin(`ship it`, []);
    words.end(key);
    asked.mockClear();
    drawn.value = [`m0`, `m9`];
    expect(asked).not.toHaveBeenCalled();
});
