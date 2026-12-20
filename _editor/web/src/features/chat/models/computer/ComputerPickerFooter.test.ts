import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { IconStub } from "@intentic/ui/testing";
import { createApp, h, nextTick } from "vue";
import { harnessSignOuts } from "../../../../models/conversations/accounts/computerSignIn";
import { noteHarnessAccountsRead } from "../../../../models/providers/computer/computerHarnesses";
import { advertisedLoops } from "../../../../models/providers/offeredLoops";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { nativeReady, perProvider } from "../../../../models/providers/providerCatalog";
import ComputerPickerFooter from "./ComputerPickerFooter.vue";
import { HARNESS_PRESSES } from "./harnessAttempt";

// The account a coding agent of this computer is signed in as, at the foot of the model picker, and the way off it: a
// reader whose one Claude account had run out of allowance had no way to sign in as another (2026-12-20).

const account = (): OauthAccount => ({ id: `this-computer`, label: `Claude Max`, email: `reader@example.test`, connectedAt: 1 });

// The sign-out as computerSignIn.ts runs it, once the sidecar has answered: the harness read again, with no account.
const signOuts: AgentProvider[] = [];
const signOut = (id: AgentProvider): Promise<void> => {
    signOuts.push(id);
    providerAccounts.value = { ...providerAccounts.value, [id]: [] };
    return Promise.resolve();
};

let unmount: (() => void) | undefined;
const mountFooter = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const app = createApp({ render: () => h(ComputerPickerFooter, { provider: `claude` }) });
    app.provide(HARNESS_PRESSES, { start: () => Promise.resolve(), cancel: () => undefined, signOut });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    unmount = () => {
        app.unmount();
        element.remove();
    };
    return element;
};

beforeEach(() => {
    signOuts.length = 0;
    advertisedLoops.value = { claude: [`native`] };
    nativeReady.value = [`claude`];
    providerAccounts.value = { ...perProvider(() => []), claude: [account()] };
    noteHarnessAccountsRead(`claude`);
});

afterEach(() => {
    unmount?.();
    unmount = undefined;
    resetSandboxScope();
});

describe(`the account a coding agent of this computer is signed in as`, () => {
    it(`offers its sign-out, and is gone once the harness is signed out`, async () => {
        const element = mountFooter();
        await nextTick();
        expect(element.querySelector(`[data-computer-account]`)?.textContent).toContain(`reader@example.test`);
        expect(element.querySelector(`[data-harness-sign-out]`)?.getAttribute(`aria-label`)).toBe(`Sign out of Claude Code`);

        element.querySelector<HTMLElement>(`[data-harness-sign-out]`)?.click();
        await nextTick();

        expect(signOuts).toEqual([`claude`]);
        expect(element.querySelector(`[data-computer-account]`)).toBeNull();
    });

    it(`holds no second press while the sign-out is on its way`, async () => {
        harnessSignOuts.value = { claude: { phase: `busy` } };
        const element = mountFooter();
        await nextTick();
        expect(element.querySelector(`[data-harness-sign-out]`)).toBeNull();
        expect(element.querySelector(`[data-computer-account]`)).not.toBeNull();
    });

    it(`keeps the account and says why where the harness refused to sign out`, async () => {
        harnessSignOuts.value = {
            claude: { phase: `failed`, error: `Claude Code offers no sign-out from here. Sign out of it in a terminal, then sign in again here.\nat stack` },
        };
        const element = mountFooter();
        await nextTick();

        expect(element.querySelector(`[role="alert"]`)?.textContent).toBe(
            `Couldn't sign out of Claude Code: Claude Code offers no sign-out from here. Sign out of it in a terminal, then sign in again here.`,
        );
        expect(element.querySelector(`[data-computer-account]`)).not.toBeNull();
        expect(element.querySelector(`[data-harness-sign-out]`)).not.toBeNull();
    });
});
