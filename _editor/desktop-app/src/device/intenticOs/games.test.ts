import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import type { IntenticOsGames, IntenticOsGamesChange } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "./golden.testing";

// A change shows at once, the last of several says what is true, and what ic refused goes back. The app is Tauri's own IPC
// mock.

const before = example(GOLDEN.gamesStatus, 0);

let sent: IntenticOsGamesChange[] = [];
let answers: ((value: IntenticOsGames) => void)[] = [];
let refuse = false;

beforeEach(() => {
    sent = [];
    answers = [];
    refuse = false;
    mockIPC((command, args) => {
        if (command === `os_games_status`) {
            return before;
        }
        // SAFETY: the one other command, which sends its change by name.
        sent.push((args as { change: IntenticOsGamesChange }).change);
        if (refuse) {
            throw new Error(`the settings could not be kept`);
        }
        return new Promise<IntenticOsGames>((resolve) => answers.push(resolve));
    });
});
afterEach(() => clearMocks());

const load = async () => {
    const games = await freshImport<typeof import("./games")>("./games", import.meta.url);
    await games.loadGames();
    return games;
};

it(`shows a change at once, only on the screen it is about, and keeps the last of two`, async () => {
    const { games, setGames } = await load();
    const first = setGames({ first: `front` });
    const second = setGames({ screen: `DP-1`, tearing: true });
    expect(games.value?.first).toBe(`front`);
    expect(games.value?.screens.map((screen) => screen.tearing)).toEqual([true, false]);
    await waitFor(() => expect(sent).toEqual([{ first: `front` }, { screen: `DP-1`, tearing: true }]));
    const half: IntenticOsGames = { ...before, first: `front` };
    answers[0]?.(half);
    await first;
    // The first answer is from before the second change.
    expect(games.value?.screens[0]?.tearing).toBe(true);
    answers[1]?.({ ...half, screens: half.screens.map((screen, at) => ({ ...screen, tearing: at === 0 })) });
    await second;
    expect(games.value?.first).toBe(`front`);
    expect(games.value?.screens[0]?.tearing).toBe(true);
});

it(`puts back what was refused, and says why`, async () => {
    const { games, gamesError, setGames } = await load();
    refuse = true;
    await setGames({ fullPower: false });
    expect(gamesError.value).toContain(`the settings could not be kept`);
    expect(games.value).toEqual(before);
});
