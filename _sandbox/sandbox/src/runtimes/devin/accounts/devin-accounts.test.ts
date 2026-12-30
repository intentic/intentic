import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { CATCHING_DEVICE, catchingServicesHubs, fakeCatcher } from "../../../agent/providers/accounts/loopback-bridge.testing.js";
import { createLogger } from "../../../logger.js";
import { testConfig } from "../../../env.config.testing.js";
import * as devinCliOriginal from "../devin-cli.js";
import * as devinLoginOriginal from "./devin-login.js";
import type { DevinAccountDeps } from "./devin-accounts.js";
import type { StoredDevinAccount } from "./devin-credentials.js";

/* What Devin's account door says of a sign-in between the browser landing and the account being on file: seconds in which
   the CLI redeems it, its own attempt closes, and the sandbox's overlay is recomposed. */

// The CLI's side of one attempt: open until it has redeemed the landing, as devin-login.ts closes it.
const cli = { open: false, redeemed: Promise.withResolvers<{ apiKey: string; email: string }>(), redeems: 0 };
jest.doMock("../devin-cli.js", () => ({ ...devinCliOriginal, ensureDevinCli: async () => "/opt/devin/bin/devin" }));
jest.doMock("./devin-login.js", () => ({
    ...devinLoginOriginal,
    startDevinLogin: async () => {
        cli.open = true;
        const landing = { host: "127.0.0.1", port: 45_267, path: "/callback", state: "s1" };
        return { url: "https://app.devin.ai/auth/cli/continue", handshake: "h1", expiresAt: Date.now() + 60_000, landing };
    },
    devinLoginOpen: () => cli.open,
    finishDevinLogin: async () => {
        cli.redeems += 1;
        try {
            return await cli.redeemed.promise;
        } finally {
            cli.open = false;
        }
    },
    cancelDevinLogin: () => {
        cli.open = false;
    },
}));
const { devinAccountDoor } = await import("./devin-accounts.js");

const LANDING = "http://127.0.0.1:45267/callback?code=c&state=s1";

const watched = async () => {
    cli.redeemed = Promise.withResolvers();
    cli.redeems = 0;
    const composed = Promise.withResolvers<undefined>();
    const rog = fakeCatcher();
    const accounts = new Map<string, StoredDevinAccount>();
    const door = devinAccountDoor(
        unstubbed<DevinAccountDeps>("devin deps", {
            ...catchingServicesHubs({ rog: { facts: CATCHING_DEVICE, catcher: rog } }),
            composeEnvironment: () => composed.promise,
            devinModels: unstubbed<DevinAccountDeps["devinModels"]>("devinModels", { forget: () => {} }),
            devinStore: unstubbed<DevinAccountDeps["devinStore"]>("devinStore", {
                list: async () => [],
                write: async (account) => void accounts.set(account.id, account),
                logger: createLogger(testConfig),
            }),
            logger: createLogger(testConfig),
        }),
    );
    expect(await door.start(undefined)).toMatchObject({ flow: "redirect", catchers: [{ kind: "device", label: "rog" }] });
    return { door, rog, accounts, composed, status: () => door.status!("h1") };
};

test("a caught landing reads as landed until its account is on file, never as unwatched or expired", async () => {
    const { rog, accounts, composed, status } = await watched();
    expect(status()).toEqual({ status: "wait", catchers: [{ kind: "device", label: "rog" }] });

    rog.push({ type: "landed", url: LANDING });
    await waitFor(() => expect(cli.redeems).toBe(1));
    expect(status()).toEqual({ status: "wait", landed: true });

    // The CLI is done and its attempt closed; the overlay is still being recomposed.
    cli.redeemed.resolve({ apiKey: "devin-abc", email: "dev@example.com" });
    await waitFor(() => expect(accounts.size).toBe(1));
    expect(cli.open).toBe(false);
    expect(status()).toEqual({ status: "wait", landed: true });

    composed.resolve(undefined);
    await waitFor(() => expect(status()).toMatchObject({ status: "ok", account: { id: "h1", email: "dev@example.com" } }));
});

test("the same landing pasted while the caught one is being finished connects with it", async () => {
    const { door, rog, accounts, composed } = await watched();
    composed.resolve(undefined);
    rog.push({ type: "landed", url: LANDING });
    await waitFor(() => expect(cli.redeems).toBe(1));
    const pasted = door.complete!({ handshake: "h1", redirectUrl: LANDING });
    cli.redeemed.resolve({ apiKey: "devin-abc", email: "dev@example.com" });
    expect(await pasted).toMatchObject({ id: "h1" });
    expect([cli.redeems, accounts.size]).toEqual([1, 1]);
});

test("a landing Devin turned down ends the attempt with Devin's reason, caught or pasted", async () => {
    const refused = new Error("Devin did not accept that sign-in: Error: Invalid code");
    const caught = await watched();
    caught.rog.push({ type: "landed", url: LANDING });
    cli.redeemed.reject(refused);
    await waitFor(() => expect(caught.status()).toEqual({ status: "error", error: refused.message }));

    const pasted = await watched();
    cli.redeemed.reject(refused);
    await expect(pasted.door.complete!({ handshake: "h1", redirectUrl: LANDING })).rejects.toThrow(refused.message);
    expect(pasted.status()).toEqual({ status: "error", error: refused.message });
    expect(pasted.rog.aborted()).toBe(true);
});
