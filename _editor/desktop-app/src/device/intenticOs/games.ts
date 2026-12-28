import type { IntenticOsGames, IntenticOsGamesChange } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import { ref } from "vue";
import { osGamesSet, osGamesStatus } from "../../osSettings";
import { readInto } from "./reading";

// WHAT A GAME IN FRONT GETS (src-tauri/src/os_settings/games.rs runs `ic os games`), in System settings: a section of its
// own (../../systemSettings/GamesPane.vue), and what a screen does in a game among the screens (DisplaysPane.vue). A change
// shows at once.

export const games = ref<IntenticOsGames | undefined>(undefined);
export const gamesError = ref<string | undefined>(undefined);

/** All of it once a change lands. Pure. */
const gamesAfter = (now: IntenticOsGames, change: IntenticOsGamesChange): IntenticOsGames => ({
    ...now,
    first: change.first ?? now.first,
    relaxSplitLocks: change.relaxSplitLocks ?? now.relaxSplitLocks,
    stopHung: change.stopHung ?? now.stopHung,
    hdmiAwake: change.hdmiAwake ?? now.hdmiAwake,
    fastBluetooth: change.fastBluetooth ?? now.fastBluetooth,
    disableErtm: change.disableErtm ?? now.disableErtm,
    fullPower: { ...now.fullPower, on: change.fullPower ?? now.fullPower.on },
    nvidiaBoost: { ...now.nvidiaBoost, on: change.nvidiaBoost ?? now.nvidiaBoost.on },
    screens: now.screens.map((screen) =>
        screen.name === change.screen
            ? {
                  ...screen,
                  adaptiveSync: { ...screen.adaptiveSync, on: change.adaptiveSync ?? screen.adaptiveSync.on },
                  tearing: change.tearing ?? screen.tearing,
              }
            : screen,
    ),
});

let sending = 0;

/** Not while a change is on its way, which the read would undo on screen. */
export const loadGames = async (): Promise<void> => {
    if (sending === 0) {
        await readInto(`games`, osGamesStatus, games, gamesError);
    }
};

export const setGames = async (change: IntenticOsGamesChange): Promise<void> => {
    if (games.value === undefined) {
        return;
    }
    games.value = gamesAfter(games.value, change);
    sending += 1;
    gamesError.value = undefined;
    let after: IntenticOsGames | null = null;
    try {
        after = await osGamesSet(change);
    } catch (error) {
        gamesError.value = String(error);
    } finally {
        sending -= 1;
    }
    // A later change is on its way: its own answer says what is true.
    if (sending > 0) {
        return;
    }
    if (after === null) {
        await readInto(`games`, osGamesStatus, games);
    } else {
        games.value = after;
    }
};
