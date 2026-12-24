// The invite's landing for somebody signed out: both ways in, as the invited address and no other, with the terms on
// screen before anything is sent. The platform accepts the invite only for that address, so the code road offers no
// field to type a different one into.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { installI18n } from "@intentic/ui/i18n";
import * as actualVueRouter from "vue-router";
import * as actualDesktop from "../../../app/environments/desktop";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

const query = ref<Record<string, string>>({});
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    // SAFETY: the page reads nothing of the router but push/replace, and nothing of the route but its token.
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), resolve: (to: string) => ({ href: to }) }) as never,
    // SAFETY: as above, the token and the query Google's own page comes back with.
    useRoute: () => ({ params: { token: `tok-1` }, query: query.value, fullPath: `/invite/tok-1` }) as never,
}));
const preview = jest.fn(async () => ({ status: `pending`, invitedEmail: `ana@corp.example`, sandboxName: `notes`, tier: `collaborator` }));
jest.doMock(`../../../lib/useApi`, () => ({ apiClient: { invite: { preview: () => preview(), accept: jest.fn() } } }));
const signInWithGoogle = jest.fn<(path?: string, options?: { chooseAccount?: boolean }) => Promise<void>>().mockResolvedValue(undefined);
const user = ref<{ email: string } | null>(null);
const signOut = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const sendEmailCode = jest.fn<(email: string, options?: { returnTo?: string | undefined }) => Promise<void>>().mockResolvedValue(undefined);
jest.doMock(`../../../client/auth/useAuth`, () => ({
    useAuth: () => ({
        user,
        refresh: jest.fn(async () => null),
        signInWithGoogle,
        signOut,
        sendEmailCode,
        signInWithEmailCode: jest.fn(),
    }),
}));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ refresh: jest.fn(), select: jest.fn() }) }));
jest.doMock(`../../../models/sandbox/sandboxScreen`, () => ({ sandboxEntryPath: () => `/agents` }));
// An ordinary browser. Partial, over the real module, for Login.test.ts's reason.
jest.doMock(`../../../app/environments/desktop`, () => ({ ...actualDesktop, desktopVersion: () => undefined }));
const GOOGLE_ONLY = { google: true, email: false };
const readSignInOptions = jest.fn<() => Promise<{ google: boolean; email: boolean }>>();
jest.doMock(`../../auth/signInOptions`, () => ({ GOOGLE_ONLY, readSignInOptions: () => readSignInOptions() }));

const { default: AcceptInvite } = await import("../AcceptInvite.vue");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(AcceptInvite) });
    app.component(`Icon`, IconStub);
    // The invite's sentences slot the sandbox and the address in (`<i18n-t>`), which the plugin registers.
    installI18n(app);
    app.mount(el);
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    return el;
};

const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.includes(label));

beforeEach(() => {
    readSignInOptions.mockReset().mockResolvedValue({ google: true, email: true });
    signInWithGoogle.mockClear();
    sendEmailCode.mockClear();
    signOut.mockClear();
    user.value = null;
    query.value = {};
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`offers both ways in as the invited address, with the terms on screen`, async () => {
    const el = await mount();

    expect(el.textContent).toContain(`Sign in as ana@corp.example to continue.`);
    expect(button(`Continue with Google`)).toEqual(expect.any(HTMLButtonElement));
    expect(button(`Email me a sign-in code`)).toEqual(expect.any(HTMLButtonElement));
    expect(el.textContent).toContain(`By continuing you agree to our`);
    // The invite is the platform's for this address alone: no field to type another into.
    expect(document.querySelector(`input[type="email"]`)).toBeNull();
});

// The code typed here signs in on this page, which then offers the accept; followed from the mail instead, its link must
// come back here too, or the invitee lands on Home and makes a workspace of their own (2026-10-23).
it(`mails the code to the invited address, with this invite as where its link returns`, async () => {
    await mount();

    button(`Email me a sign-in code`)?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(sendEmailCode).toHaveBeenCalledWith(`ana@corp.example`, { returnTo: `/invite/tok-1` });
});

it(`keeps Google's own words where Google is the only way in`, async () => {
    readSignInOptions.mockResolvedValue(GOOGLE_ONLY);
    const el = await mount();

    expect(el.textContent).toContain(`Sign in with Google as ana@corp.example to continue.`);
    expect(button(`Email me a sign-in code`)).toBeUndefined();
});

// A browser with one Google session answers with it unasked, which for this invite may be the wrong account.
it(`has Google ask which account, and says so when its page could not be opened`, async () => {
    const el = await mount();
    signInWithGoogle.mockRejectedValueOnce(new Error(`Couldn't start Google's sign-in.`));

    button(`Continue with Google`)?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(signInWithGoogle).toHaveBeenCalledWith(`/invite/tok-1`, { chooseAccount: true });
    expect(el.textContent).toContain(`Couldn't start Google's sign-in.`);
});

it(`says a cancel on Google's page, on the invite it was pressed from`, async () => {
    query.value = { error: `access_denied` };
    const el = await mount();

    expect(el.textContent).toContain(`You left Google's page before it finished.`);
    expect(button(`Continue with Google`)).toEqual(expect.any(HTMLButtonElement));
});

// A page its account has left asks the platform for nothing more: stayed on, neither way of signing in did anything.
it(`leaves by a full load to switch account, back to this invite`, async () => {
    user.value = { email: `me@gmail.com` };
    await mount();
    const assign = jest.spyOn(globalThis.location, `assign`).mockImplementation(() => undefined);

    button(`Switch account`)?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`/invite/tok-1`);
    assign.mockRestore();
});
