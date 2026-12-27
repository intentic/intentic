import "@intentic/testing/dom";
import type { EnvironmentItem } from "@intentic/sandbox-contract/schemas/environment";
import { mounting } from "../../../testing/mounting";
import EnvironmentItemCard from "./EnvironmentItemCard.vue";

const draw = mounting();

const ITEM = {
    id: `custom:playwright`,
    name: `Playwright`,
    origin: `custom`,
    state: `active`,
    tools: [],
    purpose: `Runs the release end-to-end suite.`,
    detail: `Runs the release end-to-end suite. Headed Chromium keeps the checkout provider's bot check passing.`,
} satisfies EnvironmentItem;

const text = (el: HTMLElement, selector: string): string | undefined => el.querySelector(selector)?.textContent?.trim();

it(`clamps the peek and keeps its purpose verbatim when pressed open`, () => {
    const peek = draw(EnvironmentItemCard, { item: ITEM });
    const purpose = peek.querySelector(`[data-environment-purpose]`)!;
    expect(purpose.textContent?.trim()).toBe(ITEM.purpose);
    expect(purpose.classList.contains(`line-clamp-2`)).toBe(true);
    expect(peek.querySelector(`[data-environment-detail]`)).toBeNull();

    draw.unmount();
    const open = draw(EnvironmentItemCard, { item: ITEM, full: true });
    expect(text(open, `[data-environment-purpose]`)).toBe(ITEM.purpose);
    expect(open.querySelector(`[data-environment-purpose]`)!.classList.contains(`line-clamp-2`)).toBe(false);
    expect(text(open, `[data-environment-detail]`)).toBe(`Headed Chromium keeps the checkout provider's bot check passing.`);
});

it(`keeps the rest of a sentence when the purpose was shortened to its first clause`, () => {
    const item = {
        ...ITEM,
        purpose: `The two tools are bundle inputs rather than compiler dependencies.`,
        detail: `The two tools are bundle inputs rather than compiler dependencies, and the reason a desktop session cannot produce an installer.`,
    };
    const open = draw(EnvironmentItemCard, { item, full: true });
    expect(text(open, `[data-environment-purpose]`)).toBe(item.purpose);
    expect(text(open, `[data-environment-detail]`)).toBe(`And the reason a desktop session cannot produce an installer.`);
});
