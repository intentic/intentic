import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { LocalBrowserHost, LocalBrowserTranslationJob, LocalBrowserTranslator } from "../../../app/environments/localHost";
import type { Said, Told } from "./translateWorker";
import { translatePages } from "./translator";

const partsOf = (from: string): LocalBrowserTranslator => ({
    script: `script`,
    wasm: `wasm`,
    models: [{ from, to: `en`, model: `${from}.model`, lex: `${from}.lex`, vocabs: [`${from}.vocab`] }],
});
const job = (id: number, text: string, from = `de`): LocalBrowserTranslationJob => ({
    job: id,
    with: partsOf(from),
    texts: [{ text, marked: false }],
});

/** A worker that answers with `makes`, and what was said to each. */
const workers = (makes: (texts: readonly { text: string }[]) => Said | undefined) => {
    const all: { told: Told[]; ended: boolean }[] = [];
    const begin = (): Worker => {
        const its = { told: [] as Told[], ended: false };
        all.push(its);
        const worker = Object.assign(new EventTarget(), {
            postMessage: (told: Told) => {
                its.told.push(told);
                const said = `texts` in told ? makes(told.texts) : undefined;
                if (said !== undefined) {
                    queueMicrotask(() => worker.dispatchEvent(new MessageEvent(`message`, { data: said })));
                }
            },
            terminate: () => (its.ended = true),
        });
        // SAFETY: the translator listens to a worker, posts to it and ends it, and no more.
        return worker as unknown as Worker;
    };
    return { all, begin };
};
const loud = (texts: readonly { text: string }[]): Said => ({ made: texts.map(({ text }) => text.toUpperCase()) });

const hosted = () => {
    let hear: ((job: LocalBrowserTranslationJob) => void) | undefined;
    const translated = jest.fn(async (_job: number, _made: readonly string[] | undefined) => undefined);
    const translationPart = jest.fn(async (_name: string) => new ArrayBuffer(4));
    const host = unstubbed<LocalBrowserHost>(`host`, {
        translated,
        translationPart,
        onTranslate: (said) => {
            hear = said;
            return () => (hear = undefined);
        },
    });
    return { host, translated, translationPart, asks: (one: LocalBrowserTranslationJob) => hear?.(one), hears: () => hear !== undefined };
};

it(`answers in the order it was asked, with one worker for one pair`, async () => {
    const { all, begin } = workers(loud);
    const { host, translated, translationPart, asks } = hosted();
    const stop = translatePages(host, begin);
    asks(job(1, `eins`));
    asks(job(2, `zwei`));
    await waitFor(() =>
        expect(translated.mock.calls).toEqual([
            [1, [`EINS`]],
            [2, [`ZWEI`]],
        ]),
    );
    expect(all.length).toBe(1);
    expect(translationPart.mock.calls.map(([name]) => name)).toEqual([`script`, `wasm`, `de.model`, `de.lex`, `de.vocab`]);
    stop();
    expect(all[0]?.ended).toBe(true);
});

it(`ends the worker of one pair before it begins another's`, async () => {
    const { all, begin } = workers(loud);
    const { host, translated, asks } = hosted();
    const stop = translatePages(host, begin);
    asks(job(1, `eins`));
    asks(job(2, `jeden`, `pl`));
    await waitFor(() => expect(translated.mock.calls.length).toBe(2));
    expect(all.map(({ ended }) => ended)).toEqual([true, false]);
    stop();
});

it(`says that nothing was made where the worker fails, and begins afresh`, async () => {
    const warned = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    const { all, begin } = workers((texts) => (texts[0]?.text === `bad` ? { failed: `no memory` } : loud(texts)));
    const { host, translated, asks } = hosted();
    const stop = translatePages(host, begin);
    asks(job(1, `bad`));
    asks(job(2, `gut`));
    await waitFor(() =>
        expect(translated.mock.calls).toEqual([
            [1, undefined],
            [2, [`GUT`]],
        ]),
    );
    expect(all.map(({ ended }) => ended)).toEqual([true, false]);
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
    stop();
});

it(`hears nothing more once it is told to stop`, () => {
    const { host, hears } = hosted();
    const stop = translatePages(host, workers(loud).begin);
    expect(hears()).toBe(true);
    stop();
    expect(hears()).toBe(false);
});
