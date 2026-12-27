import { unstubbed } from "@intentic/testing";
import { createLogger } from "../../logger.js";
import { testConfig } from "../../env.config.testing.js";
import { tokenMark } from "../../runners/sign-ins/access-token.js";
import type { AcpConnection, AcpConnections } from "../acp/acp-connection.js";
import type { AcpLaunch } from "../acp/acp-spawn.js";
import type { StoredCliAccount } from "./vendor-cli-store.js";
import * as vendorCliOriginal from "./vendor-cli.js";
import type { CliHeldAccess, VendorCli } from "./vendor-cli.js";

/* The access token a runner is handed out of an account's home here, and when the CLI is started to renew it first. */

const program = async (): Promise<string> => "/opt/cli/bin/cli";
jest.doMock("./vendor-cli.js", () => ({ ...vendorCliOriginal, cliBinary: program, ensureCli: program }));
const { cliAccess } = await import("./vendor-cli-access.js");

const MINUTE = 60_000;
const token = (name: string, minutes: number): CliHeldAccess => ({ token: name, expiresAt: Date.now() + minutes * MINUTE, issuer: "https://auth.example" });

// `renewed` is what the home holds once the CLI has been started to renew it: a new token, the same one where its vendor
// could not be reached, or nothing where the vendor turned the sign-in down.
const harness = (held: CliHeldAccess | undefined, renewed: CliHeldAccess | undefined, over: Partial<StoredCliAccount> = {}) => {
    const home = { held };
    const started: { readonly id: string; readonly launch: AcpLaunch }[] = [];
    const dropped: string[] = [];
    const written: StoredCliAccount[] = [];
    const cli = unstubbed<VendorCli>("cli", {
        name: "Grok Build",
        runtime: "grok-build",
        lending: {
            held: async () => home.held,
            renewal: (binary, at, leftMs) => ({ argv: [binary, at], env: { LEFT_MINUTES: String(Math.round(leftMs / MINUTE)) } }),
            borrowed: (launch) => launch,
        },
    });
    const read = cliAccess({
        cli,
        store: {
            accounts: async () => [{ id: "a", connectedAt: 0, ...over }],
            homeOf: (id) => `/auth/homes/${id}`,
            write: async (account) => {
                written.push(account);
            },
            logger: createLogger(testConfig),
        },
        connections: () =>
            unstubbed<AcpConnections>("connections", {
                acquire: async (id, launch) => {
                    started.push({ id, launch });
                    await Promise.resolve();
                    home.held = renewed;
                    return unstubbed<AcpConnection>("connection", {});
                },
                drop: (id) => {
                    dropped.push(id);
                },
            }),
        probeDir: "/tmp/intentic-cli-access-test",
    });
    return { read, started, dropped, written };
};

test("a token with time left is handed over as it is, with the seconds it has and nothing to renew it by", async () => {
    const h = harness(token("one", 120), undefined);
    const access = await h.read("a");
    expect(access).toEqual({ token: "one", expiresInSeconds: expect.any(Number), issuer: "https://auth.example" });
    expect(access?.expiresInSeconds).toBeGreaterThan(119 * 60);
    expect(h.started).toEqual([]);
});

// Grok Build asks again five minutes before the end, so one handed over with six would be asked for again in a minute.
test("one about to end is renewed first, by the CLI in the account's home, on a process of its own that is then ended", async () => {
    const h = harness(token("one", 6), token("two", 360));
    expect((await h.read("a"))?.token).toBe("two");
    expect(h.started).toEqual([{ id: "grok-build:a:renewal", launch: { argv: ["/opt/cli/bin/cli", "/auth/homes/a"], env: { LEFT_MINUTES: "6" } } }]);
    expect(h.dropped).toEqual(["grok-build:a:renewal"]);
});

test("one the vendor turned down is renewed though it has hours left, and only while it is still the one here", async () => {
    const h = harness(token("one", 300), token("two", 360));
    expect((await h.read("a", tokenMark("one")))?.token).toBe("two");
    // A second runner, turned down with the same old token: the new one is here already.
    expect((await h.read("a", tokenMark("one")))?.token).toBe("two");
    expect(h.started.length).toBe(1);
});

test("two runners asking at once are answered by one renewal, since each would spend the refresh token", async () => {
    const h = harness(token("one", 1), token("two", 360));
    const answers = await Promise.all([h.read("a"), h.read("a")]);
    expect(answers.map((access) => access?.token)).toEqual(["two", "two"]);
    expect(h.started.length).toBe(1);
});

test("where the renewal does not get through, what is left of the token still serves; none left is said, and marks nothing", async () => {
    const some = token("one", 6);
    expect((await harness(some, some).read("a"))?.token).toBe("one");
    const over = token("one", -1);
    const h = harness(over, over);
    await expect(h.read("a")).rejects.toThrow("could not renew this account's sign-in just now");
    expect(h.written).toEqual([]);
});

test("a sign-in the vendor turned down for good leaves the home: the row asks for a new one, and no token is handed over", async () => {
    const h = harness(token("one", 1), undefined);
    expect(await h.read("a")).toBeUndefined();
    expect(h.written).toEqual([{ id: "a", connectedAt: 0, refusedAt: expect.any(Number) }]);
});

test("an account that is refused, or that is none of this CLI's, is handed nothing", async () => {
    const refused = harness(token("one", 120), undefined, { refusedAt: 1 });
    expect(await refused.read("a")).toBeUndefined();
    const h = harness(token("one", 120), undefined);
    expect(await h.read("../devin/a")).toBeUndefined();
    expect(h.started).toEqual([]);
});
