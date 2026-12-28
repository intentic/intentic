import { freshImport } from "@intentic/testing/bun";
import type { DeviceSandboxGroup } from "@intentic/ui";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();

afterEach(() => clearMocks());

// System settings on Intentic OS has no system dialog to ask in, so it asks in its own window. No catalog is registered.
it.each([
    [`remove`, true, true],
    [`remove`, false, true],
    [`rollback`, true, false],
] as const)(`asks before %s in the window's own words, and does it only once agreed (%p)`, async (verb, agreed, destructive) => {
    const done: string[] = [];
    mockIPC((command) => {
        done.push(command);
        return null;
    });
    const sandboxes = await freshImport<typeof import("./sandboxes")>("./sandboxes", import.meta.url);
    const asked: boolean[] = [];
    sandboxes.askWith((question) => {
        asked.push(question.destructive);
        return Promise.resolve(agreed);
    });
    // SAFETY: a verb reads a row's title and the name docker has it under, and nothing else of it.
    await sandboxes.act({ title: `Web`, sandbox: { slug: `web` } } as unknown as DeviceSandboxGroup, verb);
    const change = verb === `remove` ? `sandbox_remove` : `sandbox_recreate`;
    expect([asked, done.includes(change), done.includes(`plugin:dialog|message`)]).toEqual([[destructive], agreed, false]);
});
