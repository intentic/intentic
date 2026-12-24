import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { nextTick, ref } from "vue";

const store = (name: "localStorage" | "sessionStorage"): Map<string, string> => {
    const entries = new Map<string, string>();
    Object.defineProperty(globalThis, name, {
        configurable: true,
        value: {
            getItem: (key: string) => entries.get(key) ?? null,
            setItem: (key: string, value: string) => void entries.set(key, value),
            removeItem: (key: string) => void entries.delete(key),
            clear: () => entries.clear(),
        },
    });
    return entries;
};
const local = store(`localStorage`);
const session = store(`sessionStorage`);

const activeSandboxId = ref<string | undefined>(`sb1`);

jest.doMock("../../app/storage/activeSandbox", () => ({ activeSandboxId }));

const { MIN_CHAT_WIDTH, MIN_PANE_PX, maxChatWidth, roomBesideRail, useLayout } = await import("./useLayout");
const { adoptSandboxMode } = await import("../../app/useAudience");

beforeEach(() => {
    local.clear();
    session.clear();
    activeSandboxId.value = `sb1`;
    resetSandboxScope();
});

describe(`sandbox-scoped terminal open state`, () => {
    it(`starts closed for a sandbox with no stored state`, () => {
        const layout = useLayout();
        expect(layout.terminalOpen.value).toBe(false);
    });

    it(`persists open state under the active sandbox's key`, () => {
        const layout = useLayout();
        layout.setTerminalOpen(true);
        expect(layout.terminalOpen.value).toBe(true);
        expect(session.get(`intentic.terminalOpen.sb1`)).toBe(`1`);
        expect(local.get(`intentic.terminalOpen.sb1`)).toBe(`1`);
    });

    it(`keeps each sandbox's terminal state isolated across switches`, async () => {
        const layout = useLayout();
        layout.setTerminalOpen(true);
        expect(layout.terminalOpen.value).toBe(true);

        // Switch to sb2
        activeSandboxId.value = `sb2`;
        await nextTick();
        resetSandboxScope();

        // sb2 should have terminal closed
        expect(layout.terminalOpen.value).toBe(false);

        // Switch back to sb1
        activeSandboxId.value = `sb1`;
        await nextTick();
        resetSandboxScope();

        // sb1 should have terminal open restored
        expect(layout.terminalOpen.value).toBe(true);
    });

    it(`writes a toggle to the sandbox on screen, not to the one the app started on`, async () => {
        const layout = useLayout();

        // The switch has landed, and something toggles the terminal before the reset watch has run.
        activeSandboxId.value = `sb2`;
        await nextTick();
        layout.setTerminalOpen(true);

        expect(session.get(`intentic.terminalOpen.sb2`)).toBe(`1`);
        expect(session.get(`intentic.terminalOpen.sb1`)).toBeUndefined();
    });

    it(`restores terminal open state when seeded in localStorage`, () => {
        local.set(`intentic.terminalOpen.sb1`, `1`);
        resetSandboxScope();
        const layout = useLayout();
        expect(layout.terminalOpen.value).toBe(true);
    });
});

// The technical filter follows the words until a press records an override, and the words follow the sandbox: a
// hands-off one speaks a maker's, so its tree opens with the tooling out of the way until the reader presses for it.
describe(`technical files follow the audience until a press says otherwise`, () => {
    it(`hides them for a maker with nothing pressed, and shows them for a developer`, () => {
        adoptSandboxMode(`hands-off`);
        expect(useLayout().hideTechnical.value).toBe(true);
        adoptSandboxMode(`hands-on`);
        expect(useLayout().hideTechnical.value).toBe(false);
    });

    it(`keeps a press over the audience changing under it`, () => {
        adoptSandboxMode(`hands-off`);
        const layout = useLayout();
        layout.toggleHideTechnical();
        expect(layout.hideTechnical.value).toBe(false);
        adoptSandboxMode(`hands-on`);
        expect(layout.hideTechnical.value).toBe(false);
        layout.toggleHideTechnical();
        expect(layout.hideTechnical.value).toBe(true);
    });
});

// A diff opens alike however the sandbox runs: its reading is the reader's own press, never the mode's.
it(`reads a prose diff as code on either kind of sandbox until a press asks for tracked changes`, () => {
    const layout = useLayout();
    for (const mode of [`hands-on`, `hands-off`] as const) {
        adoptSandboxMode(mode);
        expect(layout.diffProse.value).toBe(false);
    }
    layout.setDiffProse(true);
    for (const mode of [`hands-on`, `hands-off`] as const) {
        adoptSandboxMode(mode);
        expect(layout.diffProse.value).toBe(true);
    }
    layout.setDiffProse(false);
});

// The chat's edge stops where the page beside it keeps a pane (past that it covers the page, SidePanel.vue); a window
// narrowing under it gives the chat's width up to the page, and widening again brings it back, the stored width unmoved.
describe(`the chat beside a page`, () => {
    const wide = window.innerWidth;
    const resizeTo = (width: number): void => {
        Object.defineProperty(window, `innerWidth`, { configurable: true, value: width });
        window.dispatchEvent(new Event(`resize`));
    };
    afterEach(() => resizeTo(wide));

    it(`stops where the page keeps a pane, and gives way to it in a narrower window`, () => {
        resizeTo(1800);
        const layout = useLayout();
        layout.setChatWidth(5000);
        expect(layout.chatWidth.value).toBe(Math.round(roomBesideRail() - MIN_PANE_PX));
        const stored = layout.chatWidth.value;

        resizeTo(1200);
        expect(layout.chatFitWidth.value).toBeCloseTo(roomBesideRail() - MIN_PANE_PX);
        expect(layout.chatWidth.value).toBe(stored);

        resizeTo(1800);
        expect(layout.chatFitWidth.value).toBe(stored);
    });

    it(`never gives the chat less than its own floor`, () => {
        resizeTo(500);
        expect(maxChatWidth()).toBe(MIN_CHAT_WIDTH);
        expect(useLayout().chatFitWidth.value).toBe(MIN_CHAT_WIDTH);
    });
});
