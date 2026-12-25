import { type AppAsk, AppAskSchema, appDataScript, type AppNeed, AppNeedSchema, AppScreenSchema, coveredBy, readApp } from "./document-app.js";
import { moduleFaults } from "./app-module.js";

const NEEDS: readonly AppNeed[] = [{ read: "reports/may.csv" }, { write: "reports/note.txt" }, { site: "https://api.example.com" }];
const covered = (ask: AppAsk): AppNeed | undefined => coveredBy(AppAskSchema.parse(ask), NEEDS);

describe("what an app may touch", () => {
    it("is one file or one site, spelled the one way it can be", () => {
        for (const need of NEEDS) {
            expect(AppNeedSchema.parse(need)).toEqual(need);
        }
        for (const path of [
            "/etc/passwd",
            "../a",
            "a/../b",
            "a//b",
            "./a",
            "a/",
            ".env",
            "repo/.git/hooks/pre-commit",
            "a\\b",
            "a\nb",
            "a\u202eb",
            "",
        ]) {
            expect(AppNeedSchema.safeParse({ read: path }).success).toBe(false);
            expect(AppNeedSchema.safeParse({ write: path }).success).toBe(false);
        }
        for (const site of [
            "http://a.test",
            "https://a.test/",
            "https://a.test/v1",
            "https://me@a.test",
            "https://*.a.test",
            "https://A.test",
            "*",
            "file:///a",
        ]) {
            expect(AppNeedSchema.safeParse({ site }).success).toBe(false);
        }
        // Two in one would be asked about as one.
        expect(AppNeedSchema.safeParse({ read: "a", write: "b" }).success).toBe(false);
    });

    it("covers that one thing and nothing near it", () => {
        expect(covered({ id: "1", read: "reports/may.csv" })).toEqual({ read: "reports/may.csv" });
        expect(covered({ id: "1", write: "reports/note.txt", text: "" })).toEqual({ write: "reports/note.txt" });
        expect(covered({ id: "1", get: "https://api.example.com/v1?x=1" })).toEqual({ site: "https://api.example.com" });
        expect(covered({ id: "1", post: "https://api.example.com/v1", body: "{}" })).toEqual({ site: "https://api.example.com" });
        const others: readonly AppAsk[] = [
            { id: "1", read: "reports/note.txt" },
            { id: "1", read: "reports/../reports/may.csv" },
            { id: "1", write: "reports/may.csv", text: "" },
            { id: "1", get: "https://api.example.com.evil.test/" },
            { id: "1", get: "https://api.example.com:8443/" },
            { id: "1", get: "http://api.example.com/" },
            { id: "1", get: "https://a:b@api.example.com/" },
            { id: "1", get: "https://api.example.com@evil.test/" },
        ];
        for (const ask of others) {
            expect(covered(ask)).toBeUndefined();
        }
    });

    it("asks for one thing at a time", () => {
        expect(AppAskSchema.safeParse({ id: "1", read: "a", get: "https://a.test/" }).success).toBe(false);
        expect(AppAskSchema.safeParse({ id: "1", delete: "a" }).success).toBe(false);
    });
});

it("says what a module lacks, and refuses one that imports anything", () => {
    const whole = [
        { name: "memory", kind: "memory" },
        { name: "alloc", kind: "function" },
        { name: "handle", kind: "function" },
    ];
    expect(moduleFaults([], whole)).toEqual([]);
    expect(moduleFaults([{ module: "env", name: "abort" }], whole.slice(0, 2))).toEqual([
        "The module imports env.abort. An app is given nothing, so it must import nothing.",
        'The module does not export the function "handle".',
    ]);
});

it("is read back from the page it was filed in, and is none where a need is one this app does not know", () => {
    const app = { module: "AGFzbQEAAAA=", needs: [...NEEDS] };
    expect(readApp(`<body></body>${appDataScript(app)}`)).toEqual(app);
    expect(readApp("<p>a page</p>")).toBeUndefined();
    expect(readApp(appDataScript({ ...app, needs: [{ camera: true } as unknown as AppNeed] }))).toBeUndefined();
});

it("draws what a document does and what its reader presses and fills in, and nothing else", () => {
    const parts = [
        { kind: "text", markdown: "Hello" },
        { kind: "fields", items: [{ type: "choice", id: "city", label: "City", value: "b", options: [{ value: "b", label: "Brno" }] }] },
        {
            kind: "columns",
            columns: [[{ kind: "buttons", items: [{ id: "go", label: "Go" }] }], [{ kind: "stats", items: [{ label: "Sum", value: "3" }] }]],
        },
    ];
    expect(AppScreenSchema.safeParse({ parts }).success).toBe(true);
    expect(AppScreenSchema.safeParse({ parts: [{ kind: "html", html: "<b>" }] }).success).toBe(false);
    const picture = (src: string) => AppScreenSchema.safeParse({ parts: [{ kind: "picture", src, alt: "A chart" }] }).success;
    expect([picture("data:image/png;base64,iVBORw0KGgo="), picture("https://example.com/a.png?said=secret"), picture("reports/a.png")]).toEqual([
        true,
        false,
        false,
    ]);
});
