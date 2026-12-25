import type { Need, NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import PrimeVue from "primevue/config";
import type { Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { mounting } from "./mounting";
import type { Provided } from "./inSetup";
import { forgetOperations } from "../workbench/operations/operations";

/**
 * A need card's body as its suite mounts it, over the real operations ledger. `steps` is what a press did in order, the
 * daemon's `answer` among them; replace `answer.mutateAsync` once to have the daemon refuse.
 */
export const needCards = () => {
    const mount = mounting();
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const steps: unknown[] = [];
    const answer = { mutateAsync: jest.fn(async (said: { id: string; answer: NeedAnswer }): Promise<void> => void steps.push(said.answer)) };
    afterEach(() => {
        steps.length = 0;
        answer.mutateAsync.mockClear();
        forgetOperations();
    });
    const draw = (body: Component, subject: Need[`subject`], provides: readonly Provided[] = []) => {
        const need: Need = { id: `need-1`, conversationId: `c-1`, title: `A need`, subject, status: `open`, createdAt: 1, updatedAt: 1 };
        return mount(body, { need, subject }, { provides, plugins: [(app) => app.use(PrimeVue).use(router)] });
    };
    return { steps, answer, draw };
};

export const buttonOf = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label);
