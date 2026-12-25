import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { createRouter, createWebHistory, type Router } from "vue-router";
import { backTo } from "./backTo";

const view = { render: () => null };

const standing = async (...steps: readonly string[]): Promise<Router> => {
    const router = createRouter({ history: createWebHistory(`/`), routes: [{ path: `/:rest(.*)*`, component: view }] });
    for (const step of steps) {
        await router.push(step);
    }
    return router;
};

const at = (router: Router) => router.currentRoute.value.fullPath;

afterEach(() => {
    delete window.intenticEmbed;
});

test(`steps back to a pane that is right under this one, and history holds it once`, async () => {
    const router = await standing(`/agents`, `/messages`, `/messages/one`);
    backTo(router, `/messages`);
    await waitFor(() => expect(at(router)).toBe(`/messages`));
    expect(router.options.history.state[`back`]).toBe(`/agents`);
});

test(`takes the place of a pane that was linked straight into, leaving what came before it under it`, async () => {
    const router = await standing(`/agents`, `/messages/one`);
    backTo(router, `/messages`);
    await waitFor(() => expect(at(router)).toBe(`/messages`));
    expect(router.options.history.state[`back`]).toBe(`/agents`);
});

test(`asks the Android app for the step, and takes the place itself where the app has none`, async () => {
    const router = await standing(`/messages`, `/messages/one`);
    const asked: boolean[] = [];
    const back = (steps: boolean): boolean => {
        asked.push(steps);
        return steps;
    };
    const app = (steps: boolean) => ({ back: () => back(steps) }) as unknown as NonNullable<Window[`intenticEmbed`]>;
    window.intenticEmbed = app(true);
    backTo(router, `/messages`);
    expect(asked).toEqual([true]);
    expect(at(router)).toBe(`/messages/one`);
    window.intenticEmbed = app(false);
    backTo(router, `/messages`);
    await waitFor(() => expect(at(router)).toBe(`/messages`));
    expect(asked).toEqual([true, false]);
});
