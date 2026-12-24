import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { computed, nextTick } from "vue";
import { harnessAttempts } from "../../../../models/conversations/accounts/computerSignIn";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { advertisedLoops } from "../../../../models/providers/offeredLoops";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { acpProviders, nativeReady, perProvider } from "../../../../models/providers/providerCatalog";
import { noteHarnessAccountsRead } from "../../../../models/providers/computer/computerHarnesses";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import ComputerHarnessStrip from "./ComputerHarnessStrip.vue";
import { HARNESS_PRESSES } from "./harnessAttempt";
import { SANDBOX_PITCH } from "./sandboxPitch";

const starts: AgentProvider[] = [];
const cancels: AgentProvider[] = [];

// The window's way to a sandbox (sandboxPitch.ts), counted; a sandbox's own chat hands none in.
let adds = 0;
const pitch = { add: () => void adds++, hasSandboxes: computed(() => false) };

const mount = mounting();
const strip = async (chat = new Conversation(`c1`), pitched = false): Promise<HTMLElement> => {
    const presses = {
        start: (id: AgentProvider) => Promise.resolve(void starts.push(id)),
        cancel: (id: AgentProvider) => void cancels.push(id),
        signOut: () => Promise.resolve(),
    };
    const provides = [provided(PANE_VIEW, conversationView(computed(() => chat))), provided(HARNESS_PRESSES, presses)];
    const element = mount(ComputerHarnessStrip, {}, { provides: pitched ? [...provides, provided(SANDBOX_PITCH, pitch)] : provides });
    await nextTick();
    return element;
};
const chatOn = (provider: AgentProvider): Conversation => {
    const chat = new Conversation(`c1`);
    chat.selection.apply({ kind: `selectModel`, pick: { provider, value: `` } });
    return chat;
};

const squash = (node: Element | null | undefined): string => node?.textContent?.replace(/\s+/gu, ` `).trim() ?? ``;
const options = (element: HTMLElement): string[] => [...element.querySelectorAll(`[data-harness-option]`)].map((option) => option.getAttribute(`data-harness-option`) ?? ``);
const stepStates = (element: HTMLElement): string[] =>
    [...element.querySelectorAll(`[data-step-key]`)].map((entry) => `${entry.getAttribute(`data-step-key`)}:${entry.getAttribute(`data-step-state`)}`);

beforeEach(() => {
    adds = 0;
    starts.length = 0;
    cancels.length = 0;
    // The sidecar's listing, in its own order; the account routes do not answer for OpenCode.
    advertisedLoops.value = { codex: [`native`], opencode: [`native`], claude: [`native`], gemini: [`native`] };
    nativeReady.value = [];
    acpProviders.value = [];
    providerAccounts.value = perProvider(() => []);
});

afterEach(resetSandboxScope);

const claudeRuns = (): void => {
    nativeReady.value = [`claude`];
    noteHarnessAccountsRead(`claude`);
    providerAccounts.value = { ...perProvider(() => []), claude: [{ id: `this-computer`, label: `Claude Max`, connectedAt: 1 }] };
};

it(`offers every agent it could set up while none here runs, and a press switches the chat to it and starts once`, async () => {
    const chat = new Conversation(`c1`);
    const element = await strip(chat);
    expect(options(element)).toEqual([`claude`, `gemini`, `codex`]);
    // No one way on is lit, and the chat is not shown as waiting on Claude, its default.
    expect(element.querySelector(`[data-harness-press]`)).toBeNull();

    element.querySelector<HTMLElement>(`[data-harness-option="gemini"]`)!.click();
    expect(chat.selection.provider.value).toBe(`gemini`);
    expect(starts).toEqual([`gemini`]);

    // One already under way elsewhere is followed, not started again.
    harnessAttempts.value = { codex: { phase: `starting`, since: Date.now() } };
    const other = await strip();
    other.querySelector<HTMLElement>(`[data-harness-option="codex"]`)!.click();
    await nextTick();
    expect(starts).toEqual([`gemini`]);
    expect(other.querySelector(`[data-harness-progress]`)).not.toBeNull();
});

it(`follows Install then Sign in, says where to go once the browser waits, and lets the reader stop`, async () => {
    harnessAttempts.value = { gemini: { phase: `starting`, since: Date.now() } };
    const element = await strip(chatOn(`gemini`));
    expect(stepStates(element)).toEqual([`install:running`, `signIn:pending`]);
    element.querySelector<HTMLElement>(`[data-harness-cancel]`)!.click();
    expect(cancels).toEqual([`gemini`]);

    harnessAttempts.value = { gemini: { phase: `waiting`, since: Date.now(), handshake: `h1`, url: `https://accounts.example/sign-in` } };
    await nextTick();
    expect(stepStates(element)).toEqual([`install:done`, `signIn:running`]);
    expect(squash(element.querySelector(`[data-harness-browser]`))).toBe(`Continue in your browser`);
    expect(element.querySelector(`a[href="https://accounts.example/sign-in"]`)).not.toBeNull();
});

it(`goes straight to Sign in for an agent already on this computer`, async () => {
    nativeReady.value = [`claude`];
    noteHarnessAccountsRead(`claude`);
    harnessAttempts.value = { claude: { phase: `starting`, since: Date.now() } };
    expect(stepStates(await strip(chatOn(`claude`)))).toEqual([`install:done`, `signIn:running`]);
});

it(`says why an attempt ended in its first line, with Try again`, async () => {
    harnessAttempts.value = { gemini: { phase: `failed`, error: `npm ERR! network down\n    at fetch (/usr/lib/node_modules/npm)` } };
    const element = await strip(chatOn(`gemini`));
    expect(squash(element.querySelector(`[data-harness-failed] .line-clamp-2`))).toBe(`Couldn't set up Gemini CLI: npm ERR! network down`);
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Try again`)!.click();
    expect(starts).toEqual([`gemini`]);
});

it(`offers to set this chat's agent up while another runs, and nothing once its own does`, async () => {
    claudeRuns();
    const blocked = await strip(chatOn(`codex`));
    expect(blocked.querySelector(`[data-harness-chooser]`)).toBeNull();
    blocked.querySelector<HTMLElement>(`[data-harness-press]`)!.click();
    expect(starts).toEqual([`codex`]);
    expect((await strip(chatOn(`claude`), true)).textContent).toBe(``);
});

it(`offers a sandbox beside the agents, and alone where this computer has none, only where the window has a way to one`, async () => {
    const press = (element: HTMLElement): HTMLButtonElement | null => element.querySelector(`[data-computer-sandbox-press]`);
    press(await strip(undefined, true))!.click();
    expect(press(await strip())).toBeNull();
    advertisedLoops.value = {};
    const none = await strip(undefined, true);
    expect(none.querySelector(`[data-harness-none]`)).not.toBeNull();
    press(none)!.click();
    expect([adds, starts]).toEqual([2, []]);
});
