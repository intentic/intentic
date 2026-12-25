import { createContext, runInContext } from "node:vm";
import { HERE_SCRIPT, HERE_SOURCE, userScriptParts } from "./userScripts";

// One page's world as the app makes it for a script: its way out, and the page's own reading.
const page = (source: string, runAt: string, wayOut: `bound` | `handler`) => {
    const said: Record<string, unknown>[] = [];
    const listeners = new Map<string, () => void>();
    const say = (text: string): void => void said.push(JSON.parse(text));
    const document = { readyState: `loading`, addEventListener: (kind: string, heard: () => void) => listeners.set(kind, heard) };
    const context = createContext({
        setTimeout,
        document,
        addEventListener: (kind: string, heard: () => void) => listeners.set(kind, heard),
        ...(wayOut === `bound` ? { say_a: say } : { webkit: { messageHandlers: { say_a: { postMessage: say } } } }),
    });
    const about = JSON.stringify({ id: `a`, name: `Sizes`, version: `1`, runAt, say: `say_a` });
    // As the app fills them in (scripts.rs `around`).
    const [opening, body, after] = userScriptParts();
    for (const text of [opening.replaceAll(HERE_SCRIPT, about), body.replace(HERE_SOURCE, () => source), after]) {
        try {
            runInContext(text, context);
            // allow(silent-catch): one that does not parse is what the text after it is for
        } catch {}
    }
    return {
        said,
        answer: (n: number, given: unknown) => runInContext(`globalThis.intenticHeard(${n}, ${JSON.stringify(given)})`, context),
        reaches: async (state: string, event: string) => {
            document.readyState = state;
            listeners.get(event)?.();
            await turn();
        },
    };
};
// Past the script's own promises and any `setTimeout(…, 0)` it queued before.
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

describe(`what the app runs around a script`, () => {
    it.each([`bound`, `handler`] as const)(`carries its lines and its values out by a way that is %s`, async (wayOut) => {
        const at = page(
            `const seen = (await intentic.storage.get("seen")) ?? 0; await intentic.storage.set("seen", seen + 1); intentic.log(seen);`,
            `document_start`,
            wayOut,
        );
        await turn();
        expect(at.said).toEqual([{ op: `get`, n: 1, key: `seen` }]);
        at.answer(1, { ok: true, value: 4 });
        await turn();
        expect(at.said[1]).toEqual({ op: `set`, n: 2, key: `seen`, value: 5 });
        at.answer(2, { ok: false, message: `It is full.` });
        await turn();
        expect(at.said[2]).toMatchObject({ op: `log`, level: `error`, text: expect.stringContaining(`It is full.`) });
    });

    it(`waits for the moment the script asked for`, async () => {
        const start = page(`intentic.log("ran")`, `document_start`, `bound`);
        const end = page(`intentic.log("ran")`, `document_end`, `bound`);
        const idle = page(`intentic.log("ran")`, `document_idle`, `bound`);
        await turn();
        expect([start, end, idle].map(({ said }) => said.length)).toEqual([1, 0, 0]);
        await Promise.all([end, idle].map((one) => one.reaches(`interactive`, `DOMContentLoaded`)));
        expect([end, idle].map(({ said }) => said.length)).toEqual([1, 0]);
        await idle.reaches(`complete`, `load`);
        expect(idle.said.length).toBe(1);
    });

    it(`says of a script that does not parse that it did not run`, () => {
        const { said } = page(`const = 1`, `document_start`, `bound`);
        expect(said).toMatchObject([{ level: `error`, text: expect.stringContaining(`does not parse`) }]);
    });
});
