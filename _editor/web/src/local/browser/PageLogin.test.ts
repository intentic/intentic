import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserHost, LocalBrowserLogin } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import PageLogin from "./PageLogin.vue";

// The row a site's own request for a name and a password is answered in.

const LOGIN: LocalBrowserLogin = { id: 4, site: `http://192.168.0.1`, proxy: false, open: true, again: false };

const mount = mounting();

const asked = (login: Partial<LocalBrowserLogin> = {}) => {
    const logIn = jest.fn<LocalBrowserHost[`logIn`]>(async () => undefined);
    const props = { host: unstubbed<LocalBrowserHost>(`host`, { logIn }), login: { ...LOGIN, ...login } };
    const place = mount(PageLogin, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    const type = (label: string, text: string): void => {
        const field = place.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        field.value = text;
        field.dispatchEvent(new Event(`input`));
    };
    const press = (label: string): void => [...place.querySelectorAll(`button`)].find((one) => one.textContent?.includes(label))?.click();
    return { logIn, place, type, press };
};

it(`gives the site the name and the password typed`, async () => {
    const row = asked();
    expect(row.place.textContent).toContain(`192.168.0.1`);
    expect(document.activeElement?.getAttribute(`aria-label`)).toBe(`Name`);
    row.type(`Name`, `admin`);
    row.type(`Password`, `hunter2`);
    row.press(`Sign in`);
    await waitFor(() => expect(row.logIn).toHaveBeenCalledWith(4, { name: `admin`, password: `hunter2` }));
});

it(`gives nothing when it is left`, async () => {
    const row = asked();
    row.type(`Password`, `hunter2`);
    row.press(`Cancel`);
    await waitFor(() => expect(row.logIn).toHaveBeenCalledWith(4, undefined));
});

it.each([
    [`the last ones did not do`, { again: true }, `Wrong name or password`],
    [`anybody on the way can read it`, { open: true }, `Not encrypted`],
    [`who asks is a proxy`, { proxy: true, open: false, site: `proxy.corp:8080` }, `proxy.corp:8080`],
])(`says so where %s`, (_when, login, says) => {
    expect(asked({ open: false }).place.textContent).not.toContain(says);
    expect(asked(login).place.textContent).toContain(says);
});
