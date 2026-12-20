import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { IconStub } from "@intentic/ui/testing";
import { computed, createApp, h, nextTick, ref } from "vue";
import { harnessAttempts } from "../../../../models/conversations/accounts/computerSignIn";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { advertisedLoops } from "../../../../models/providers/offeredLoops";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { acpProviders, nativeReady, perProvider } from "../../../../models/providers/providerCatalog";
import { noteHarnessAccountsRead } from "../../../../models/providers/computer/computerHarnesses";
import ComputerHarnessStrip from "./ComputerHarnessStrip.vue";
import { HARNESS_PRESSES } from "./harnessAttempt";
import { SANDBOX_PITCH } from "./sandboxPitch";

// What stands between a chat on this computer and its first turn, above the composer. A new reader's chat opens on the
// sandbox's default provider, which says nothing of what they want: with nothing here able to run, the card offers every
// agent this computer could set up, side by side, and a press both picks one and starts it. Then it follows the two
// steps (Install, Sign in) for as long as they take, and says in a few words where to go once the browser is waiting.

const starts: AgentProvider[] = [];
const cancels: AgentProvider[] = [];

// The window's way to a sandbox (sandboxPitch.ts), counted; a sandbox's own chat hands none in.
let adds = 0;
const hasSandboxes = ref(false);
const pitch = { add: () => void adds++, hasSandboxes: computed(() => hasSandboxes.value) };

let unmount: (() => void) | undefined;
const mountStrip = (chat: Conversation, options: { pitched?: boolean } = {}) => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const app = createApp({ render: () => h(ComputerHarnessStrip) });
    app.provide(PANE_VIEW, conversationView(computed(() => chat)));
    app.provide(HARNESS_PRESSES, {
        start: (id: AgentProvider) => {
            starts.push(id);
            return Promise.resolve();
        },
        cancel: (id: AgentProvider) => {
            cancels.push(id);
        },
        signOut: () => Promise.resolve(),
    });
    if (options.pitched === true) {
        app.provide(SANDBOX_PITCH, pitch);
    }
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    unmount = () => {
        app.unmount();
        element.remove();
    };
    return element;
};

const squash = (node: Element | null | undefined): string => node?.textContent?.replace(/\s+/gu, ` `).trim() ?? ``;
const options = (element: HTMLElement): string[] => [...element.querySelectorAll(`[data-harness-option]`)].map((option) => option.getAttribute(`data-harness-option`) ?? ``);
const stepStates = (element: HTMLElement): string[] =>
    [...element.querySelectorAll(`[data-step-key]`)].map((entry) => `${entry.getAttribute(`data-step-key`)}:${entry.getAttribute(`data-step-state`)}`);

// The sidecar's listing, in its own order: Codex first, a program the account routes do not answer for, Claude, Gemini.
const listCodexOpencodeClaudeGemini = (): void => {
    advertisedLoops.value = { codex: [`native`], opencode: [`native`], claude: [`native`], gemini: [`native`] };
};
const account = (): OauthAccount => ({ id: `this-computer`, label: `Claude Max`, connectedAt: 1 });

beforeEach(() => {
    adds = 0;
    hasSandboxes.value = false;
    starts.length = 0;
    cancels.length = 0;
    nativeReady.value = [];
    acpProviders.value = [];
    providerAccounts.value = perProvider(() => []);
});

afterEach(() => {
    unmount?.();
    unmount = undefined;
    resetSandboxScope();
});

describe(`with nothing on this computer able to run`, () => {
    it(`offers every agent it could set up, Claude, Gemini and GPT first, none of them the accent`, async () => {
        listCodexOpencodeClaudeGemini();
        const element = mountStrip(new Conversation(`c1`));
        await nextTick();

        expect(element.querySelector(`[data-harness-chooser]`)).not.toBeNull();
        expect(options(element)).toEqual([`claude`, `gemini`, `codex`]);
        // The family a reader knows; the program that runs it is in its spoken name and its tooltip.
        expect(element.querySelector(`[data-harness-option="codex"]`)?.getAttribute(`aria-label`)).toBe(`GPT Codex`);
        expect(element.querySelector(`[data-harness-option="gemini"]`)?.getAttribute(`aria-label`)).toBe(`Gemini Gemini CLI`);
        // Equal alternatives: every press the neutral fill, none lit as the one way on, and the chat not shown as waiting on Claude.
        expect([...element.querySelectorAll(`[data-harness-option]`)].every((option) => option.classList.contains(`p-button-secondary`))).toBe(true);
        expect(element.querySelector(`[data-harness-press]`)).toBeNull();
        expect(element.textContent).not.toContain(`isn't set up`);
    });

    it(`draws only what the listing names`, async () => {
        advertisedLoops.value = { codex: [`native`], claude: [`native`] };
        const element = mountStrip(new Conversation(`c1`));
        await nextTick();
        expect(options(element)).toEqual([`claude`, `codex`]);
    });

    it(`switches this conversation to the pressed agent and starts setting it up`, async () => {
        listCodexOpencodeClaudeGemini();
        const chat = new Conversation(`c1`);
        const element = mountStrip(chat);
        await nextTick();

        element.querySelector<HTMLElement>(`[data-harness-option="gemini"]`)?.click();
        await nextTick();

        expect(chat.selection.provider.value).toBe(`gemini`);
        expect(starts).toEqual([`gemini`]);
    });

    it(`starts nothing twice for an agent already under way`, async () => {
        listCodexOpencodeClaudeGemini();
        harnessAttempts.value = { codex: { phase: `starting`, since: Date.now() } };
        const chat = new Conversation(`c1`);
        const element = mountStrip(chat);
        await nextTick();

        element.querySelector<HTMLElement>(`[data-harness-option="codex"]`)?.click();
        await nextTick();

        expect(chat.selection.provider.value).toBe(`codex`);
        expect(starts).toEqual([]);
        expect(element.querySelector(`[data-harness-progress]`)).not.toBeNull();
    });
});

describe(`while an agent is being set up`, () => {
    const onGemini = (): Conversation => {
        listCodexOpencodeClaudeGemini();
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `gemini`, value: `` } });
        return chat;
    };

    it(`marks Install while the program is fetched, with how long it has been going and no share it cannot know`, async () => {
        const chat = onGemini();
        harnessAttempts.value = { gemini: { phase: `starting`, since: Date.now() - 42_000 } };
        const element = mountStrip(chat);
        await nextTick();

        expect(element.querySelector(`[data-harness-chooser]`)).toBeNull();
        expect(stepStates(element)).toEqual([`install:running`, `signIn:pending`]);
        expect(squash(element.querySelector(`[data-harness-elapsed]`))).toBe(`0:42`);
        expect(element.querySelector(`[data-step-key="install"] .p-progressbar-indeterminate`)).not.toBeNull();
        expect(element.querySelector(`[data-step-key="signIn"] .p-progressbar-indeterminate`)).toBeNull();
        expect(element.querySelector(`[data-harness-browser]`)).toBeNull();

        element.querySelector<HTMLElement>(`[data-harness-cancel]`)?.click();
        expect(cancels).toEqual([`gemini`]);
    });

    it(`goes straight to Sign in for an agent already on this computer`, async () => {
        listCodexOpencodeClaudeGemini();
        nativeReady.value = [`claude`];
        noteHarnessAccountsRead(`claude`);
        harnessAttempts.value = { claude: { phase: `starting`, since: Date.now() } };
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `` } });
        const element = mountStrip(chat);
        await nextTick();

        expect(stepStates(element)).toEqual([`install:done`, `signIn:running`]);
        expect(element.querySelector(`[data-harness-browser]`)).toBeNull();
    });

    it(`says in a few words where to go once the browser is waiting, with the page and the way to stop under it`, async () => {
        const chat = onGemini();
        harnessAttempts.value = { gemini: { phase: `waiting`, since: Date.now(), handshake: `h1`, url: `https://accounts.example/sign-in` } };
        const element = mountStrip(chat);
        await nextTick();

        expect(stepStates(element)).toEqual([`install:done`, `signIn:running`]);
        const line = squash(element.querySelector(`[data-harness-browser]`));
        expect(line).toBe(`Continue in your browser`);
        expect(line.split(` `).length).toBeLessThanOrEqual(7);
        expect(element.textContent).not.toContain(`carries on by itself`);
        expect(element.querySelector(`a[href="https://accounts.example/sign-in"]`)?.textContent?.trim()).toBe(`Open sign-in page`);
        expect(element.querySelector(`[data-harness-cancel]`)).not.toBeNull();
    });
});

describe(`once it ended without the agent running`, () => {
    it(`says why in one short line, with Try again`, async () => {
        listCodexOpencodeClaudeGemini();
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `gemini`, value: `` } });
        harnessAttempts.value = { gemini: { phase: `failed`, error: `npm ERR! network down\n    at fetch (/usr/lib/node_modules/npm)` } };
        const element = mountStrip(chat);
        await nextTick();

        expect(squash(element.querySelector(`[data-harness-failed] [role], [data-harness-failed] .line-clamp-2`))).toBe(`Couldn't set up Gemini CLI: npm ERR! network down`);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Try again`)?.click();
        expect(starts).toEqual([`gemini`]);
    });
});

describe(`with another agent here able to run`, () => {
    it(`keeps the one line with the way to another and the press that sets this one up`, async () => {
        listCodexOpencodeClaudeGemini();
        nativeReady.value = [`claude`];
        noteHarnessAccountsRead(`claude`);
        providerAccounts.value = { ...perProvider(() => []), claude: [account()] };
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `` } });
        const element = mountStrip(chat);
        await nextTick();

        expect(element.querySelector(`[data-harness-chooser]`)).toBeNull();
        expect(element.textContent).toContain(`Codex is not set up on this computer yet.`);
        expect(squash(element.querySelector(`[data-harness-press]`))).toBe(`Set up Codex on this computer`);
    });
});

describe(`a sandbox as the way on, where the window offers one`, () => {
    const sandboxPress = (element: HTMLElement): HTMLButtonElement | null => element.querySelector(`[data-computer-sandbox-press]`);

    it(`stands apart under the agents to pick, for a reader with no subscription, and makes one on a press`, async () => {
        listCodexOpencodeClaudeGemini();
        const element = mountStrip(new Conversation(`c1`), { pitched: true });
        await nextTick();

        const way = element.querySelector(`[data-harness-chooser] [data-harness-sandbox-way]`);
        expect(way?.textContent).toContain(`No subscription?`);
        expect(squash(sandboxPress(element))).toBe(`Try free in a sandbox`);
        // Not one of the agents: the picks stay the three a subscription runs.
        expect(options(element)).toEqual([`claude`, `gemini`, `codex`]);
        sandboxPress(element)?.click();
        expect(adds).toBe(1);
        expect(starts).toEqual([]);
    });

    it(`offers another rather than the first to an account that has one`, async () => {
        listCodexOpencodeClaudeGemini();
        hasSandboxes.value = true;
        const element = mountStrip(new Conversation(`c1`), { pitched: true });
        await nextTick();
        expect(squash(sandboxPress(element))).toBe(`Create a sandbox`);
    });

    it(`is the one press where this computer has no coding agent at all`, async () => {
        advertisedLoops.value = {};
        const element = mountStrip(new Conversation(`c1`), { pitched: true });
        await nextTick();

        const row = element.querySelector(`[data-harness-none]`);
        expect(row?.textContent).toContain(`No coding agent on this computer. Install Claude Code or Codex to run one here.`);
        sandboxPress(element)?.click();
        expect(adds).toBe(1);
    });

    it(`is not drawn where no window hands it in`, async () => {
        listCodexOpencodeClaudeGemini();
        const chooser = mountStrip(new Conversation(`c1`));
        await nextTick();
        expect(chooser.querySelector(`[data-harness-sandbox-way]`)).toBeNull();
        unmount?.();

        advertisedLoops.value = {};
        const none = mountStrip(new Conversation(`c2`));
        await nextTick();
        expect(none.querySelector(`[data-harness-none]`)).not.toBeNull();
        expect(sandboxPress(none)).toBeNull();
    });

    it(`is not drawn while an agent here can run`, async () => {
        listCodexOpencodeClaudeGemini();
        nativeReady.value = [`claude`];
        noteHarnessAccountsRead(`claude`);
        providerAccounts.value = { ...perProvider(() => []), claude: [account()] };
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `` } });
        const element = mountStrip(chat, { pitched: true });
        await nextTick();
        expect(sandboxPress(element)).toBeNull();
    });
});
