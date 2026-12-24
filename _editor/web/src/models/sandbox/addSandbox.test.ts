import "@intentic/testing/dom";
import { LINK_HOST } from "../../app/environments/localHost";
import {
    ADD_SANDBOX_HOME_PATH,
    addSandboxAsked,
    addSandboxGeneration,
    addSandboxKept,
    addsOnHome,
    askAddSandbox,
    closeAddSandbox,
    endAddSandbox,
    keepAddSandbox,
    closeNewSandbox,
    homeAskPath,
    newSandboxAsked,
    newSandboxLink,
    requestAddSandbox,
    setAddSandboxWarmer,
    warmAddSandbox,
} from "./addSandbox";

afterEach(() => {
    closeAddSandbox();
    closeNewSandbox();
});

it(`asks a signed-out reader to sign in and return to the same ask on home`, () => {
    const navigate = jest.fn();

    requestAddSandbox(false, true, navigate);

    expect(ADD_SANDBOX_HOME_PATH).toBe(`/home?add=sandbox`);
    expect(navigate).toHaveBeenCalledWith({ path: `/login`, query: { returnTo: `/home?add=sandbox` } });
    expect(addSandboxAsked.value).toBe(false);
    expect(newSandboxAsked.value).toBe(false);
});

// Signed out on the way to a cloud sandbox, the sign-in used to come back to the bare ask, which had forgotten it.
it(`keeps everything Home's ask named for the sign-in to come back to, and nothing else`, () => {
    expect(homeAskPath({ add: `sandbox`, machine: `hosted`, tier: `standard`, utm_source: `site` })).toBe(`/home?add=sandbox&machine=hosted&tier=standard`);
    expect(homeAskPath({ add: `sandbox`, finish: `sbx_7`, found: `claude,codex` })).toBe(`/home?add=sandbox&finish=sbx_7&found=claude%2Ccodex`);
    expect(homeAskPath({ add: `sandbox`, finish: `sbx_7`, again: `1` })).toBe(`/home?add=sandbox&finish=sbx_7&again=1`);
    // Dropped, a machine just paid for was offered its payment again.
    expect(homeAskPath({ add: `sandbox`, machine: `hosted`, tier: `standard`, plan: `welcome` })).toBe(`/home?add=sandbox&machine=hosted&tier=standard&plan=welcome`);
    expect(homeAskPath({ add: `sandbox`, machine: [`hosted`, `mine`] })).toBe(ADD_SANDBOX_HOME_PATH);
});

// The press used to take the reader to Home first, swapping the sandbox they were in for Home's view (2026-12-09).
it(`opens Home's dialog in place for a desktop reader, taking them nowhere`, () => {
    const navigate = jest.fn();

    requestAddSandbox(true, true, navigate);

    expect(navigate).not.toHaveBeenCalled();
    expect(newSandboxAsked.value).toBe(true);
    expect(addSandboxAsked.value).toBe(false);
});

it(`opens the dialog in place where there is no Home to make it on`, () => {
    const navigate = jest.fn();

    requestAddSandbox(true, false, navigate);

    expect(addSandboxAsked.value).toBe(true);
    expect(newSandboxAsked.value).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
});

it(`adds on Home on a desktop for anyone with a Home, and in the dialog on a phone or for a box's guest`, () => {
    expect(addsOnHome({ mobile: false, isGuest: false, homeOnly: false })).toBe(true);
    expect(addsOnHome({ mobile: false, isGuest: true, homeOnly: true })).toBe(true);
    expect(addsOnHome({ mobile: false, isGuest: true, homeOnly: false })).toBe(false);
    expect(addsOnHome({ mobile: true, isGuest: false, homeOnly: false })).toBe(false);
});

// The dialog's chunk is fetched before the press, so landing on Home finds it loaded rather than seconds later.
it(`warms the add's chunk through the shell's fetch, and a failed warm stays quiet`, async () => {
    warmAddSandbox();
    const load = jest.fn(() => Promise.reject(new Error(`offline`)));
    setAddSandboxWarmer(load);

    warmAddSandbox();
    await Promise.resolve();

    expect(load).toHaveBeenCalledTimes(1);
});

describe(`a link to a new sandbox`, () => {
    afterEach(() => {
        delete window.__INTENTIC_LOCAL__;
        delete window.__INTENTIC_LOCAL_HOST__;
    });

    it(`asks Home in the workspace, with the machine when one is picked`, () => {
        expect([newSandboxLink(), newSandboxLink(`hosted`)]).toEqual([`/home?add=sandbox`, { path: `/home`, query: { add: `sandbox`, machine: `hosted` } }]);
    });

    // This computer's window has no Home: a link there fell through to Files (2026-10-27, Billing's "Start a hosted sandbox").
    it(`stays in This computer's window, on its own new-sandbox page`, () => {
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:47148`, token: `t`, id: `f1`, name: `Taxes`, path: `/home/ada/Taxes` };
        window.__INTENTIC_LOCAL_HOST__ = {
            ...LINK_HOST,
            newSandbox: { offers: () => Promise.resolve({ here: true, hosted: true }), create: () => Promise.resolve({ sandboxId: `sbx` }) },
        };
        expect([newSandboxLink(), newSandboxLink(`hosted`)]).toEqual([`/sandbox-new`, { path: `/sandbox-new`, query: { on: `hosted` } }]);
    });
});

// The dialog closed mid-run on a phone: the shell still holds its run (WorkspaceShell.vue mounts it while asked or kept),
// so opening it again shows the run, and only the run's end lets the next ask start a fresh one.
it(`keeps the dialog's run past its close, until the run ends`, () => {
    askAddSandbox();
    keepAddSandbox();
    closeAddSandbox();
    expect({ asked: addSandboxAsked.value, kept: addSandboxKept.value }).toEqual({ asked: false, kept: true });
    const run = addSandboxGeneration.value;
    askAddSandbox();
    expect(addSandboxGeneration.value).toBe(run);
    endAddSandbox();
    expect({ kept: addSandboxKept.value, fresh: addSandboxGeneration.value === run + 1 }).toEqual({ kept: false, fresh: true });
});
