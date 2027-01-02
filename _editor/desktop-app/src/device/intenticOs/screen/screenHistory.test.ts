import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { keepScreenHistory, loadScreenHistory, screenHistory, screenHistoryError } from "./screenHistory";

// The switch for the last five minutes of the screen: it shows what the system keeps, never what was only asked for.

const answers = (on: boolean, refusal?: string): void =>
    mockIPC((command) => {
        if (command === `os_screen_history_set` && refusal !== undefined) {
            throw refusal;
        }
        return command === `os_screen_history` ? on : null;
    });

afterEach(() => clearMocks());

it(`stands where the person put it, and goes back with the reason where the system refused`, async () => {
    answers(false);
    await loadScreenHistory();
    expect(screenHistory.value).toBe(false);

    await keepScreenHistory(true);
    expect([screenHistory.value, screenHistoryError.value]).toEqual([true, undefined]);

    answers(true, `no room`);
    const turning = keepScreenHistory(false);
    expect(screenHistory.value).toBe(false);
    await turning;
    expect([screenHistory.value, screenHistoryError.value]).toEqual([true, `no room`]);
});
