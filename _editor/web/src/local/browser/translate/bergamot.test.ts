import { bergamot, type Model } from "./bergamot";

// Mozilla's engine, stood in for by a script of the same shape that says what it was asked in place of a translation.
const SCRIPT = `
function loadBergamot(settings) {
    class List { constructor() { this.all = []; } push_back(one) { this.all.push(one); } delete() { this.gone = true; } }
    class AlignedMemory { constructor(size, alignment) { this.bytes = new Uint8Array(size); this.alignment = alignment; } getByteArrayView() { return this.bytes; } }
    const answers = (says, texts, options) => ({
        size: () => texts.all.length,
        get: (at) => ({ getTranslatedText: () => says + (options.all[at].html ? " html " : " plain ") + texts.all[at] }),
        delete: () => undefined,
    });
    const module = {
        AlignedMemory,
        AlignedMemoryList: List,
        VectorString: List,
        VectorResponseOptions: List,
        TranslationModel: class { constructor(from, to, config, model, lex, vocabs) { this.is = from + ">" + to + " " + [model, lex, ...vocabs.all].map(({ bytes, alignment }) => bytes[0] + "@" + alignment).join(" "); } },
        BlockingService: class {
            translate(model, texts, options) { return answers("[" + model.is + "]", texts, options); }
            translateViaPivoting(first, second, texts, options) { return answers("[" + first.is + "][" + second.is + "]", texts, options); }
        },
    };
    settings.wasmBinary.byteLength === 0 ? settings.onAbort("no engine") : settings.onRuntimeInitialized();
    return module;
}`;
const script = new TextEncoder().encode(SCRIPT).buffer;
const bytes = (of: number): ArrayBuffer => new Uint8Array([of]).buffer;
const model = (from: string, to: string): Model => ({ from, to, model: bytes(1), lex: bytes(2), vocabs: [bytes(3)] });

it(`gives the marked and the plain apart, and hands both back in their order`, async () => {
    const translate = await bergamot({ script, wasm: bytes(0), models: [model(`de`, `en`)] });
    expect(
        translate([
            { text: `a < b`, marked: false },
            { text: `<b1>c</b1>`, marked: true },
            { text: `d`, marked: false },
        ]),
    ).toEqual([`[de>en 1@256 2@64 3@64] plain a < b`, `[de>en 1@256 2@64 3@64] html <b1>c</b1>`, `[de>en 1@256 2@64 3@64] plain d`]);
});

it(`goes through both models where there are two`, async () => {
    const translate = await bergamot({ script, wasm: bytes(0), models: [model(`de`, `en`), model(`en`, `pl`)] });
    expect(translate([{ text: `a`, marked: false }])).toEqual([`[de>en 1@256 2@64 3@64][en>pl 1@256 2@64 3@64] plain a`]);
});

it(`fails where the engine stops or has no model`, async () => {
    await expect(bergamot({ script, wasm: new ArrayBuffer(0), models: [model(`de`, `en`)] })).rejects.toThrow(`no engine`);
    await expect(bergamot({ script, wasm: bytes(0), models: [] })).rejects.toThrow(`nothing to translate with`);
});
