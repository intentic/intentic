import { installI18n } from "@intentic/ui/i18n";
import { createMemoryHistory, createRouter } from "vue-router";
import { inSetup } from "../../testing/inSetup";
import { googleErrorReturn, googleReturnWords, useGoogleReturn } from "./googleReturn";

// Coming back from Google's own page without a sign-in: the page it was pressed on says what happened, once.

const arrive = async (address: string, email?: string) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    await router.push(address);
    const set = inSetup(() => useGoogleReturn(() => email), { plugins: [installI18n, (app) => void app.use(router)] });
    await new Promise((resolve) => setTimeout(resolve));
    set.stop();
    return { said: set.result, at: router.currentRoute.value.fullPath };
};

it(`says a cancel, and takes it off the address without losing what else that carries`, async () => {
    expect(await arrive(`/login?returnTo=/invite/tok-1&error=access_denied&error_description=no`)).toEqual({
        said: `You left Google's page before it finished.`,
        at: `/login?returnTo=/invite/tok-1`,
    });
});

it(`says nothing on an ordinary arrival`, async () => {
    expect(await arrive(`/login?returnTo=/invite/tok-1`)).toEqual({ said: undefined, at: `/login?returnTo=/invite/tok-1` });
});

// The platform links one address to one person, so another Gmail can never be linked: said by name rather than a dead end.
it(`names the account a link has to be for`, async () => {
    expect((await arrive(`/home?add=sandbox&error=email_does_not_match`, `ana@proton.example`)).said).toContain(`ana@proton.example`);
    expect(googleReturnWords(`account_already_linked_to_different_user`)).toContain(`already belongs`);
    expect(googleReturnWords(`some_new_code`)).toBe(`Google's sign-in didn't finish. Try again.`);
});

it(`sends a refusal back without the last one still on the address`, () => {
    expect(googleErrorReturn(`https://app.test/login?returnTo=%2Fhome&error=access_denied&error_description=x`)).toBe(`https://app.test/login?returnTo=%2Fhome`);
});
