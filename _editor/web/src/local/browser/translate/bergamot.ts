// MOZILLA'S TRANSLATOR, as far as this uses it: Bergamot, which Firefox translates pages with, as the WebAssembly and the script
// Mozilla makes of it, and its models. All of them are fetched by the app from Mozilla once the reader wants a page translated
// (the desktop app's browser/translate/), under the Mozilla Public License 2.0; none is in this repository or in the app.

/** What one language is made another with. */
export interface Model {
    readonly from: string;
    readonly to: string;
    readonly model: ArrayBuffer;
    readonly lex: ArrayBuffer;
    /** The words of both languages, or of each apart. */
    readonly vocabs: readonly ArrayBuffer[];
}

export interface Parts {
    readonly script: ArrayBuffer;
    readonly wasm: ArrayBuffer;
    /** One, or two of which the second goes on from what the first made. */
    readonly models: readonly Model[];
}

export interface Words {
    readonly text: string;
    /** It has marks in it, which are written as HTML's are, and go where the words round them go. */
    readonly marked: boolean;
}

export type Translate = (texts: readonly Words[]) => string[];

/* What the script makes, as its own `index.d.ts` in Firefox has it. Everything it hands out stays until it is let go of. */
interface Held {
    delete(): void;
}
interface List<Item> extends Held {
    push_back(item: Item): void;
}
interface Memory extends Held {
    getByteArrayView(): Uint8Array;
}
interface Answers extends Held {
    size(): number;
    get(at: number): { getTranslatedText(): string };
}
type Loaded = object;
type Options = { readonly qualityScores: boolean; readonly alignment: boolean; readonly html: boolean };
interface Bergamot {
    readonly AlignedMemory: new (size: number, alignment: number) => Memory;
    readonly AlignedMemoryList: new () => List<Memory>;
    readonly TranslationModel: new (
        from: string,
        to: string,
        config: string,
        model: Memory,
        lex: Memory,
        vocabs: List<Memory>,
        quality: null,
    ) => Loaded;
    readonly BlockingService: new (config: { readonly cacheSize: number }) => {
        translate(model: Loaded, texts: List<string>, options: List<Options>): Answers;
        translateViaPivoting(first: Loaded, second: Loaded, texts: List<string>, options: List<Options>): Answers;
    };
    readonly VectorString: new () => List<string>;
    readonly VectorResponseOptions: new () => List<Options>;
}
interface Settings {
    readonly wasmBinary: ArrayBuffer;
    readonly onRuntimeInitialized: () => void;
    readonly onAbort: (why: unknown) => void;
    readonly print: (line: string) => void;
    readonly printErr: (line: string) => void;
}

/** How Firefox runs its models, but for the sentences that make one long one: a page is given a few lines at a time. */
const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAlphaAll
alignment: soft
`;
/** Where in memory each file has to begin, as a multiple of so many bytes. */
const MODEL = 256;
const OTHERS = 64;

const started = (script: ArrayBuffer, wasmBinary: ArrayBuffer): Promise<Bergamot> =>
    new Promise((resolve, reject) => {
        // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- Mozilla's own script, which the app holds to its hash; it declares one function and exports nothing
        const load = new Function(`${new TextDecoder().decode(script)}\nreturn loadBergamot;`)() as (settings: Settings) => Bergamot;
        const bergamot = load({
            wasmBinary,
            // It has yet to be handed back when this is called.
            onRuntimeInitialized: () => queueMicrotask(() => resolve(bergamot)),
            onAbort: (why) => reject(new Error(`the translator stopped: ${String(why)}`)),
            print: () => undefined,
            printErr: (line) => console.warn(`translate: ${line}`),
        });
    });

const listed = <Item>(list: List<Item>, items: readonly Item[]): List<Item> => {
    items.forEach((item) => list.push_back(item));
    return list;
};

export const bergamot = async ({ script, wasm, models }: Parts): Promise<Translate> => {
    const { AlignedMemory, AlignedMemoryList, TranslationModel, BlockingService, VectorString, VectorResponseOptions } = await started(script, wasm);
    const held = (bytes: ArrayBuffer, alignment: number): Memory => {
        const memory = new AlignedMemory(bytes.byteLength, alignment);
        memory.getByteArrayView().set(new Uint8Array(bytes));
        return memory;
    };
    const [first, second] = models.map(
        ({ from, to, model, lex, vocabs }) =>
            new TranslationModel(
                from,
                to,
                CONFIG,
                held(model, MODEL),
                held(lex, OTHERS),
                listed(
                    new AlignedMemoryList(),
                    vocabs.map((vocab) => held(vocab, OTHERS)),
                ),
                null,
            ),
    );
    if (first === undefined) {
        throw new Error(`there is nothing to translate with`);
    }
    const service = new BlockingService({ cacheSize: 0 });
    const translated = (texts: readonly string[], html: boolean): string[] => {
        const given = listed(new VectorString(), texts);
        const options = listed(
            new VectorResponseOptions(),
            texts.map(() => ({ qualityScores: false, alignment: html, html })),
        );
        const answers = second === undefined ? service.translate(first, given, options) : service.translateViaPivoting(first, second, given, options);
        try {
            return Array.from({ length: answers.size() }, (_, at) => answers.get(at).getTranslatedText());
        } finally {
            [given, options, answers].forEach((one) => one.delete());
        }
    };
    return (texts) => {
        // What has no marks is no HTML: an `&` or a `<` in it is one.
        const [marked, plain] = [true, false].map((is) => {
            const some = texts.filter((words) => words.marked === is).map(({ text }) => text);
            return (some.length === 0 ? [] : translated(some, is)).values();
        });
        return texts.map((words) => (words.marked ? marked : plain)?.next().value ?? words.text);
    };
};
