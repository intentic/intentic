// jsdom: what was found is kept in the browser's storage between setup's navigations.
import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { foundAfterSetup, foundToOffer, landingAfterSetup, noteFound } from "./foundOnComputer";

/* `?found=`: the AI tools the desktop app found signed in on this computer, carried from setup to Sandbox ▸ Models. */

const HOUR = 3_600_000;
const forSetup = (found: string) => noteFound({ path: `/home`, query: { add: `sandbox`, found } });

beforeEach(() => {
    jest.useFakeTimers({ now: 1_000 });
    sessionStorage.clear();
    localStorage.clear();
});
afterEach(() => void jest.useRealTimers());

test("a new sandbox lands inside itself: on Sandbox ▸ Models with what was found, else its board; with none, Home", () => {
    const models = page.sandboxSettings(`models`, { query: { found: `claude,codex` } });
    expect(landingAfterSetup(`box-1`, [`claude`, `codex`])).toBe(insidePath(`box-1`, models));
    expect(landingAfterSetup(`box-1`, [])).toBe(insidePath(`box-1`, page.agents()));
    activeSandboxId.value = `box-1`;
    expect(landingAfterSetup(undefined, [`claude`, `codex`])).toBe(insidePath(`box-1`, models));
    expect(landingAfterSetup(undefined, [])).toBe(`/home`);
});

test("the list survives the sign-in detour, and is taken once: the next setup in this tab is not steered by it", () => {
    forSetup(`claude,codex`);
    // Back from the browser's sign-in at Home with no query: the kept list answers.
    expect(foundAfterSetup(undefined)).toEqual([`claude`, `codex`]);
    expect(foundAfterSetup(undefined)).toEqual([]);
    // The address wins over the kept list, which is dropped either way.
    forSetup(`gemini`);
    expect(foundAfterSetup(`cursor`)).toEqual([`cursor`]);
    expect(foundAfterSetup(undefined)).toEqual([]);
});

test("only the new sandbox's address is kept for the landing, an older app's /setup included", () => {
    noteFound({ path: `/sandbox/models`, query: { found: `claude` } });
    noteFound({ path: `/home`, query: { found: `claude` } });
    expect(foundAfterSetup(undefined)).toEqual([]);
    noteFound({ path: `/setup`, query: { found: `gemini` } });
    noteFound({ path: `/setup`, query: {} });
    expect(foundAfterSetup(undefined)).toEqual([`gemini`]);
});

test("any address naming tools is remembered as Connect's offer, which its own address wins over", () => {
    noteFound({ path: `/`, query: { sandbox: `sbx_1`, project: `api`, found: `claude,codex` } });
    noteFound({ path: `/sandbox/models`, query: {} });
    // Read, never taken: Connect may be opened again from the chat.
    expect([foundToOffer(undefined), foundToOffer(undefined), foundToOffer(`gemini`)]).toEqual([
        [`claude`, `codex`],
        [`claude`, `codex`],
        [`gemini`],
    ]);
});

test("the landing's list lasts an hour and the offer a week, and neither outlives a shape that no longer reads", () => {
    const [soon, later] = [1_000 + HOUR, 1_000 + 7 * 24 * HOUR];
    forSetup(`claude`);
    jest.setSystemTime(soon);
    expect(foundAfterSetup(undefined)).toEqual([`claude`]);
    jest.setSystemTime(1_000);
    forSetup(`claude`);
    jest.setSystemTime(soon + 1);
    expect(foundAfterSetup(undefined)).toEqual([]);
    jest.setSystemTime(later);
    expect(foundToOffer(undefined)).toEqual([`claude`]);
    jest.setSystemTime(later + 1);
    expect(foundToOffer(undefined)).toEqual([]);
    for (const area of [localStorage, sessionStorage]) {
        for (const key of [`intentic.foundOnComputer`, `intentic.foundOnComputer.offer`]) {
            area.setItem(key, `{"found":"claude"}`);
        }
    }
    expect([foundAfterSetup(undefined), foundToOffer(undefined)]).toEqual([[], []]);
});
