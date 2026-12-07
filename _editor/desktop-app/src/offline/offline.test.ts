import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { packageRoot } from "@intentic/constants/node";

const page = readFileSync(join(packageRoot(import.meta.url), `public/offline.html`), `utf8`);
const script = [...page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script\s*[^>]*>/gi)].at(-1)?.[1];
if (script === undefined) {
    throw new Error(`offline.html must contain its recovery script`);
}
// Compiled once, outside the timed run: the timeout is wall-clock and only guards against a script that never returns.
// 1000ms, with the parse inside it, failed the first call on a loaded CI runner (CI 42120070284: 1750ms there, 31ms idle).
const compiled = new Script(script, { filename: `offline.html` });
const RUNAWAY_MS = 10_000;

// Run the shipped page's script, with reduced motion and no real timers or network, and record its navigations.
// `press` is the button pressed once the page is up: Retry, the offer of this computer's own sandboxes, or of an agent
// on this computer. A link the page hands the app (`location.href = "intentic://…"`) is recorded as a navigation too.
const recovery = async (to: string, origin: string | null = `https://app.intentic.dev`, extra = ``, press: `retry` | `face` | `agent` = `retry`) => {
    const makeElement = () => ({
        style: {},
        classList: { add: jest.fn(), remove: jest.fn() },
        listeners: new Map<string, () => void>(),
        setAttribute: jest.fn(),
        getBoundingClientRect: jest.fn(),
        addEventListener(type: string, listener: () => void) {
            this.listeners.set(type, listener);
        },
    });
    const elements = new Map<string, ReturnType<typeof makeElement>>();
    const element = (id: string) => {
        let found = elements.get(id);
        if (found === undefined) {
            found = makeElement();
            elements.set(id, found);
        }
        return found;
    };
    const navigations: string[] = [];
    const online = jest.fn(async () => true);
    const fetch = jest.fn(() => {
        throw new Error(`unexpected network request`);
    });
    compiled.runInNewContext(
        {
            URL,
            URLSearchParams,
            Promise,
            window: {
                __INTENTIC_EDITOR_ORIGIN__: origin ?? undefined,
                __TAURI_INTERNALS__: { invoke: online },
                matchMedia: () => ({ matches: true }),
                addEventListener: jest.fn(),
            },
            document: { documentElement: element(`root`), getElementById: element, hidden: false, addEventListener: jest.fn() },
            location: {
                protocol: `http:`,
                host: `tauri.localhost`,
                search: `?${new URLSearchParams({ to })}${extra}`,
                replace: (url: string) => {
                    navigations.push(url);
                },
                get href(): string {
                    return navigations.at(-1) ?? ``;
                },
                set href(url: string) {
                    navigations.push(url);
                },
            },
            navigator: { language: `en`, onLine: true },
            localStorage: { getItem: () => null },
            setTimeout: jest.fn(),
            clearTimeout: jest.fn(),
            setInterval: jest.fn(),
            clearInterval: jest.fn(),
            fetch,
        },
        { timeout: RUNAWAY_MS },
    );
    const button = element(press).listeners.get(`click`);
    if (press === `retry` && button === undefined) {
        throw new Error(`the recovery page must offer a retry`);
    }
    button?.();
    await Promise.resolve();
    return { navigations, probes: online.mock.calls.length, requests: fetch.mock.calls.length };
};

describe(`offline recovery destinations`, () => {
    it(`returns to the configured editor with its path, query and fragment`, async () => {
        const to = `https://app.intentic.dev/workspace?x=1#chat`;
        expect(await recovery(to)).toEqual({ navigations: [to], probes: 1, requests: 0 });
    });

    it(`honours a configured development origin and its port`, async () => {
        const to = `http://localhost:47145/workspace`;
        expect(await recovery(to, `http://localhost:47145`)).toEqual({ navigations: [to], probes: 1, requests: 0 });
        expect(await recovery(`http://localhost:47146/`, `http://localhost:47145`)).toEqual({ navigations: [], probes: 0, requests: 0 });
    });

    it(`ignores external, misleading, credentialed, malformed and script destinations`, async () => {
        const credentialed = new URL(`https://app.intentic.dev/`);
        credentialed.username = `user`;
        credentialed.password = `password`;
        for (const to of [
            `https://evil.example/login`,
            `https://app.intentic.dev.evil.example/`,
            `https://app.intentic.dev@evil.example/`,
            `http://app.intentic.dev/`,
            `https://app.intentic.dev:444/`,
            credentialed.href,
            `//evil.example/`,
            `/workspace`,
            `javascript:alert(1)`,
            `data:text/html,evil`,
            `https://`,
            ``,
        ]) {
            expect(await recovery(to)).toEqual({ navigations: [], probes: 0, requests: 0 });
        }
    });

    it(`requires the native origin and never takes it from a query parameter`, async () => {
        expect(await recovery(`https://app.intentic.dev/`, null)).toEqual({ navigations: [], probes: 0, requests: 0 });
        expect(await recovery(`https://evil.example/`, null, `&origin=https://evil.example`)).toEqual({ navigations: [], probes: 0, requests: 0 });
        expect(await recovery(`https://app.intentic.dev/`, ``)).toEqual({ navigations: [], probes: 0, requests: 0 });
    });
});

describe(`this computer's own sandboxes`, () => {
    const face = (address: string) => recovery(``, `https://app.intentic.dev`, `&${new URLSearchParams({ face: address })}`, `face`);

    it(`opens a page of the app's own bundle, as it was named`, async () => {
        const bundled = `http://tauri.localhost/sandbox.html?machine=1#top`;
        expect((await face(bundled)).navigations).toEqual([bundled]);
    });

    it(`is not offered for anywhere else`, async () => {
        for (const address of [`https://evil.example/`, `http://tauri.localhost.evil.example/`, `//tauri.localhost/`, `javascript:alert(1)`, `/sandbox.html`]) {
            expect((await face(address)).navigations).toEqual([]);
        }
    });
});

describe(`an agent on this computer`, () => {
    it(`is asked of the app, naming no sandbox`, async () => {
        expect((await recovery(``, `https://app.intentic.dev`, ``, `agent`)).navigations).toEqual([`intentic://agent-here`]);
    });
});
