import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { clearProcess, processOf, reportProcess } from "./processes";

afterEach(() => clearMocks());

it(`sends a run to the app's list when it is news, not again for the same words, and clears it once`, async () => {
    const calls: string[] = [];
    mockIPC((command) => {
        calls.push(command);
        return null;
    });
    const running = { ...processOf(`recreate`, `shop`, `running`), subject: `shop` };
    reportProcess(running);
    reportProcess({ ...running, at: 5 });
    reportProcess({ ...running, state: `done` });
    clearProcess(running.id);
    clearProcess(running.id);
    await new Promise((resolve) => setTimeout(resolve));
    expect(calls).toEqual([`process_report`, `process_report`, `process_clear`]);
});
