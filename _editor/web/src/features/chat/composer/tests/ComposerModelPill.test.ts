import "@intentic/testing/dom";
import { createApp, h, nextTick, ref } from "vue";
import type { TooltipValue } from "@intentic/ui";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { runningTurn } from "../../../../testing/runningTurn";

const newer = ref<{ label: string } | undefined>(undefined);
const labels: Record<string, string> = {
    "claude-opus-5-6": `Claude Opus 5.6`,
    "claude-sonnet-5": `Claude Sonnet 5`,
};

jest.doMock(`../../../../models/providers/providerCatalog`, () => ({
    newerVersionOf: () => newer.value,
}));
jest.doMock(`../composerModelLabel`, () => ({
    composerModelReading: (choice: { readonly model: string }) => ({ label: labels[choice.model] ?? choice.model, unset: false }),
    stillRunningOn: (choice: { readonly model: string }, turn: { readonly streaming: boolean; readonly sentModel: string | undefined }) =>
        turn.streaming && turn.sentModel !== undefined && turn.sentModel !== choice.model ? labels[turn.sentModel] : undefined,
}));
jest.doMock(`../../../../parts/providers/ProviderLogo.vue`, () => ({
    default: { render: () => null },
}));

const { default: ComposerModelPill } = await import("../ComposerModelPill.vue");

const mountPill = (model = `claude-opus-5-6`) => {
    const el = document.createElement(`div`);
    let tip: TooltipValue;
    const capture = (binding: { value: TooltipValue }): void => {
        tip = binding.value;
    };
    const conversation = new Conversation(`pill-test`);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: model } });
    const app = createApp({ render: () => h(ComposerModelPill, { conversation }) });
    app.component(`Icon`, { render: () => null });
    app.directive(`tooltip`, { mounted: (_el, binding) => capture(binding), updated: (_el, binding) => capture(binding) });
    app.mount(el);
    const button = el.querySelector(`button`);
    const span = el.querySelector(`span`);
    if (button === null || span === null) {
        throw new Error(`ComposerModelPill did not render its button and label`);
    }
    return {
        conversation,
        button,
        span,
        tip: () => tip,
        unmount: () => app.unmount(),
    };
};

beforeEach(() => {
    newer.value = undefined;
});

it(`hides the full-name tooltip when the shortened label is visible and uncut`, async () => {
    const pill = mountPill();
    Object.defineProperty(pill.span, `getClientRects`, { value: () => [{}] });
    Object.defineProperty(pill.span, `scrollWidth`, { value: 60 });
    Object.defineProperty(pill.span, `clientWidth`, { value: 60 });
    pill.button.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(pill.span.textContent).toBe(`Opus 5.6`);
    expect(pill.tip()).toBeUndefined();
    pill.unmount();
});

it(`keeps the full-name tooltip when the label is hidden or cut off`, async () => {
    const pill = mountPill();
    Object.defineProperty(pill.span, `getClientRects`, { configurable: true, value: () => [] });
    pill.button.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(pill.tip()).toEqual({ title: `Claude Opus 5.6` });

    Object.defineProperty(pill.span, `getClientRects`, { configurable: true, value: () => [{}] });
    Object.defineProperty(pill.span, `scrollWidth`, { configurable: true, value: 120 });
    Object.defineProperty(pill.span, `clientWidth`, { configurable: true, value: 60 });
    pill.button.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(pill.tip()).toEqual({ title: `Claude Opus 5.6` });
    pill.unmount();
});

it(`keeps the next-message and older-version tooltips`, async () => {
    newer.value = { label: `Claude Opus 5.7` };
    const pill = mountPill(`claude-sonnet-5`);
    expect(pill.tip()).toMatchObject({ tone: `warning`, title: `Claude Opus 5.7 is newer` });

    pill.conversation.selection.apply({ kind: `sent` });
    runningTurn(pill.conversation.turn);
    pill.conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-6` } });
    await nextTick();
    expect(pill.tip()).toBe(`Claude Opus 5.6 answers from your next message. This reply keeps running on Claude Sonnet 5.`);
    pill.unmount();
});
