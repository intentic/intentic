import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../../logger.js";
import { cursorReadiness } from "../cursor-readiness.js";
import { fileCursorStore, liveCursorAccounts, toAccount } from "./cursor-credentials.js";

const DAY = 24 * 60 * 60_000;
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const newDir = () => mkdtempSync(join(tmpdir(), "cursor-store-"));

// Clock pinned: assertions are about a key's remaining life, not wall-clock time.
const NOW = 1_800_000_000_000;
beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
});
afterEach(() => {
    jest.useRealTimers();
});

// How the files themselves are read (a corrupt one, an unreadable one, their order) is account-files' own suite.
test("the stored file is owner-only, because the key in it is the whole credential, and the account list never names it", async () => {
    const dir = newDir();
    const store = fileCursorStore(dir, logger);
    await store.write({ id: "a1", email: "dev@example.com", apiKey: "key-1", connectedAt: NOW });
    expect(statSync(join(dir, "a1.json")).mode & 0o777).toBe(0o600);
    expect((await store.credentials())[0]?.apiKey).toBe("key-1");
    expect(await store.list()).toEqual([{ id: "a1", label: "dev@example.com", email: "dev@example.com", connectedAt: NOW }]);
});

test("an expiring key warns; only a dead one asks for a reconnect", () => {
    const row = (left: number) => toAccount({ id: "a", label: " Work ", apiKey: "k", apiKeyExpiresAtMs: NOW + left, connectedAt: NOW });
    expect(row(30 * DAY)).toEqual({ id: "a", label: "Work", connectedAt: NOW });
    expect(row(2 * DAY)).toEqual({ id: "a", label: "Work", connectedAt: NOW, detail: expect.stringContaining("under 2 days") });
    expect(row(-1)).toMatchObject({ needsReauth: true, detail: expect.stringContaining("has expired") });
});

// Three states look alike from outside; only the first is fixed by connecting an account, which is what its code opens.
test("an expired key is never offered to a turn, and a sandbox with nothing better asks for the sign-in again", async () => {
    const store = fileCursorStore(newDir(), logger);
    expect(await cursorReadiness(store)).toMatchObject({ ok: false, code: "subscription-required" });
    await store.write({ id: "dead", apiKey: "k", apiKeyExpiresAtMs: NOW - 1, connectedAt: NOW });
    expect(await cursorReadiness(store)).toEqual({ ok: false, detail: expect.stringContaining("expired") });
    await store.write({ id: "live", apiKey: "k", apiKeyExpiresAtMs: NOW + DAY, connectedAt: NOW + 1 });
    await store.write({ id: "forever", apiKey: "k", connectedAt: NOW + 2 });
    expect((await liveCursorAccounts(store)).map(({ id }) => id)).toEqual(["live", "forever"]);
    expect(await cursorReadiness(store)).toEqual({ ok: true });
});
