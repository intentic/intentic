import { errorMessage } from "@intentic/base/errors";
import { projectDirNameFor } from "@intentic/sandbox-contract/ids/project-dir";
import { sandboxRef } from "@intentic/extension-api";
import { computed, ref, watch } from "vue";
import { askLocalApp, localFace } from "../app/environments/local";
import { localHost, type LocalFolderSetup, type LocalProjectHost, type LocalProjectPreview } from "../app/environments/localHost";
import { useAccount } from "../client/auth/useAccount";
import { useSandboxOpening } from "./folderSandbox";
import { SANDBOX_SETUP_PATH } from "./setup/setupPath";
import { setupBadgeOf, setupViewOf } from "./setup/setupView";

// "WORK ON THIS WITH AN AGENT", as this window asks it and follows it: one page (setup/LocalSandboxSetup.vue) that says
// what a sandbox of the folder's own involves, asks once, and then follows the whole way there: the sign-in where
// nobody is signed in, the sandbox the app makes on the press (its folder_setup.rs), the folder's copy, and the open
// sandbox. The reader can leave the page for Files meanwhile; the rail's tile for it says how far it is
// (LocalShell.vue). Where the app cannot answer from here (a page with no app behind it), the press goes to the app by
// link, as it always did.

// THE FOLDER'S OWN, NOT THE WINDOW'S (2026-12-21). A window moves to another folder in place (folderSwitch.ts), which is a
// switch of the editor's sandbox, so what is said about one folder is kept for that folder alone and starts afresh on the
// next (`sandboxRef`). Kept for the window, the folder arrived at showed the last one's failure on its page and its
// tile ticked on the rail as ready.

// What the page says about the folder before the press; undefined while the app is still weighing it.
const preview = sandboxRef<LocalProjectPreview | undefined>(() => undefined);
// The one press this folder's page has under way.
const creating = sandboxRef(() => false);
// Why the last press made nothing, or why the app could not weigh the folder, in the app's own words.
const failure = sandboxRef<string | undefined>(() => undefined);
// This window's folder went into its sandbox while the window watched: its tile stays on the rail, ticked, until the
// reader opens the sandbox or looks at the page.
const justReady = sandboxRef(() => false);
// The reader sent to the browser from this window to sign in for the folder's sandbox: the page says to finish there,
// not to sign in again, until the app hears who signed in, or the sign-in runs out as the app's does (auth.rs
// `ATTEMPT_TTL`) and the page asks again.
// allow(module-state): the one sign-in this window's page asks for.
const signingIn = ref(false);
const SIGNING_IN_FOR_MS = 3 * 60_000;
let signingInUntil: ReturnType<typeof setTimeout> | undefined;
// The reader signed in from this window on the folder's way: the sign-in stays a step of it, ticked, until the folder is
// no longer on its way (journey.ts).
const signedInHere = sandboxRef(() => false);

const host = () => localHost().project;

const setup = computed<LocalFolderSetup | undefined>(() => host()?.setup.value);

/** What the page says now (setupView.ts). */
const view = computed(() =>
    setupViewOf({
        setup: setup.value,
        preview: preview.value,
        name: localFace()?.name ?? ``,
        path: localFace()?.path ?? ``,
        signingIn: signingIn.value,
        withSignIn: signedInHere.value,
    }),
);

/** Whether the page has a tile on the rail: while the folder is on its way, and once it is in until the reader has seen it. */
const inRail = computed(() => setup.value !== undefined && (setup.value.state !== `ready` || justReady.value));

/** The tile's mark while the page is out of sight. */
const badge = computed(() => (inRail.value ? setupBadgeOf(view.value, setup.value) : undefined));

// Who is signed in, asked of the platform again; one out of reach is asked once more on the window's next focus.
const recheckAccount = async (): Promise<void> => {
    try {
        await useAccount().refresh();
    } catch (error) {
        console.warn(`[local] who signed in could not be asked yet:`, error);
    }
};

let watching = false;
// Watched once per window, from the first reader of this module on.
const watchSetup = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    watch(
        () => setup.value?.state,
        (now, before) => {
            if (now !== `signedOut`) {
                stopSigningIn();
            }
            // Past the sign-in: the window asks who signed in now rather than at its next focus, so its rail's foot and
            // the page name the account the folder's sandbox is being made for.
            if (before === `signedOut` && now !== undefined && now !== `signedOut`) {
                void recheckAccount();
            }
        },
    );
    watch(
        () => setup.value === undefined,
        (gone) => {
            if (gone) {
                signedInHere.value = false;
                justReady.value = false;
            }
        },
    );
    // The folder's own way in, not a move to another folder already in (folderSwitch.ts).
    watch(
        [() => setup.value?.state, () => localFace()?.path],
        ([now, folder], [before, folderBefore]) => {
            if (now !== `ready` || before === undefined || before === `ready` || folder !== folderBefore) {
                return;
            }
            // In: its tile says so until the reader has seen it, and its page offers the way into it. Nobody is taken
            // there (2026-10-26): a reader who asked from this window may be on another screen of it by now, and the
            // workspace is a press away. (2026-10-17 to 10-26 the window took the reader into the sandbox by itself.)
            justReady.value = true;
        },
    );
};

/**
 * What the app says about the folder, asked afresh: the page's own first look, before anything was pressed. A folder
 * with a record (on its way, stopped, or just in) has that to say it instead; one that has its sandbox already says so,
 * with the press that opens it (setupView.ts), rather than opening it unasked.
 */
const weigh = async (): Promise<void> => {
    const project = host();
    if (project === undefined || setup.value !== undefined) {
        return;
    }
    failure.value = undefined;
    preview.value = undefined;
    try {
        preview.value = await project.preview();
    } catch (error) {
        failure.value = errorMessage(error);
    }
};

/**
 * "Work on this with an agent": the page, in this window; `go` takes the reader there (this module sits below the
 * router). A page with no app behind it asks the app by link instead.
 */
const ask = (go: (path: string) => void): void => {
    if (host() === undefined) {
        askLocalApp(`sandbox`);
        return;
    }
    go(SANDBOX_SETUP_PATH);
};

/**
 * The page's press: a sandbox of the folder's own, with the folder under its name in /work (sandbox-contract's
 * `projectDirNameFor`). Nobody signed in is sent to sign in now, and the sandbox, and the folder's copy in it, follow
 * the sign-in by themselves, on the same page.
 */
const create = async (): Promise<void> => {
    const project = host();
    const asked = preview.value;
    if (project === undefined || asked?.kind !== `new` || creating.value) {
        return;
    }
    creating.value = true;
    failure.value = undefined;
    try {
        await project.create(projectDirNameFor(asked.name));
        if (!asked.signedIn) {
            await signInFor(project);
        }
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        creating.value = false;
    }
};

// Why the page's last press did nothing, said on the page.
const actionFailure = sandboxRef<string | undefined>(() => undefined);

const pressed = async (action: () => Promise<unknown>): Promise<void> => {
    actionFailure.value = undefined;
    try {
        await action();
    } catch (error) {
        actionFailure.value = errorMessage(error);
    }
};

/** The folder's sandbox, opened on the folder; the folder's own button says it is opening until it is up. */
const open = (): Promise<void> =>
    pressed(async () => {
        justReady.value = false;
        const opening = useSandboxOpening();
        opening.begin();
        try {
            await host()?.open();
        } finally {
            opening.settle();
        }
    });

function stopSigningIn(): void {
    clearTimeout(signingInUntil);
    signingIn.value = false;
}

// The app's sign-in, in the browser, said on the page from the press on.
async function signInFor(project: LocalProjectHost): Promise<void> {
    clearTimeout(signingInUntil);
    signingIn.value = true;
    signedInHere.value = true;
    signingInUntil = setTimeout(stopSigningIn, SIGNING_IN_FOR_MS);
    try {
        await project.act(`signIn`);
    } catch (error) {
        stopSigningIn();
        throw error;
    }
}

/** Sign in for the folder's sandbox, from the page. */
const signIn = (): Promise<void> =>
    pressed(async () => {
        const project = host();
        if (project !== undefined) {
            await signInFor(project);
        }
    });

/** The reader has seen the folder in: its tile can leave the rail. */
const seen = (): void => {
    if (setup.value?.state === `ready`) {
        justReady.value = false;
    }
};

export const useLocalProject = () => {
    watchSetup();
    return {
        preview,
        creating,
        failure,
        setup,
        view,
        inRail,
        badge,
        weigh,
        ask,
        create,
        open,
        signIn,
        signingIn,
        seen,
        pressed,
        actionFailure,
    };
};
