// The app's webview redeeming the row the browser parked: the one-time token becomes this webview's session, and the
// Google proof beside it, when there is one, joins the shared cache. An account that signs in by email code carries
// none, and its daemon sessions come from the platform's identity assertions instead.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

// The workspace opened as the router opens it: `useRoute()` follows the router, so once it lands, the query is the
// workspace's own and the handoff's is gone. The links already sent are noted against it, so the order is pinned too.
const replace = jest.fn(async (_path: string) => {
    delete query.back;
    sentBeforeWorkspace ??= [...heard];
});
let sentBeforeWorkspace: string[] | undefined;

/** What the app points this page at (auth.rs `complete_path`); `back` rides a sign-in begun in a folder's window. */
interface CompleteQuery {
    handoff: string;
    verifier: string;
    back?: string;
}

// Written per test, by property: the mock reads it at every `useRoute`.
const query: CompleteQuery = { handoff: `row-1`, verifier: `v`.repeat(43) };
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    // SAFETY: the page reads nothing of the router but `replace`, and nothing of the route but its query.
    useRouter: () => ({ push: jest.fn(), replace }) as never,
    // SAFETY: as above, the query alone.
    useRoute: () => ({ query }) as never,
}));
const refresh = jest.fn(async () => ({ email: `ana@corp.example` }));
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref(null), refresh }) }));
const adoptIdToken = jest.fn<(credential: string) => boolean>();
jest.doMock(`../../client/auth/useGoogleIdentity`, () => ({ useGoogleIdentity: () => ({ adoptIdToken }) }));
const redeem = jest.fn<(input: { handoff: string; verifier: string }) => Promise<{ ott: string; idToken?: string }>>();
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { desktop: { redeem: (input: { handoff: string; verifier: string }) => redeem(input) } } }));
let handoffDestination = `/`;
jest.doMock(`./browserHandoff`, () => ({ takeBrowserHandoffDestination: () => handoffDestination }));

const { default: DesktopAuthComplete } = await import("./DesktopAuthComplete.vue");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DesktopAuthComplete) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    return el;
};

// The one-time token's verify, whose Set-Cookie is the whole of what it gives.
const verify = jest.fn(async () => new Response(`{}`, { status: 200 }));

// The links this page hands the app, caught where they leave (desktop.ts sends them over `location.href`).
const heard: string[] = [];

beforeEach(() => {
    replace.mockClear();
    sentBeforeWorkspace = undefined;
    refresh.mockClear();
    adoptIdToken.mockReset().mockReturnValue(true);
    redeem.mockReset();
    verify.mockClear();
    delete query.back;
    heard.length = 0;
    handoffDestination = `/`;
    stubGlobal(`fetch`, verify);
    Object.defineProperty(document, `readyState`, { configurable: true, get: () => `complete` });
    stubGlobal(`location`, {
        get href(): string {
            return heard.at(-1) ?? ``;
        },
        set href(link: string) {
            heard.push(link);
        },
    });
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    unstubAllGlobals();
});

it(`adopts the Google proof the row carried, then opens the workspace`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1`, idToken: `google-id-token` });

    await mount();

    expect(adoptIdToken).toHaveBeenCalledWith(`google-id-token`);
    expect(replace).toHaveBeenCalledWith(`/`);
});

it(`opens the workspace on the session alone for an account with no Google token`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1` });

    const el = await mount();

    expect(verify).toHaveBeenCalledTimes(1);
    expect(adoptIdToken).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(`/`);
    expect(el.textContent).not.toContain(`expired`);
});

// The report this came from: "Work on this with an agent" on a folder asked for a sign-in, and the reader came back to
// the account's sandbox list with nothing on screen about that folder. The workspace still has to mount — it is what
// tells the app who signed in and which sandboxes the account has — behind the folder the reader is handed back to.
// The second report: the page read `back` after the workspace had opened, when the query was no longer the handoff's,
// so the link never went and the reader was left on the account's first sandbox (2026-10-17). The mocked router now
// drops the query as the real one does.
it(`hands the reader back to this computer when the sign-in began in a folder's window`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1` });
    query.back = `agent`;

    await mount();

    expect(replace).toHaveBeenCalledWith(`/`);
    expect(heard).toEqual([`intentic://launcher?to=agent`]);
    // Before the workspace opens on a sandbox of its own choosing, not after.
    expect(sentBeforeWorkspace).toEqual([`intentic://launcher?to=agent`]);
});

it(`stays in the workspace for a sign-in that began there`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1` });

    await mount();

    expect(replace).toHaveBeenCalledWith(`/`);
    expect(heard).toEqual([]);
});

it(`returns to the Add sandbox dialog requested before browser sign-in`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1` });
    handoffDestination = `/home?add=sandbox`;

    await mount();

    expect(replace).toHaveBeenCalledWith(`/home?add=sandbox`);
    expect(heard).toEqual([]);
});

it(`stops at a Google proof too old to keep, rather than opening a workspace no daemon will take`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1`, idToken: `stale-token` });
    adoptIdToken.mockReturnValue(false);

    const el = await mount();

    expect(el.textContent).toContain(`That sign-in had already expired.`);
    expect(replace).not.toHaveBeenCalled();
});
