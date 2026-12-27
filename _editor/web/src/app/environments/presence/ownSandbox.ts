import { onScopeDispose, readonly, type Ref, shallowRef } from "vue";
import { desktopApp, openDesktopLink } from "../desktop";

// THE SANDBOX THIS PC CAME WITH, as the app of an Intentic OS says it to a page of the hosted editor (its own_sandbox.rs):
// before the page's scripts run, and again as it changes. The first person to sign in on the PC owns it, and it is being
// made from then on, so for a while it is there and cannot be opened yet. Nothing in a browser, on any other computer, for
// a second person on that PC, or in an app from before it.

/** How far it is while it is being made, or why that stopped. */
export interface OwnSandboxMaking {
    /** 0 to 1, once it can be told. */
    readonly share?: number;
    readonly failed?: string;
}

export interface OwnSandbox {
    readonly id: string;
    readonly name: string;
    /** Gone once it is there. */
    readonly making?: OwnSandboxMaking;
}

declare global {
    interface Window {
        __INTENTIC_OWN_SANDBOX__?: OwnSandbox | null;
    }
}

const CHANGED = `intentic-own-sandbox`;

const told = (): OwnSandbox | undefined => window.__INTENTIC_OWN_SANDBOX__ ?? undefined;

/** It as it is now, followed for as long as the caller stands. */
export const useOwnSandbox = (): Readonly<Ref<OwnSandbox | undefined>> => {
    const own = shallowRef(told());
    const hear = (): void => {
        own.value = told();
    };
    window.addEventListener(CHANGED, hear);
    onScopeDispose(() => window.removeEventListener(CHANGED, hear));
    return readonly(own);
};

/** Whether sandbox `id` is it. Its id is told as the page begins and stands. */
export const isOwnSandbox = (id: string | undefined): boolean => id !== undefined && told()?.id === id;

/** Whether this app goes on with one that stopped when a page asks; an older one does from a new tab alone. */
export const canMakeOwnAgain = (): boolean => desktopApp()?.ownSandboxAgain === true;

export const makeOwnAgain = (): void => openDesktopLink(`intentic://window?do=own-again`);
