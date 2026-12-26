import type { LocalFolderSetup, LocalProjectPreview, LocalSetupState } from "../../app/environments/localHost";
import { folderButtonOf, type SetupPress, setupBadgeOf, setupViewOf } from "./setupView";

const setupAt = (state: LocalSetupState, more: Partial<Omit<LocalFolderSetup, `state`>> = {}): LocalFolderSetup => ({
    ...state,
    name: `shop`,
    status: undefined,
    heldBy: [],
    made: false,
    hasLog: false,
    startedAt: undefined,
    ...more,
});

const NEW: LocalProjectPreview = {
    kind: `new`,
    name: `shop`,
    path: `C:\\code\\shop`,
    files: 3,
    bytes: 355,
    more: false,
    large: false,
    cautions: [],
    signedIn: true,
    seconds: 169,
};

const viewOf = (setup: LocalFolderSetup | undefined, preview?: LocalProjectPreview, signingIn = false) =>
    setupViewOf({ setup, preview, name: `shop`, path: `C:\\code\\shop`, signingIn });

const stepsOf = (view: ReturnType<typeof viewOf>): string => (view?.steps ?? []).map((step) => `${step.key}:${step.state}`).join(` `);

// Before the press: what the page asks, or why there is nothing to press.
it.each<[string, LocalProjectPreview | undefined, string | undefined, SetupPress[], string]>([
    [`the app still weighing the folder`, undefined, undefined, [], ``],
    [`a folder with its sandbox already`, { kind: `existing` }, `ready`, [`open`], ``],
    [`a new folder`, NEW, `asking`, [`create`], `sandbox:todo copy:todo`],
    [`a new folder with nobody signed in`, { ...NEW, signedIn: false }, `asking`, [`signInCreate`], `signIn:current sandbox:todo copy:todo`],
    [`a folder that cannot have one`, { kind: `refused`, refusal: { kind: `disk` } }, `failed`, [], ``],
    [`a document on its own`, { kind: `document` }, `failed`, [], ``],
])(`asks for %s`, (_case, preview, tone, actions, steps) => {
    const view = viewOf(undefined, preview);
    expect([view?.tone, view?.actions ?? [], stepsOf(view)]).toEqual([tone, actions, steps]);
    expect(setupBadgeOf(view, undefined)).toBeUndefined();
});

const MADE = { made: true };
const CREATING: LocalSetupState = { state: `creating`, phase: `starting-sandbox`, step: `starting sandbox`, percent: 42, left: 90 };

/* Every state of a folder on its way: what the reader can press on its page, which step it is at, and whether the
   folder's button in Files says it is busy by itself (true) or needs them (false). */
it.each<[string, LocalFolderSetup, string, SetupPress[], string, boolean]>([
    [`signed out`, setupAt({ state: `signedOut` }), `asking`, [`signIn`, `dismiss`], `signIn:current sandbox:todo copy:todo`, false],
    [`just signed in`, setupAt({ state: `signedIn` }), `working`, [], `signIn:done sandbox:running copy:todo`, true],
    [`queued`, setupAt({ state: `queued`, behind: undefined }), `working`, [], `sandbox:running copy:todo`, true],
    [`behind another folder`, setupAt({ state: `queued`, behind: `notes` }), `working`, [`dismiss`], `sandbox:running copy:todo`, true],
    [
        `Docker stopped`,
        setupAt({ state: `needsDocker`, reason: `notRunning` }),
        `waiting`,
        [`startDocker`, `details`],
        `sandbox:attention copy:todo`,
        false,
    ],
    [`no Docker`, setupAt({ state: `needsDocker`, reason: `notInstalled` }), `waiting`, [`details`, `dismiss`], `sandbox:attention copy:todo`, false],
    [
        `this PC's own setup`,
        setupAt({ state: `waiting`, for: `consent`, needs: [] }),
        `waiting`,
        [`details`, `dismiss`],
        `sandbox:attention copy:todo`,
        false,
    ],
    [
        `a yes to give here`,
        setupAt({ state: `waiting`, for: `consent`, needs: [`WSL`] }),
        `waiting`,
        [`consent`, `dismiss`],
        `sandbox:attention copy:todo`,
        false,
    ],
    [`a restart`, setupAt({ state: `waiting`, for: `restart`, needs: [] }), `waiting`, [`restart`, `dismiss`], `sandbox:attention copy:todo`, false],
    [`being made`, setupAt(CREATING), `working`, [], `sandbox:running copy:todo`, true],
    [`copying`, setupAt({ state: `copying` }, MADE), `working`, [], `sandbox:done copy:running`, true],
    [
        `a paused copy`,
        setupAt({ state: `copying` }, { made: true, status: `paused`, heldBy: [`low-disk`] }),
        `waiting`,
        [`open`],
        `sandbox:done copy:attention`,
        false,
    ],
    [
        `in, its workspace still loading`,
        setupAt({ state: `copying` }, { made: true, status: `opening` }),
        `working`,
        [],
        `sandbox:done copy:running`,
        true,
    ],
    [`failed`, setupAt({ state: `failed`, reason: `no` }), `failed`, [`retry`, `dismiss`], `sandbox:failed copy:todo`, false],
    [
        `failed, with a log`,
        setupAt({ state: `failed`, reason: `no` }, { hasLog: true }),
        `failed`,
        [`retry`, `log`, `dismiss`],
        `sandbox:failed copy:todo`,
        false,
    ],
    [`made, never syncing`, setupAt({ state: `failed`, reason: `no` }, MADE), `failed`, [`open`, `dismiss`], `sandbox:done copy:failed`, false],
])(`follows a folder that is %s`, (_case, setup, tone, actions, steps, busy) => {
    const view = viewOf(setup, NEW);
    expect([view?.tone, view?.actions, stepsOf(view)]).toEqual([tone, actions, steps]);
    expect(view?.carriesOn).toBe(tone === `working`);
    expect(folderButtonOf({ hasSandbox: false, setup })).toMatchObject({ press: `view`, busy });
});

// The reader was in the browser signing in, and the page kept asking them to sign in (2026-10-17).
it(`says the sign-in is under way while the browser has it`, () => {
    const setup = setupAt({ state: `signedOut` });
    const view = viewOf(setup, undefined, true);
    expect([view?.tone, view?.actions, stepsOf(view)]).toEqual([`working`, [`signInAgain`, `dismiss`], `signIn:running sandbox:todo copy:todo`]);
    expect(folderButtonOf({ hasSandbox: false, setup, signingIn: true })).toMatchObject({ press: `view`, busy: true });
});

it(`marks the rail tile by how it goes, and by what is measured`, () => {
    const badgeAt = (setup: LocalFolderSetup) => setupBadgeOf(viewOf(setup), setup);
    expect(badgeAt(setupAt(CREATING))).toEqual({ running: `42%` });
    // Files crossing with nothing counting them (an agent older than the counts): what it does, not a figure.
    expect(badgeAt(setupAt({ state: `copying` }, { made: true, status: `staging-beta` }))).toEqual({ running: `Copying files` });
    expect(badgeAt(setupAt({ state: `signedOut` }))).toMatchObject({ tone: `warning` });
    expect(badgeAt(setupAt({ state: `failed`, reason: `no` }))).toMatchObject({ tone: `danger` });
    expect(badgeAt(setupAt({ state: `ready` }, MADE))).toMatchObject({ mark: `check` });
});

// Never a second sandbox for files another account's already syncs, unless the folder has this account's own.
it(`asks, opens or switches account from the folder's button`, () => {
    const pressOf = (facts: Omit<Parameters<typeof folderButtonOf>[0], `setup`>, setup?: LocalFolderSetup) =>
        folderButtonOf({ setup, ...facts }).press;
    const otherAccount = { owner: `ada@work.example` };
    expect(pressOf({ hasSandbox: false })).toBe(`ask`);
    expect(pressOf({ hasSandbox: true })).toBe(`open`);
    expect(pressOf({ hasSandbox: false }, setupAt({ state: `ready` }, MADE))).toBe(`open`);
    expect(pressOf({ hasSandbox: false, otherAccount })).toBe(`switch`);
    expect(pressOf({ hasSandbox: true, otherAccount })).toBe(`open`);
});
