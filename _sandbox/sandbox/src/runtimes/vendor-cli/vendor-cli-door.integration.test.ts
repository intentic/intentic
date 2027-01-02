import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LoginStatus } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import { createLogger } from "../../logger.js";
import { testConfig } from "../../env.config.testing.js";
import type { AccountDoor } from "../../agent/providers/provider-module.js";
import type { RefreshOptions } from "../../usage/headroom.js";
import { identityIn } from "./vendor-cli-identity.js";
import { deviceCodeOf } from "./vendor-cli-login.js";
import * as vendorCliOriginal from "./vendor-cli.js";
import type { VendorCli } from "./vendor-cli.js";

/* A vendor CLI's sign-in end to end, against a scripted CLI: page and code out, approval, the home adopted as the account's. */

// The fake CLI: prints a device code as Kimi's does, waits for the test to approve (a file appearing), then writes a
// token file naming who signed in into the home it was pointed at and exits 0; or exits 1 with a refusal.
const SCRIPT = `#!/bin/sh
printf 'Opening browser for device login: https://example.com/device?user_code=ABCD-EFGH\\n' >&2
printf 'If the browser did not open, paste the URL above and enter code: ABCD-EFGH\\n' >&2
while [ ! -e "$FAKE_CLI_HOME/../approve" ] && [ ! -e "$FAKE_CLI_HOME/../deny" ]; do sleep 0.05; done
if [ -e "$FAKE_CLI_HOME/../deny" ]; then printf 'Login failed: access denied\\n' >&2; exit 1; fi
mkdir -p "$FAKE_CLI_HOME/credentials"
printf '{"user":{"email":"%s"},"access_token":"t"}' "$(cat "$FAKE_CLI_HOME/../approve")" > "$FAKE_CLI_HOME/credentials/kimi.json"
exit 0
`;

let root = "";
let script = "";

jest.doMock("./vendor-cli.js", () => ({ ...vendorCliOriginal, ensureCli: async () => script }));
const { cliAccountDoor } = await import("./vendor-cli-door.js");
const { fileCliStore } = await import("./vendor-cli-store.js");

const FAKE: VendorCli = {
    provider: "kimi",
    name: "Fake CLI",
    runtime: "kimi-cli",
    engine: "kimi",
    door: "kimi-cli",
    authDir: "fake-cli",
    launch: (binary, home) => ({ argv: [binary, "acp"], env: { FAKE_CLI_HOME: home } }),
    login: { argv: (binary) => [binary], env: (home) => ({ FAKE_CLI_HOME: home }), deviceCode: deviceCodeOf },
    identity: (home) => identityIn([join(home, "credentials", "kimi.json")]),
};

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vendor-cli-door-"));
    script = join(root, "fake-cli");
    await writeFile(script, SCRIPT);
    await chmod(script, 0o755);
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const doorOver = (cli: VendorCli = FAKE) => {
    const dropped: string[] = [];
    const refreshed: (RefreshOptions | undefined)[] = [];
    const readings: Record<string, AccountUsage> = {};
    const store = fileCliStore(join(root, "auth", FAKE.authDir), FAKE, createLogger(testConfig));
    const forgotten = { models: 0 };
    const door = cliAccountDoor(
        cli,
        store,
        {
            withModels: async (rows) => rows,
            forget: () => {
                forgotten.models += 1;
            },
        },
        unstubbed<Parameters<typeof cliAccountDoor>[3]>("door deps", {
            authRoot: join(root, "auth"),
            acpConnections: unstubbed("acpConnections", { drop: (id: string) => void dropped.push(id) }),
            composeEnvironment: async () => {},
            accountUsage: unstubbed("accountUsage", { read: async () => readings }),
            headroom: unstubbed("headroom", { clear: async () => {}, refresh: async (options?: RefreshOptions) => void refreshed.push(options) }),
            providerRefusals: unstubbed("providerRefusals", { drop: async () => false }),
        }),
    );
    return { door, store, dropped, forgotten, refreshed, readings };
};

// Where the attempt's home sits: the script looks for its answer one level up, in the attempt's own directory.
const attemptDir = (handshake: string): string => join(root, "auth", FAKE.authDir, ".signing-in", handshake);

const settledStatus = async (door: AccountDoor, handshake: string): Promise<LoginStatus> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
        const status = door.status?.(handshake) ?? { status: "wait" };
        if (status.status !== "wait" || Date.now() > deadline) {
            return status;
        }
        // waiting on the CLI the attempt runs
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};

// Signs in as `email` through the scripted CLI, to the end of the attempt.
const signIn = async (door: AccountDoor, email: string) => {
    const started = await door.start("kimi-cli");
    await writeFile(join(attemptDir(started.handshake), "approve"), email);
    return { started, status: await settledStatus(door, started.handshake) };
};

test("an approved sign-in's home becomes the account's, the same person's next one replaces it, and disconnecting removes it", async () => {
    const { door, store, dropped, forgotten } = doorOver();
    const { started, status } = await signIn(door, "me@example.com");
    const id = started.handshake;
    expect(started).toMatchObject({ url: "https://example.com/device?user_code=ABCD-EFGH", code: "ABCD-EFGH", flow: "device", variant: "kimi-cli" });
    expect(status).toMatchObject({ status: "ok", account: { email: "me@example.com", label: "me@example.com", variant: "kimi-cli" } });
    // The CLI's own token file, moved whole into the account's home; the attempt's directory is gone.
    const tokens = join(store.homeOf(id), "credentials", "kimi.json");
    expect(JSON.parse(await readFile(tokens, "utf8"))).toMatchObject({ access_token: "t" });
    expect(existsSync(attemptDir(id))).toBe(false);
    expect(forgotten.models).toBe(1);

    await signIn(door, "ME@example.com");
    // With no way to ask the CLI what is left, a forced list carries no reading.
    expect(await door.list(true)).toEqual([expect.objectContaining({ id, email: "ME@example.com" })]);
    expect((await door.list(false))[0]).not.toHaveProperty("usage");
    expect(JSON.parse(await readFile(tokens, "utf8"))).toMatchObject({ user: { email: "ME@example.com" } });

    dropped.length = 0;
    await door.forget(id);
    expect(dropped).toEqual([`kimi-cli:${id}`]);
    expect(await door.list(false)).toEqual([]);
    expect(existsSync(store.homeOf(id))).toBe(false);
});

test("a CLI that says what its account has left is read on sign-in and on demand, and its rows carry the reading", async () => {
    const { door, refreshed, readings } = doorOver({ ...FAKE, usage: { method: "_usage", endpoint: "fake:usage", parse: () => undefined, unread: () => "" } });
    const { started } = await signIn(door, "me@example.com");
    const own = { scope: { providers: ["kimi"], account: started.handshake }, maxAgeMs: 0, watched: true };
    const usage: AccountUsage = { measuredAt: 1, groups: [] };
    readings[started.handshake] = usage;
    expect((await door.list(false)).map((row) => row.usage)).toEqual([usage]);
    // Listing asks for nothing new unless somebody pressed for it.
    expect(refreshed).toEqual([own]);
    await door.list(true);
    expect(refreshed).toEqual([own, { ...own, withinMs: 9_000 }]);
});

test("a sign-in the vendor refuses ends with the CLI's own words, and leaves no account", async () => {
    const { door } = doorOver();
    const started = await door.start("kimi-cli");
    await writeFile(join(attemptDir(started.handshake), "deny"), "");
    expect(await settledStatus(door, started.handshake)).toEqual({ status: "error", error: "Fake CLI did not finish signing in: Login failed: access denied" });
    expect(await door.list(false)).toEqual([]);
});
