// Needs jsdom: the profile row is a live-control affordance (hover camera overlay, inline rename) that a real DOM is
// needed to assert on.
import "@intentic/testing/dom";
import { vAction } from "@intentic/ui";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import { page, toHome } from "../../lib/routes/links";

const user = ref<{ name: string; image: string | null; email?: string; signInMethods?: (`google` | `email`)[] } | undefined>({
    name: `Artur Kurowski`,
    image: null,
});
// What Google's own page comes back with is read off the address (client/auth/googleReturn.ts).
const query = ref<Record<string, string>>({});
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    // SAFETY: the page reads nothing of the router but this.
    useRouter: () => ({ replace: jest.fn() }) as never,
    // SAFETY: as above.
    useRoute: () => ({ query: query.value, hash: `` }) as never,
}));
const updateProfile = jest.fn<(input: { name?: string; image?: string }) => Promise<void>>().mockResolvedValue(undefined);
jest.doMock(`../../client/auth/useAccount`, () => ({
    useAccount: () => ({ user, updateProfile }),
}));

const fileToSquareDataUrl = jest.fn<(file: File, fit: `cover` | `contain`) => Promise<string>>().mockResolvedValue(`data:image/webp;base64,NEW`);
jest.doMock(`../../lib/imageDataUrl`, () => ({ fileToSquareDataUrl }));

// Plan chip words are pinned in hostedHours.test.ts; mocked here to avoid needing a query client.
const planBadge = ref<{ label: string; variant: string; detail: string } | undefined>(undefined);
jest.doMock(`../../models/hosted-plan/useHostedPlan`, () => ({ useHostedPlan: () => ({ planBadge }) }));

// Linking Google is the platform's sign-in client's, loaded at the press.
const linkGoogle = jest.fn<(callbackPath?: string) => Promise<void>>().mockResolvedValue(undefined);
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ linkGoogle }) }));

const { default: SettingsProfile } = await import(`./SettingsProfile.vue`);

let app: App | undefined;

const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SettingsProfile) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    // The real directive, not a stub: v-action replaces @click, so a stub leaves every control inert.
    app.directive(`action`, vAction);
    app.mount(el);
    return el;
};
const fileField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[type="file"]`)!;
// The name itself is the rename control (<InlineRename>, pinned in design-system/inlineRename.test.ts).
const nameButton = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`h2 button`)!;
const nameField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[aria-label="Display name"]`)!;

const pickFile = async (el: HTMLElement): Promise<void> => {
    const field = fileField(el);
    Object.defineProperty(field, `files`, { value: [new File([`x`], `avatar.png`, { type: `image/png` })], configurable: true });
    field.dispatchEvent(new Event(`change`));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
};

beforeEach(() => {
    user.value = { name: `Artur Kurowski`, image: null };
    planBadge.value = { label: `hosted`, variant: `primary`, detail: `Hosted plan, renews Oct 1.` };
    updateProfile.mockClear();
    fileToSquareDataUrl.mockClear();
    linkGoogle.mockClear();
    query.value = {};
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`renames from the name's own field, without sending the avatar`, async () => {
    const el = mount();
    nameButton(el).click();
    await nextTick();

    const field = nameField(el);
    field.value = `Artur K.`;
    field.dispatchEvent(new Event(`input`));
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));

    await waitFor(() => expect(updateProfile.mock.calls).toEqual([[{ name: `Artur K.` }]]));
});

it(`saves a picked avatar at once, without the name`, async () => {
    await pickFile(mount());
    expect(updateProfile.mock.calls).toEqual([[{ image: `data:image/webp;base64,NEW` }]]);
});

// An account that signs in by email code: how it signs in is said, and Google can be linked beside it, which the free
// hosted machine asks of it.
describe(`an account that signs in by email code`, () => {
    const linkButton = (): HTMLButtonElement | undefined =>
        [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Link Google account`));

    it(`offers to link Google, and sends the press to Google's page with this page to come back to`, async () => {
        user.value = { name: `Ana`, image: null, email: `ana@corp.example`, signInMethods: [`email`] };
        mount();
        await nextTick();

        linkButton()?.click();
        // No route on screen here, so the account's settings in Home's frame, which need no sandbox.
        await waitFor(() => expect(linkGoogle).toHaveBeenCalledWith(toHome(undefined, page.account())));
    });
});

// Google's page comes back here whatever happened on it: another address picked there linked nothing, and said nothing.
it(`says why Google's page linked nothing, naming the account it has to match`, () => {
    user.value = { name: `Ana`, image: null, email: `ana@corp.example`, signInMethods: [`email`] };
    query.value = { error: `email_does_not_match` };
    expect(mount().querySelector(`[data-setting="sign-in"]`)?.textContent).toContain(`ana@corp.example`);
    expect(document.body.querySelector(`p.text-danger`)?.textContent).toContain(`ana@corp.example`);
});
