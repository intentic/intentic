import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { createLogger } from "../../../logger.js";

const sdk = { login: jest.fn() };
jest.doMock("../cursor-sdk.js", () => ({ ensureCursorSdk: async () => ({ Cursor: { auth: { login: sdk.login } } }) }));

const { cursorLoginStatus, fileCursorStore, startCursorLogin } = await import("./cursor-credentials.js");

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

beforeEach(() => {
    sdk.login.mockImplementation(async (options: { onLoginUrl: (url: string) => void }) => {
        options.onLoginUrl("https://cursor.com/loginDeepControl?challenge=test");
        return { apiKey: "cursor-key", email: "dev@example.com", apiKeyExpiresAtMs: Date.now() + 60_000 };
    });
});

test("a completed login stores the account and makes its runtime pack durable", async () => {
    const store = fileCursorStore(mkdtempSync(join(tmpdir(), "cursor-login-")), logger);
    const connected = jest.fn(async () => {});

    const started = await startCursorLogin({ store, keyName: "intentic sandbox (test)", connected });

    expect(started.url).toContain("cursor.com/loginDeepControl");
    // The write lands on disk in the background; a loaded CI runner can take longer than the default second for it.
    await waitFor(() => expect(connected).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(await store.credentials()).toMatchObject([{ id: started.handshake, apiKey: "cursor-key", email: "dev@example.com" }]);
    // The card asks the attempt, not the list, and is told who signed in; never with the key.
    expect(cursorLoginStatus(started.handshake)).toMatchObject({ status: "ok", account: { label: "dev@example.com" } });
    expect(JSON.stringify(cursorLoginStatus(started.handshake))).not.toContain("cursor-key");
});

// The card waited out the whole eighteen minutes on a sign-in Cursor had already turned away, its reason only in the log.
test("a sign-in Cursor turns away after its page was shown says why", async () => {
    let turnAway: (error: Error) => void = () => {};
    sdk.login.mockImplementation((options: { onLoginUrl: (url: string) => void }) => {
        options.onLoginUrl("https://cursor.com/loginDeepControl?challenge=test");
        return new Promise((_resolve, reject) => {
            turnAway = reject;
        });
    });
    const store = fileCursorStore(mkdtempSync(join(tmpdir(), "cursor-login-")), logger);
    const started = await startCursorLogin({ store, keyName: "intentic sandbox (test)", connected: async () => {} });
    expect(cursorLoginStatus(started.handshake)).toEqual({ status: "wait" });

    turnAway(new Error("API keys are disabled for this team."));
    await waitFor(() => expect(cursorLoginStatus(started.handshake)).toEqual({ status: "error", error: "API keys are disabled for this team." }));
    expect(await store.credentials()).toEqual([]);
});

test("a sign-in that never gets its page fails with Cursor's reason", async () => {
    sdk.login.mockImplementation(async () => {
        throw new Error("getaddrinfo ENOTFOUND api2.cursor.sh");
    });
    const store = fileCursorStore(mkdtempSync(join(tmpdir(), "cursor-login-")), logger);
    await expect(startCursorLogin({ store, keyName: "intentic sandbox (test)", connected: async () => {} })).rejects.toThrow("ENOTFOUND api2.cursor.sh");
});
