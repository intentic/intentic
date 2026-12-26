import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { LINK_HOST, type LocalFolderSetup, type LocalProjectPreview, type LocalSetupState } from "../app/environments/localHost";
import { wearFace } from "../app/environments/local";

/* "Work on this with an agent" in a folder's window: a sandbox of the folder's own under a name derived from the
   folder's, the sign-in a step of the same way, and a tile on the rail for as long as the folder is on its way. */

const flowOf = async () => (await freshImport<typeof import("./useLocalProject")>("./useLocalProject", import.meta.url)).useLocalProject();

const setupOf = (state: LocalSetupState, more: Partial<Omit<LocalFolderSetup, `state`>> = {}): LocalFolderSetup => ({
    ...state,
    name: `My-App`,
    status: undefined,
    heldBy: [],
    made: false,
    hasLog: false,
    startedAt: undefined,
    ...more,
});

const CREATING = setupOf({ state: `creating`, phase: `pulling-image`, step: `Download`, percent: 30, left: 120 });
const SIGNED_OUT = setupOf({ state: `signedOut` });
const COPYING = setupOf({ state: `copying` }, { status: `staging`, made: true });
const READY = setupOf({ state: `ready` }, { made: true });

const NEW: LocalProjectPreview = {
    kind: `new`,
    name: `My App`,
    path: `C:\\Users\\me\\My App`,
    files: 3,
    bytes: 355,
    more: false,
    large: false,
    cautions: [],
    signedIn: true,
    seconds: 169,
};

const FACE = { daemonUrl: `http://127.0.0.1:1`, token: `t`, id: `local-folder`, name: `My App`, path: `C:\\Users\\me\\My App` };

const setup = ref<LocalFolderSetup | undefined>(undefined);

const fakeProject = (answer: LocalProjectPreview) => {
    const app = {
        preview: jest.fn(async () => answer),
        create: jest.fn(async (_project: string): Promise<`started` | `opened`> => `started`),
        act: jest.fn(async (_action: string) => undefined),
        open: jest.fn(async () => undefined),
    };
    window.__INTENTIC_LOCAL_HOST__ = { ...LINK_HOST, native: true, project: { ...app, setup, detailsPath: `/device` } };
    return app;
};

const moves = async (next: LocalFolderSetup): Promise<void> => {
    setup.value = next;
    await nextTick();
};

beforeEach(() => {
    jest.useFakeTimers();
    setup.value = undefined;
    window.__INTENTIC_LOCAL__ = FACE;
});

afterEach(() => {
    jest.useRealTimers();
    unstubAllGlobals();
    delete window.__INTENTIC_LOCAL_HOST__;
    delete window.__INTENTIC_LOCAL__;
});

it(`asks the app by link where there is no app behind the page to answer`, async () => {
    const heard: string[] = [];
    stubGlobal(`location`, {
        set href(link: string) {
            heard.push(link);
        },
    });
    const go = jest.fn();
    (await flowOf()).ask(go);
    jest.advanceTimersByTime(1_000);
    expect(heard).toEqual([`intentic://local?do=sandbox`]);
    expect(go).not.toHaveBeenCalled();
});

it(`asks for a sandbox under a name made safe from the folder's own, and says why it could not`, async () => {
    const { create, act } = fakeProject(NEW);
    const flow = await flowOf();
    await flow.weigh();
    create.mockRejectedValueOnce(new Error(`This folder can't be used.`));
    await flow.create();
    expect([flow.failure.value, flow.creating.value]).toEqual([`This folder can't be used.`, false]);
    await flow.create();
    expect(flow.failure.value).toBeUndefined();
    expect(create).toHaveBeenLastCalledWith(`My-App`);
    expect(act).not.toHaveBeenCalled();
});

it(`asks for nothing for a folder that cannot have a sandbox, nor weighs again one on its way`, async () => {
    const { create, preview } = fakeProject({ kind: `refused`, refusal: { kind: `disk` } });
    const flow = await flowOf();
    await flow.weigh();
    await flow.create();
    expect(create).not.toHaveBeenCalled();
    setup.value = CREATING;
    await flow.weigh();
    expect(preview).toHaveBeenCalledTimes(1);
});

/* A reader who pressed "Sign in and work on this" was told to sign in again all through the browser's sign-in
   (2026-10-17). It is said to be under way until the app hears who signed in, or the sign-in runs out. */
it(`asks for the folder and the sign-in at one press, and waits for the browser to finish it`, async () => {
    const { create, act } = fakeProject({ ...NEW, signedIn: false });
    const flow = await flowOf();
    await flow.weigh();
    await flow.create();
    expect(create).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith(`signIn`);
    await moves(SIGNED_OUT);
    expect(flow.view.value?.actions).toEqual([`signInAgain`, `dismiss`]);
    jest.advanceTimersByTime(3 * 60_000);
    expect(flow.view.value?.actions).toEqual([`signIn`, `dismiss`]);
    await flow.signIn();
    expect(flow.signingIn.value).toBe(true);
    await moves(CREATING);
    expect(flow.signingIn.value).toBe(false);
    expect(flow.view.value?.steps.map((each) => each.state)).toEqual([`done`, `running`, `todo`]);
});

// Nobody is taken into the sandbox (2026-10-26): the reader keeps their screen, and the page offers the way in.
it(`keeps a tile on the rail while the folder is on its way, and once it is in until it is seen`, async () => {
    const { open } = fakeProject(NEW);
    const flow = await flowOf();
    expect([flow.inRail.value, flow.badge.value]).toEqual([false, undefined]);
    await moves(COPYING);
    expect(flow.inRail.value).toBe(true);
    await moves(READY);
    expect([flow.inRail.value, flow.badge.value?.mark, flow.view.value?.actions]).toEqual([true, `check`, [`open`]]);
    expect(open).not.toHaveBeenCalled();
    flow.seen();
    expect(flow.inRail.value).toBe(false);
});

// A window moves to another folder in place (folderSwitch.ts), a switch of the editor's sandbox: the folder arrived at
// started with the last one's failure on its page and its tile ticked as ready on the rail.
it(`says nothing of the folder it left about the folder it moved to`, async () => {
    const { act } = fakeProject(NEW);
    const flow = await flowOf();
    await moves(CREATING);
    act.mockRejectedValueOnce(new Error(`The machine agent didn't answer in time.`));
    await flow.pressed(() => act(`retry`));
    expect([flow.actionFailure.value, flow.inRail.value]).toEqual([`The machine agent didn't answer in time.`, true]);
    wearFace({ ...FACE, id: `other-folder`, name: `Notes`, path: `C:\\Users\\me\\Notes` });
    resetSandboxScope();
    await moves({ ...READY, name: `Notes` });
    expect([flow.actionFailure.value, flow.inRail.value]).toEqual([undefined, false]);
});

// "Open this folder's sandbox" (folderSandbox.ts): seen at once on the press, moved on or put to rest by the app's word,
// and let go at a deadline so an app that never answers cannot hold the button for good.
it(`says a sandbox is opening from the press until the app says it is up, or a deadline`, async () => {
    const { useSandboxOpening } = await freshImport<typeof import("./folderSandbox")>("./folderSandbox", import.meta.url);
    const { stage, begin } = useSandboxOpening();
    const say = (said: string): boolean => window.dispatchEvent(new CustomEvent(`intentic:sandbox-opening`, { detail: { stage: said } }));
    begin();
    expect(stage.value).toBe(`opening`);
    say(`shown`);
    expect(stage.value).toBeUndefined();
    begin();
    jest.advanceTimersByTime(14_999);
    expect(stage.value).toBe(`opening`);
    say(`starting`);
    jest.advanceTimersByTime(119_999);
    expect(stage.value).toBe(`starting`);
    jest.advanceTimersByTime(1);
    expect(stage.value).toBeUndefined();
});
