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

jest.mock("../../app/storage/activeSandbox", () => ({ activeSandboxId }));

const { MIN_CHAT_WIDTH, MIN_PANE_PX, maxChatWidth, roomBesideRail, useLayout } = await import("./useLayout");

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
// hands-off one speaks a maker's, so its tree opens with the tooling out of the way, and a person who says "I write
// code" there gets it back without a second switch.
describe(`technical files follow the audience until a press says otherwise`, () => {
    it(`hides them for a maker with nothing pressed, and shows them for a developer`, async () => {
        const { useAudience } = await import("../../app/useAudience");
        useAudience().setAudience(`maker`);
        expect(useLayout().hideTechnical.value).toBe(true);
        useAudience().setAudience(`developer`);
        expect(useLayout().hideTechnical.value).toBe(false);
    });

    it(`keeps a press over the audience changing under it`, async () => {
        const { useAudience } = await import("../../app/useAudience");
        useAudience().setAudience(`maker`);
        const layout = useLayout();
        layout.toggleHideTechnical();
        expect(layout.hideTechnical.value).toBe(false);
        useAudience().setAudience(`developer`);
        expect(layout.hideTechnical.value).toBe(false);
        layout.toggleHideTechnical();
        expect(layout.hideTechnical.value).toBe(true);
    });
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
