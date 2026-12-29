import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { registerDesktopCatalog } from "../../i18n";
import { stubMediaQueries } from "../../mediaQueries.testing";
import type { BrowserKept } from "./browserBackup";

stubMediaQueries();

// The browser's backup as System settings holds it, against Tauri's own IPC mock.

await registerDesktopCatalog();
const { osQuestion } = await import("./system");

const load = () => freshImport<typeof import("./browserBackup")>("./browserBackup", import.meta.url);

const KEPT: BrowserKept = { at: 1, drive: null, before: false, key: false, drives: [{ device: `/dev/sda1`, name: `STICK` }] };

let asked: Record<string, unknown>[] = [];
let refuses: string | undefined;

beforeEach(() => {
    asked = [];
    refuses = undefined;
    mockIPC((command, args) => {
        if (command !== `os_browser_backup`) {
            return undefined;
        }
        // SAFETY: the one command this store invokes passes what it asks under this name.
        const { asks } = args as { asks: Record<string, unknown> };
        asked.push(asks);
        if (asks[`asks`] === `kept`) {
            return KEPT;
        }
        if (refuses !== undefined) {
            throw refuses;
        }
        return asks[`asks`] === `found` ? [{ path: `/a`, from: `ThinkPad X1`, at: 1, drive: null }] : null;
    });
});
afterEach(() => clearMocks());

it(`makes one on the drive picked, named by the clock here, and reads again when the last was`, async () => {
    const store = await load();
    await store.backUpBrowser(`/dev/sda1`);
    expect(asked.map((asks) => asks[`asks`])).toEqual([`backUp`, `kept`]);
    expect(asked[0]?.[`drive`]).toBe(`/dev/sda1`);
    expect(asked[0]?.[`when`]).toMatch(/^\d{4}-\d\d-\d\d \d\d\.\d\d$/);
    expect(store.browserMade.value).toBe(true);
    expect(store.browserKept.value).toEqual(KEPT);
    expect(store.browserDoing.value).toBeUndefined();
});

it(`says why one did not work, where there is a sentence for it`, async () => {
    const store = await load();
    refuses = `full`;
    await store.backUpBrowser();
    expect(store.browserFailed.value).toEqual({ verb: `backUp`, why: `full` });
    expect(store.browserMade.value).toBe(false);
    refuses = `error 5`;
    await store.backUpBrowser();
    expect(store.browserFailed.value).toEqual({ verb: `backUp`, why: undefined });
});

it(`brings nothing back before its reader said yes`, async () => {
    const store = await load();
    await store.findBrowserBackups();
    const [backup] = store.browserBackups.value ?? [];
    expect(backup?.from).toBe(`ThinkPad X1`);
    if (backup === undefined) {
        return;
    }
    const answered = async (yes: boolean): Promise<void> => {
        const restoring = store.restoreBrowser(backup);
        osQuestion.value?.answer(yes);
        await restoring;
    };
    asked = [];
    await answered(false);
    expect(asked).toEqual([]);
    await answered(true);
    expect(asked[0]).toEqual({ asks: `restore`, path: `/a` });
});
