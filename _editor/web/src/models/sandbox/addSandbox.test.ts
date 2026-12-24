import "@intentic/testing/dom";
import { ADD_SANDBOX_HOME_PATH, addSandboxAsked, addSandboxGeneration, addSandboxKept, askAddSandbox, closeAddSandbox, endAddSandbox, keepAddSandbox, closeNewSandbox, homeAskPath, newSandboxAsked, requestAddSandbox } from "./addSandbox";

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
