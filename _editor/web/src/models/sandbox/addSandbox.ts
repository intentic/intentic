import { useDevice } from "@intentic/ui";
import { readonly, ref } from "vue";
import { type LocationQuery, type LocationQueryRaw, useRouter, type RouteLocationRaw } from "vue-router";
import { z } from "zod";
import { localFace } from "../../app/environments/local";
import { localHost } from "../../app/environments/localHost";
import { useAccount } from "../../client/auth/useAccount";
import { useTier } from "../../client/sandbox/useTier";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { toHome } from "../../lib/routes/links";
import { signInAt } from "../../lib/routes/signIn";

// ONE "ADD SANDBOX" ACTION, wherever it is pressed. On a desktop it is Home's run (features/home/newSandbox/newSandbox.ts):
// a dialog over whatever is on screen, then a tile on the rail. The press opens that dialog in place (`askNewSandbox`) and
// moves nobody: it used to take the reader to Home first, so a press inside a sandbox swapped the whole view out from
// under the dialog (2026-12-09, the owner). Home's address with the ask in it (`/home?add=sandbox`) still puts the same
// dialog up, for a link, the folder window's hand-over and a sign-in coming back. Where there is no Home to make it on (a
// phone, which has no rail, and a guest's window, whose way in is a box's chat) it is the dialog the shell mounts
// (features/setup/add/AddSandboxDialog.vue). Signing in is the only detour: it returns to the home address whose query
// asks for either.
//
// The ask lives here, below the features, so the switcher, the home rail and the phone's menu can raise a dialog that
// is setup's without importing it (layers.json: no two features may form a cycle, and setup already reads sandbox's).

/**
 * The workspace's address that opens the dialog by itself: how the desktop app's folder window, which cannot read the
 * owner's connected machines, hands the add to the workspace window (switcherPlace.ts), whose shell opens it.
 */
export const ADD_SANDBOX_QUERY = `add`;
export const ADD_SANDBOX_VALUE = `sandbox`;
export const ADD_SANDBOX_PATH = `/?${ADD_SANDBOX_QUERY}=${ADD_SANDBOX_VALUE}`;
export const ADD_SANDBOX_HOME_PATH = `${toHome()}?${new URLSearchParams({ [ADD_SANDBOX_QUERY]: ADD_SANDBOX_VALUE }).toString()}`;
// What Home's ask may carry besides itself: a row to finish (one that has connected before, where `again`), a machine of
// ours, its tier and that it was just paid for, the AI tools the desktop app found signed in here
// (features/home/newSandbox/newSandbox.ts reads each back).
const HOME_ASK_KEYS = [`finish`, `again`, `machine`, `tier`, `plan`, `found`] as const;
const AskValue = z.string().min(1);

/**
 * Home's ask as the address that asked it, for a sign-in to come back to: the bare ask plus whatever it named. A reader
 * signed out who followed `/home?add=sandbox&machine=hosted` used to come back to `/home?add=sandbox` alone, in a dialog
 * that no longer knew they had asked for a machine of ours (2026-11-23).
 */
export const homeAskPath = (query: LocationQuery): string => {
    const kept = new URLSearchParams({ [ADD_SANDBOX_QUERY]: ADD_SANDBOX_VALUE });
    for (const key of HOME_ASK_KEYS) {
        const value = AskValue.safeParse(query[key]);
        if (value.success) {
            kept.set(key, value.data);
        }
    }
    return `${toHome()}?${kept.toString()}`;
};

/**
 * The same ask in a desktop window on a folder of this computer (local/newSandbox/LocalNewSandbox.vue): made in that
 * window, as Home makes one in the workspace, rather than sending the reader to the workspace for it. `?on=hosted` picks
 * a machine of ours.
 */
export const LOCAL_ADD_SANDBOX_PATH = localPath(`newSandbox`);

/**
 * Where a link to a new sandbox goes from this window, the machine picked or not: Home's ask in the workspace, and the
 * folder window's own page on This computer, which has no Home (its router sends an unknown address to Files). A machine
 * of ours may name its plan (`tier`), as Billing's "a new sandbox" for a plan no sandbox is on does.
 */
export const newSandboxLink = (machine?: `hosted`, tier?: string): RouteLocationRaw => {
    if (localFace() !== undefined && localHost().newSandbox !== undefined) {
        return machine === undefined ? LOCAL_ADD_SANDBOX_PATH : { path: LOCAL_ADD_SANDBOX_PATH, query: { on: machine } };
    }
    if (machine === undefined) {
        return ADD_SANDBOX_HOME_PATH;
    }
    const query: LocationQueryRaw = { [ADD_SANDBOX_QUERY]: ADD_SANDBOX_VALUE, machine };
    if (tier !== undefined) {
        query[`tier`] = tier;
    }
    return { path: toHome(), query };
};

/** What a new sandbox is made for, where that is said by the press: to have the person's assistant live in it. */
export type AddSandboxPurpose = `assistant`;

// what the press that last asked for one said it is for; the run it opens reads it as it starts
const purpose = ref<AddSandboxPurpose | undefined>();

/** What the new sandbox being asked for is for; undefined for any other. */
export const addSandboxPurpose = readonly(purpose);

// one Add sandbox dialog for the window, asked for from wherever its press is
const asked = ref(false);

/** Whether the dialog is up. */
export const addSandboxAsked = readonly(asked);

/** Opens the dialog. */
export const askAddSandbox = (madeFor?: AddSandboxPurpose): void => {
    purpose.value = madeFor;
    asked.value = true;
};

/** Closes it; a setup it started carries on (useAddSandbox.ts). */
export const closeAddSandbox = (): void => {
    asked.value = false;
};

// THE DIALOG'S RUN OUTLIVES THE DIALOG (2026-12-16), as Home's new sandbox does (features/home/newSandbox/newSandbox.ts):
// from Create, the shell keeps the dialog's run mounted with the dialog put away, until the run is over, so closing it
// mid-press and opening it again shows the press still going rather than a fresh form whose Create made a second sandbox.
// the dialog's run kept once Create was pressed, whether the dialog is up or not
const kept = ref(false);
// bumped as a kept run ends, so the next press is made by a fresh run rather than a spent one
const generation = ref(0);

/** Whether a run the dialog started is kept going with the dialog put away. */
export const addSandboxKept = readonly(kept);
/** Which run the shell holds: a new one after each that ended. */
export const addSandboxGeneration = readonly(generation);

/** Create was pressed: the run is kept, dialog or not. */
export const keepAddSandbox = (): void => {
    kept.value = true;
};

/** The run is over (opened, refused, failed and let go): the shell lets it go, and the next ask gets a fresh one. */
export const endAddSandbox = (): void => {
    kept.value = false;
    generation.value += 1;
};

// Home's new sandbox dialog asked for in place on a desktop, over whatever the reader is on
const askedHere = ref(false);

/** Whether a desktop press asked for Home's new sandbox dialog where the reader is (features/home/newSandbox/newSandbox.ts). */
export const newSandboxAsked = readonly(askedHere);

/** Puts Home's new sandbox dialog up over the screen the reader is on, without taking them anywhere. */
export const askNewSandbox = (madeFor?: AddSandboxPurpose): void => {
    purpose.value = madeFor;
    askedHere.value = true;
};

/** The in-place ask is answered: the dialog was put away, or its press went somewhere and the rail's tile carries it. */
export const closeNewSandbox = (): void => {
    askedHere.value = false;
};

// WARMED BEFORE THE PRESS (2026-10-26). The dialog's run is a chunk of its own, fetched the first time it is asked for;
// on a dev server that is hundreds of module requests, and the owner pressed Add sandbox in a sandbox, landed on Home and
// saw no dialog for seconds. The shell, which owns the chunk, registers its fetch here; it runs once the shell is idle
// and again whenever a pointer rests on a way to the press (the switcher, Home's +), so the press finds it loaded.
// the shell's fetch of the add's chunk, one per window
let warmer: (() => Promise<void>) | undefined;

/** The shell names how the add's chunk is fetched; a second call replaces the first. */
export const setAddSandboxWarmer = (load: () => Promise<void>): void => {
    warmer = load;
};

/** Fetches the add's chunk ahead of the press; a failure is the press's to surface, not this. */
export const warmAddSandbox = (): void => {
    // a warm that failed changes nothing; the press fetches again and recovers its own failure
    void warmer?.().catch(() => undefined);
};

/** Whether a window adds Home's way (its dialog, then a tile on the rail) rather than through the shell's dialog: a desktop shell, for anyone who has a Home. */
const addsOnHome = (input: { readonly mobile: boolean; readonly isGuest: boolean; readonly homeOnly: boolean }): boolean =>
    !input.mobile && (!input.isGuest || input.homeOnly);

/**
 * Once signed in, Home's dialog or the shell's, either opened in place over the screen the reader is on; signed out, the
 * sign-in first, returning to the same ask on Home.
 */
export const requestAddSandbox = (
    authenticated: boolean,
    onHome: boolean,
    navigate: (destination: RouteLocationRaw) => void,
    madeFor?: AddSandboxPurpose,
): void => {
    if (!authenticated) {
        navigate(signInAt(ADD_SANDBOX_HOME_PATH));
        return;
    }
    if (onHome) {
        askNewSandbox(madeFor);
        return;
    }
    askAddSandbox(madeFor);
};

/** Whether this window adds on Home (above), as its shell and its role stand now. */
export const useAddsOnHome = (): (() => boolean) => {
    const { mobile } = useDevice();
    const { isGuest, homeOnly } = useTier();
    return () => addsOnHome({ mobile: mobile.value, isGuest: isGuest.value, homeOnly: homeOnly.value });
};

/** The add action shared by the home rail, sandbox switcher, phone menu and command palette. */
export const useRequestAddSandbox = (madeFor?: AddSandboxPurpose): (() => void) => {
    const { user } = useAccount();
    const router = useRouter();
    const onHome = useAddsOnHome();
    return () => requestAddSandbox(user.value !== null, onHome(), (destination) => void router.push(destination), madeFor);
};
