// The page a sign-in mail's link lands on. Mail scanners fetch every link in a message, so the page must spend nothing
// on load: it names the address, takes the code out of the address bar, and signs in only on a press. A code that no
// longer signs in is one mail away, to the same address.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { installI18n } from "@intentic/ui/i18n";
import * as actualVueRouter from "vue-router";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

const replace = jest.fn();
// What the mail's link carried.
const query = ref<Record<string, string>>({});
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    // SAFETY: the page reads nothing of the router but `replace`, and nothing of the route but its query.
    useRouter: () => ({ push: jest.fn(), replace }) as never,
    // SAFETY: as above, the query alone.
    useRoute: () =>
        ({
            get query() {
                return query.value;
            },
        }) as never,
}));

const signInWithEmailCode = jest.fn<(email: string, otp: string) => Promise<void>>();
const sendEmailCode = jest.fn<(email: string, options?: { returnTo?: string | undefined }) => Promise<void>>();
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref(null), signInWithEmailCode, sendEmailCode }) }));

const track = jest.fn();
jest.doMock(`../../app/analytics`, () => ({ track, replaySessionId: () => undefined }));

const { default: LoginConfirm } = await import("./LoginConfirm.vue");
const { EmailCodeError } = await import("../../client/auth/emailCode");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(LoginConfirm) });
    app.component(`Icon`, IconStub);
    // The address is slotted into its sentence (`<i18n-t>`), which the plugin registers.
    installI18n(app);
    app.mount(el);
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    return el;
};

const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.includes(label));

const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

beforeEach(() => {
    query.value = { email: `Ana@Corp.example`, code: `123456`, returnTo: `/sandbox/usage` };
    replace.mockReset();
    signInWithEmailCode.mockReset().mockResolvedValue(undefined);
    sendEmailCode.mockReset().mockResolvedValue(undefined);
    track.mockReset();
    globalThis.history.replaceState(null, ``, `/login/confirm?email=ana%40corp.example&code=123456&returnTo=%2Fsandbox%2Fusage`);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`names the address and spends nothing on load, with the code gone from the address bar`, async () => {
    const el = await mount();

    expect(el.textContent).toContain(`Sign in to intentic as ana@corp.example?`);
    expect(signInWithEmailCode).not.toHaveBeenCalled();
    expect(`${globalThis.location.pathname}${globalThis.location.search}`).toBe(`/login/confirm`);
});

it(`signs in on the press with the code the link carried, then lands where the link said`, async () => {
    await mount();

    button(`Confirm and sign in`)?.click();
    await settle();

    expect(signInWithEmailCode).toHaveBeenCalledWith(`ana@corp.example`, `123456`);
    expect(replace).toHaveBeenCalledWith(`/sandbox/usage`);
    // Counted beside a typed code and Google's, with nothing of the address or the code in it.
    expect(track.mock.calls).toEqual([[`signin_completed`, { method: `email`, via: `link`, surface: `confirm` }]]);
});

it.each([`https://evil.example/invite/tok-1`, `//evil.example/desktop-auth`, `/\\evil.example`])(`drops the foreign destination %s`, async (returnTo) => {
    query.value = { ...query.value, returnTo };
    await mount();

    button(`Confirm and sign in`)?.click();
    await settle();

    expect(replace).toHaveBeenCalledWith(`/`);
});

it(`offers a fresh code to the same address when this one no longer signs in`, async () => {
    signInWithEmailCode.mockRejectedValueOnce(new EmailCodeError(`expired`, `That code has run out. Send a new one.`));
    const el = await mount();

    button(`Confirm and sign in`)?.click();
    await settle();

    expect(el.textContent).toContain(`That code has run out. Send a new one.`);
    expect(replace).not.toHaveBeenCalled();
    button(`Email me a sign-in code`)?.click();
    await settle();

    // The fresh code's link goes where this one's was going.
    expect(sendEmailCode).toHaveBeenCalledWith(`ana@corp.example`, { returnTo: `/sandbox/usage` });
    expect(track.mock.calls).toEqual([
        [`signin_code_failed`, { surface: `confirm`, stage: `link`, reason: `expired` }],
        [`signin_code_requested`, { surface: `confirm` }],
    ]);
    // The address is the link's, never another: there is no field to change it in.
    expect(document.querySelector(`input[type="email"]`)).toBeNull();
});

it(`sends a link that lost a part back to the sign-in page, with nothing to confirm`, async () => {
    query.value = { email: `ana@corp.example`, code: `12` };
    const el = await mount();

    expect(el.textContent).toContain(`This sign-in link is incomplete.`);
    expect(button(`Confirm and sign in`)).toBeUndefined();
});
