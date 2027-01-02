import { createCliProxyClient } from "../translator.js";
import { createTranslatorWindows, kimiWindowsIn, type Windows, windowsIn } from "../routes/translator-windows.js";

const TABLE: Windows = new Map([
    ["kimi-k3.1-pro", 1_048_576],
    ["kimi-k3.2-flash", 1_048_576],
    ["kimi-k2", 131_072],
]);
const PRO: Windows = new Map([["k3.1-pro", 1_048_576]]);
const PLUS: Windows = new Map([["k3.1-pro", 262_144]]);
const UNREAD: Windows = new Map();

const windowsOver = (lists: readonly Windows[], table: Windows = TABLE) =>
    createTranslatorWindows({ table: async () => table, kimiAccounts: async () => lists.map((list, index) => ({ name: `k${String(index)}`, read: async () => list })) });

describe("a Kimi model's window goes by the plans that serve it", () => {
    test("K3.2 Flash uses Kimi's unprefixed id and stays within the connected plans' windows", async () => {
        const flash = new Map([["k3.2-flash", 1_048_576]]);
        expect(await windowsOver([flash, PLUS]).of("kimi", "kimi-k3.2-flash")).toBe(1_048_576);
        expect(await windowsOver([flash, new Map([["k3.2-flash", 262_144]])]).of("kimi", "kimi-k3.2-flash")).toBe(262_144);
    });

    test.each([
        ["a Pro account has the whole of it", [PRO], 1_048_576],
        ["a Plus account has what Plus gives, whatever the table says", [PLUS], 262_144],
        ["with both, a request may land on either, so the smaller holds", [PRO, PLUS], 262_144],
        ["an account that has not answered counts as the smallest plan", [PRO, UNREAD], 262_144],
        ["an account without the model never serves it", [PRO, new Map([["k3.2-flash", 1_048_576]])], 1_048_576],
        ["with nobody to ask, the smallest plan", [], 262_144],
    ] as const)("%s", async (_name, lists, window) => {
        expect(await windowsOver(lists).of("kimi", "kimi-k3.1-pro")).toBe(window);
    });

    test("a model smaller than any plan's window keeps its own", async () => {
        expect(await windowsOver([UNREAD]).of("kimi", "kimi-k2")).toBe(131_072);
    });
});

test("another provider's window is the translator's own, and unknown where its table has none", async () => {
    const windows = windowsOver([], new Map([["grok-4.7", 500_000]]));
    expect(await windows.of("grok", "grok-4.7")).toBe(500_000);
    expect(await windows.of("grok", "grok-9")).toBeUndefined();
});

test("a read that fails is made again, and the last answer stands meanwhile", async () => {
    let at = 0;
    const answers: Windows[] = [PRO, UNREAD, PLUS];
    const read = jest.fn(async () => answers.shift() ?? UNREAD);
    const windows = createTranslatorWindows({ table: async () => TABLE, kimiAccounts: async () => [{ name: "k", read }], now: () => at });
    expect(await windows.of("kimi", "kimi-k3.1-pro")).toBe(1_048_576);
    expect(await windows.of("kimi", "kimi-k3.1-pro")).toBe(1_048_576);
    expect(read).toHaveBeenCalledTimes(1);
    at = 3_600_000;
    expect(await windows.of("kimi", "kimi-k3.1-pro")).toBe(1_048_576);
    expect(await windows.of("kimi", "kimi-k3.1-pro")).toBe(262_144);
    expect(read).toHaveBeenCalledTimes(3);
});

test("a failure anywhere leaves a turn its start", async () => {
    const down = async () => {
        throw new Error("down");
    };
    const windows = createTranslatorWindows({ table: down, kimiAccounts: down });
    expect(await windows.of("grok", "grok-4.7")).toBeUndefined();
    expect(await windows.of("kimi", "kimi-k3.1-pro")).toBe(262_144);
});

test("a list that is not one, or a row without a window, says nothing", () => {
    expect(windowsIn(undefined)).toEqual(new Map());
    expect(windowsIn([{ id: "a" }, { id: "b", context_length: 5 }, { id: "c", context_length: 0 }])).toEqual(new Map([["b", 5]]));
    expect(kimiWindowsIn({ data: [{ id: "k3.1-pro", context_length: 262_144 }] })).toEqual(PLUS);
    expect(kimiWindowsIn({ error: "no" })).toEqual(new Map());
});

test("each connected Kimi account is asked with its own token, which stays in the translator, and a switched-off one is not", async () => {
    const asked: unknown[] = [];
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v8/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: { read: async () => ({}) },
        fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            if (url.endsWith("/credentials")) {
                return Response.json({
                    files: [
                        { name: "a.json", provider: "kimi", auth_index: "7" },
                        { name: "b.json", provider: "kimi", auth_index: "8", disabled: true },
                        { name: "c.json", provider: "codex", auth_index: "9" },
                    ],
                });
            }
            if (url.endsWith("/routing/model-definitions/kimi")) {
                return Response.json({ models: [{ id: "kimi-k3.1-pro", context_length: 1_048_576 }] });
            }
            asked.push(JSON.parse(String(init?.body)));
            return Response.json({ status_code: 200, body: JSON.stringify({ data: [{ id: "k3.1-pro", context_length: 262_144 }] }) });
        }) as typeof fetch,
    });
    expect(await client.contextWindow("kimi", "kimi-k3.1-pro")).toBe(262_144);
    expect(asked).toEqual([
        { auth_index: "7", method: "GET", url: "https://api.kimi.com/coding/v1/models", header: { Authorization: "Bearer $TOKEN$", Accept: "application/json" } },
    ]);
});
