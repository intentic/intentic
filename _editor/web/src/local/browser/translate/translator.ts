import type { LocalBrowserHost, LocalBrowserTranslationJob, LocalBrowserTranslator } from "../../../app/environments/localHost";
import type { Parts } from "./bergamot";
import type { Said, Told } from "./translateWorker";

// THE WORDS OF THE PAGES IN FRONT, TRANSLATED BY THIS ONE, for the app that has them from there (its browser/translate.rs).
// What does it is Mozilla's and runs in a worker (bergamot.ts): begun with the first words, ended a while after the last
// ones, or for another pair of languages, since it holds some hundred megabytes for as long as it is there. The words are
// text to it and to this page, whatever they say.

type Host = Pick<LocalBrowserHost, `onTranslate` | `translated` | `translationPart`>;

const IDLE_MS = 90_000;
/** A few lines take a second or two, and at first as long again to begin; a page waits for a minute. */
const TAKES_MS = 55_000;

/** Whether this browser can run it: its arithmetic is of a kind that came to WebAssembly in 2021. */
export const canTranslate = (): boolean =>
    typeof Worker === `function` &&
    typeof WebAssembly === `object` &&
    // A function that makes one vector of sixteen bytes.
    WebAssembly.validate(
        new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]),
    );

const begun = (): Worker => new Worker(new URL(`./translateWorker.ts`, import.meta.url), { type: `module`, name: `translate` });

const partsOf = async (host: Host, { script, wasm, models }: LocalBrowserTranslator): Promise<Parts> => {
    const part = (name: string): Promise<ArrayBuffer> => host.translationPart(name);
    const [ofScript, ofWasm, ...ofModels] = await Promise.all([
        part(script),
        part(wasm),
        ...models.map(async ({ from, to, model, lex, vocabs }) => ({
            from,
            to,
            model: await part(model),
            lex: await part(lex),
            vocabs: await Promise.all(vocabs.map(part)),
        })),
    ]);
    return { script: ofScript, wasm: ofWasm, models: ofModels };
};

class Translator {
    private worker: { readonly of: string; readonly is: Worker } | undefined;
    private readonly waiting: LocalBrowserTranslationJob[] = [];
    private isAtIt = false;
    private rests: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly host: Host,
        private readonly begin: () => Worker,
    ) {}

    take(job: LocalBrowserTranslationJob): void {
        this.waiting.push(job);
        void this.goOn();
    }

    end(): void {
        clearTimeout(this.rests);
        this.worker?.is.terminate();
        this.worker = undefined;
    }

    private async goOn(): Promise<void> {
        if (this.isAtIt) {
            return;
        }
        this.isAtIt = true;
        clearTimeout(this.rests);
        for (let job = this.waiting.shift(); job !== undefined; job = this.waiting.shift()) {
            const made = await this.made(job).catch((error: unknown) => {
                console.warn(`browser: a page was not translated`, error);
                // Whatever is wrong with it is not there in another.
                this.end();
                return undefined;
            });
            await this.host.translated(job.job, made).catch((error: unknown) => console.warn(`browser: a translation was not taken`, error));
        }
        this.isAtIt = false;
        this.rests = setTimeout(() => this.end(), IDLE_MS);
    }

    private async made(job: LocalBrowserTranslationJob): Promise<readonly string[]> {
        const worker = await this.workerFor(job.with);
        const over = new AbortController();
        const said = await new Promise<Said>((resolve, reject) => {
            const hears = { signal: over.signal };
            worker.addEventListener(`message`, ({ data }: MessageEvent<Said>) => resolve(data), hears);
            worker.addEventListener(`error`, ({ message }) => reject(new Error(message)), hears);
            const late = setTimeout(() => reject(new Error(`it takes too long`)), TAKES_MS);
            over.signal.addEventListener(`abort`, () => clearTimeout(late));
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's, which takes no origin
            worker.postMessage({ texts: job.texts } satisfies Told);
        }).finally(() => over.abort());
        if (`failed` in said) {
            throw new Error(said.failed);
        }
        return said.made;
    }

    private async workerFor(wanted: LocalBrowserTranslator): Promise<Worker> {
        const of = JSON.stringify(wanted);
        if (this.worker?.of === of) {
            return this.worker.is;
        }
        this.end();
        const parts = await partsOf(this.host, wanted);
        const is = this.begin();
        const files = [parts.script, parts.wasm, ...parts.models.flatMap(({ model, lex, vocabs }) => [model, lex, ...vocabs])];
        is.postMessage({ parts } satisfies Told, files);
        this.worker = { of, is };
        return is;
    }
}

/** Translates what the app hears from its pages, until it is told to stop. */
export const translatePages = (host: Host, begin: () => Worker = begun): (() => void) => {
    const translator = new Translator(host, begin);
    const stop = host.onTranslate((job) => translator.take(job));
    return () => {
        stop();
        translator.end();
    };
};
