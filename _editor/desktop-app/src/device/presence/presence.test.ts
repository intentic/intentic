import "@intentic/testing/dom";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { followPresence, presence } from "./presence";

// What This computer's rail draws of the sandboxes: read once as the window opens, and every change the app says after.

afterEach(() => clearMocks());

it(`keeps a change heard while the first read is still out, which is older news`, async () => {
    const read = Promise.withResolvers<unknown>();
    mockIPC((command) => (command === `local_presence` ? read.promise : null), { shouldMockEvents: true });

    const following = followPresence();
    // The listener is up before the read is asked for.
    await new Promise((resolve) => setImmediate(resolve));
    await emit(`desktop://presence`, [{ id: `a`, presence: `asleep` }]);
    read.resolve([{ id: `a`, presence: `awake` }]);
    await following;
    expect(presence.value).toEqual([{ id: `a`, presence: `asleep` }]);

    await emit(`desktop://presence`, [{ id: `a`, presence: `working`, working: 1 }]);
    expect(presence.value).toEqual([{ id: `a`, presence: `working`, working: 1 }]);
});
