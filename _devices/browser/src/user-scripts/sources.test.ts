import { createContext, runInContext } from "node:vm";
import { installedSource, openingSource, PARSED_SOURCE, type ScriptMessage, type TryOutcome, trySources } from "./index.js";

// A world as a browser gives a script one: its globals, and the listeners it adds.
const world = () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const said: ScriptMessage[] = [];
    const kept = new Map<string, unknown>();
    const context = createContext({
        setTimeout,
        addEventListener: (kind: string, heard: (event: unknown) => void) => listeners.set(kind, heard),
        said: (message: ScriptMessage) => {
            said.push(message);
            if (message.op === "log" || message.key === undefined) {
                return Promise.resolve({ ok: true });
            }
            if (message.op === "set") {
                kept.set(message.key, message.value);
            }
            return Promise.resolve(
                message.key === "full" ? { ok: false, message: "It is full." } : { ok: true, value: kept.get(message.key) ?? null },
            );
        },
    });
    return {
        said,
        run: (text: string): unknown => runInContext(text, context),
        throws: (error: string, filename: string): void => {
            listeners.get("error")?.({ type: "error", error: runInContext(error, context), filename, message: "said by the browser" });
        },
    };
};

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
const logged = (said: readonly ScriptMessage[]): string[] =>
    said.filter(({ op }) => op === "log").map(({ level, text }) => `${level}: ${text?.split("\n")[0]}`);

const installed = async (source: string): Promise<ReturnType<typeof world>> => {
    const at = world();
    at.run(openingSource(`{ id: "a", name: "A script", version: "1.0" }`, "(message) => said(message)"));
    try {
        at.run(installedSource(source));
        // A script that does not parse is what the text after it is for
    } catch {}
    at.run(PARSED_SOURCE);
    await settled();
    return at;
};

describe("an installed script", () => {
    it("logs, keeps values of its own, and may await and return at its top level", async () => {
        const { said } = await installed(`intentic.log(intentic.script.name, 1, { a: [2] });
await intentic.storage.set("seen", { n: 3 });
intentic.warn(await intentic.storage.get("seen"));
return 1; // the rest is a comment`);
        expect(logged(said)).toEqual(['log: A script 1 {"a":[2]}', 'warn: {"n":3}']);
    });

    it("logs what it throws, with what the browser says of a value it could not keep", async () => {
        const { said } = await installed(`await intentic.storage.set("full", 1);`);
        expect(logged(said)).toEqual(["error: Uncaught Error: It is full."]);
    });

    it("says that it did not parse, and nothing of it runs", async () => {
        const { said } = await installed(`intentic.log("first"); const broken = ;`);
        expect(logged(said)).toEqual(["error: This script did not run: it does not parse. script_try shows why."]);
    });

    it("logs an error of its own thrown later, and none of the page's", async () => {
        const { said, throws } = await installed(`intentic.log("on");`);
        throws(`new TypeError("mine")`, "");
        throws(`new TypeError("the page's")`, "https://a.test/app.js");
        throws(`null`, "");
        expect(logged(said)).toEqual(["log: on", "error: Uncaught TypeError: mine"]);
    });
});

const tried = async (code: string, settleMs = 0): Promise<TryOutcome> => {
    const at = world();
    const [opening = "", body = "", last = ""] = trySources(code, 30, settleMs);
    at.run(opening);
    try {
        at.run(body);
        // As above.
    } catch {}
    // SAFETY: the last text answers a TryOutcome, which is what is under test.
    return JSON.parse(JSON.stringify(await at.run(last))) as TryOutcome;
};

describe("a script being tried", () => {
    it("answers what it returned and logged, late lines too where it is given time", async () => {
        expect(await tried(`intentic.log("a"); setTimeout(() => intentic.log("b"), 5); return { n: 1 };`, 20)).toEqual({
            parsed: true,
            ok: true,
            value: `{"n":1}`,
            logs: [
                { level: "log", text: "a" },
                { level: "log", text: "b" },
            ],
        });
    });

    it("answers what it threw, that it is still going, or that it does not parse", async () => {
        const threw = await tried(`throw new Error("no");`);
        expect([threw.ok, threw.error?.split("\n")[0]]).toEqual([false, "Error: no"]);
        expect(await tried(`await new Promise(() => {});`)).toEqual({ parsed: true, ok: true, pending: true, logs: [] });
        expect(await tried(`const = 1;`)).toEqual({ parsed: false, logs: [] });
    });
});
