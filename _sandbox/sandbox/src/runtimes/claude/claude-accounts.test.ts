import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import pino from "pino";
import { mergeSupersededAccounts } from "../../agent/providers/accounts/account-identity.js";
import type { Services } from "../../composition.js";
import { CATCHING_DEVICE, catchingServicesHubs, fakeCatcher } from "../../agent/providers/accounts/loopback-bridge.testing.js";
import { type ClaudeAccountDeps, claudeAccountDoor } from "./claude-accounts.js";
import { displayLabel, type StoredAccount } from "../../agent/providers/claude/claude-credentials.js";
import type { SeatRefusal } from "../../agent/providers/claude/claude-seats.js";

// Claude's account door, built on ClaudeAccountDeps rather than the daemon, so a fake cannot drift from a daemon it no
// longer describes. Route-family behavior lives in agent/accounts.routes.test.ts.

type Sweep = Parameters<ClaudeAccountDeps["headroom"]["refresh"]>[0];

// A door over stored accounts (none by default) and seat marks, with the owner's devices named in `hubs`: none by default,
// so a sign-in is the paste. `asked` is what the door asked of the services beside its stores.
const doorOver = (stored: readonly StoredAccount[] = [], marks: Record<string, SeatRefusal> = {}, hubs: Parameters<typeof catchingServicesHubs>[0] = {}) => {
    const accounts = new Map(stored.map((account) => [account.id, account]));
    const seats = new Map(Object.entries(marks));
    // When each account's usage was last read, by id.
    const reads: Record<string, number> = {};
    const asked = { sweeps: [] as Sweep[], catalogForgets: 0 };
    const { hostHub } = catchingServicesHubs(hubs);
    const claude = claudeAccountDoor(
        unstubbed<ClaudeAccountDeps>("claude deps", {
            claudeStore: unstubbed("claudeStore", {
                read: async (id) => accounts.get(id),
                write: async (account) => {
                    accounts.set(account.id, account);
                },
                clear: async (id) => {
                    accounts.delete(id);
                },
                list: async () =>
                    [...accounts.values()].map(({ accessToken: _token, revokedAt, revokedReason: _reason, ...account }) => ({
                        ...account,
                        label: displayLabel(account),
                        ...(revokedAt === undefined ? {} : { needsReauth: true }),
                    })),
            }),
            claudeModels: unstubbed<ClaudeAccountDeps["claudeModels"]>("claudeModels", {
                forget: () => {
                    asked.catalogForgets += 1;
                },
            }),
            accountUsage: unstubbed<ClaudeAccountDeps["accountUsage"]>("accountUsage", {
                read: async () => Object.fromEntries(Object.entries(reads).map(([id, measuredAt]) => [id, { measuredAt, groups: [] }])),
                clear: async () => {},
            }),
            claudeSeats: unstubbed<ClaudeAccountDeps["claudeSeats"]>("claudeSeats", {
                read: async () => Object.fromEntries(seats),
                clear: async (id) => {
                    seats.delete(id);
                },
            }),
            headroom: unstubbed<ClaudeAccountDeps["headroom"]>("headroom", {
                refresh: async (options) => {
                    asked.sweeps.push(options);
                },
                clear: async () => {},
            }),
            providerRefusals: unstubbed<ClaudeAccountDeps["providerRefusals"]>("providerRefusals", { onFile: async () => ({}), drop: async () => false, forgetOffPlan: async () => [], settle: async () => {} }),
            hostHub,
            logger: pino({ level: "silent" }),
            webextHub: catchingServicesHubs({}).webextHub,
        }),
    );
    return { claude, accounts, seats, asked, reads };
};

// Anthropic's token endpoint, the one request the door makes.
const anthropic = (answer: () => Response | Promise<Response>) => jest.spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
const tokens = (fields: object = {}): Response => Response.json({ access_token: "tok-new", refresh_token: "refresh-new", expires_in: 3600, ...fields });
afterEach(() => jest.restoreAllMocks());

test("a start keeps its proof here, and only this sandbox's open attempt can be completed", async () => {
    const exchange = anthropic(() => tokens());
    const { claude, accounts } = doorOver();
    const started = await claude.start(undefined);
    expect(started.url).toContain("code_challenge=");
    expect(started.flow).toBe("paste");
    expect(JSON.stringify(started)).not.toContain("verifier");
    await expect(claude.complete!({ handshake: "not-ours", code: "abc#def" })).rejects.toThrow(/start the connection again/);
    await expect(claude.complete!({ handshake: started.handshake, code: "abc#other" })).rejects.toThrow(/different sign-in/);
    claude.cancel(started.handshake);
    await expect(claude.complete!({ handshake: started.handshake, code: "abc#def" })).rejects.toThrow(/start the connection again/);
    expect(exchange).not.toHaveBeenCalled();
    expect(accounts.size).toBe(0);
});

test("a sign-in cancelled while Anthropic answers stores no account", async () => {
    const answer = Promise.withResolvers<Response>();
    anthropic(() => answer.promise);
    const { claude, accounts } = doorOver();
    const { handshake } = await claude.start(undefined);
    const finishing = claude.complete!({ handshake, code: `abc#${handshake}` });
    claude.cancel(handshake);
    answer.resolve(tokens());
    await expect(finishing).rejects.toThrow(/cancelled/);
    expect(accounts.size).toBe(0);
});

// The model list is cached for an hour and does not know which credential it was asked with. A sandbox whose picker
// opened before its first sign-in was served the token-less answer (the CLI's one versioned model, Fable) for the rest
// of that hour after connecting, so both ends of an account's life drop it.
test("connecting an account, and disconnecting one, drops the cached model list", async () => {
    anthropic(() => tokens());
    const { claude, accounts, asked } = doorOver();
    const { handshake } = await claude.start(undefined);
    await claude.complete!({ handshake, code: `abc#${handshake}` });
    expect([accounts.size, asked.catalogForgets]).toEqual([1, 1]);
    await claude.forget([...accounts.keys()][0]!);
    expect([accounts.size, asked.catalogForgets]).toEqual([0, 2]);
});

// An org-disabled account shows the provider's refusal instead of a reconnect prompt, since the credential itself is
// healthy. Both marks ride on a revoked row; which one wins is the serviceability rule's call.
test("an account its organization turned away says so, through a rename, until it is forgotten or a press to measure again reads it", async () => {
    const reason = "Your organization has disabled Claude subscription access for Claude Code";
    const { claude, seats, accounts, reads } = doorOver(
        [
            { id: "a", label: "Work", connectedAt: 1, accessToken: "tok" },
            { id: "b", label: "Old", connectedAt: 2, accessToken: "tok", revokedAt: 5, revokedReason: "Signed out" },
            { id: "c", label: "Home", connectedAt: 3, accessToken: "tok" },
        ],
        { a: { at: 1, reason }, b: { at: 1, reason } },
    );
    expect(await claude.list(false)).toEqual([
        { id: "a", label: "Work", connectedAt: 1, seatRefusal: reason },
        { id: "b", label: "Old", connectedAt: 2, needsReauth: true, seatRefusal: reason },
        { id: "c", label: "Home", connectedAt: 3 },
    ]);
    // Rename replaces the whole row; the seat refusal must survive it too.
    expect(await claude.rename("a", "Job")).toEqual({ id: "a", label: "Job", connectedAt: 1, seatRefusal: reason });
    // Forgetting clears the seat entry with the credential, and nothing of anyone else's.
    await claude.forget("a");
    expect([[...accounts.keys()], [...seats.keys()]]).toEqual([["b", "c"], ["b"]]);
    // A press lifts the mark only of an account its own reading landed for (claude-seats.integration.test.ts).
    await claude.list(true);
    expect([...seats.keys()]).toEqual(["b"]);
    reads["b"] = Number.POSITIVE_INFINITY;
    await claude.list(false);
    expect([...seats.keys()]).toEqual(["b"]);
    await claude.list(true);
    expect([...seats.keys()]).toEqual([]);
});

test("rename writes the label through, blank restores the derived name, and a gone account is undefined", async () => {
    const { claude, accounts } = doorOver([{ id: "a", label: "Claude", connectedAt: 1, accessToken: "tok", email: "a@example.com" }]);
    expect(await claude.rename("a", " Work ")).toEqual({ id: "a", label: "Work", connectedAt: 1, email: "a@example.com" });
    // Rename must not touch the credential, only the label.
    expect(accounts.get("a")?.accessToken).toBe("tok");
    expect((await claude.rename("a", ""))?.label).toBe("a@example.com");
    expect(await claude.rename("gone", "Work")).toBeUndefined();
});

test("a forced list re-measures, past the endpoint's own read budget, and waits longer for it", async () => {
    const { claude, asked } = doorOver();
    await claude.list(false);
    await claude.list(true);
    const [plain, forced] = asked.sweeps;
    // Only the forced list is watched: that flag, not the zero, is what lets a sweep spend a target's read budget early.
    expect([plain?.maxAgeMs, plain?.watched, forced?.maxAgeMs, forced?.watched]).toEqual([undefined, undefined, 0, true]);
    expect(forced!.withinMs!).toBeGreaterThan(plain!.withinMs!);
});

// Reconnect and "add another" are one sign-in, so whose account came back decides it: the same person and organization
// land on the row already on file, keeping its id (and every chat pinned to it), while anyone else gets a row of their own.
test("signing in as an account already on file reconnects it in place instead of adding a second row", async () => {
    const { claude, accounts } = doorOver([
        { id: "old", label: "Mine", connectedAt: 1, accessToken: "dead", refreshToken: "dead-refresh", email: "me@example.com", organization: "Me's Organization", revokedAt: 5 },
    ]);
    const signIn = async (email: string, organization: string) => {
        anthropic(() => tokens({ account: { email_address: email }, organization: { name: organization } }));
        const { handshake } = await claude.start(undefined);
        return await claude.complete!({ handshake, code: `abc#${handshake}` });
    };
    expect(await signIn("me@example.com", "Me's Organization")).toEqual({ id: "old", label: "Mine", connectedAt: 1, email: "me@example.com", organization: "Me's Organization" });
    expect(accounts.size).toBe(1);
    expect(accounts.get("old")).toMatchObject({ accessToken: "tok-new", refreshToken: "refresh-new" });
    expect(accounts.get("old")?.revokedAt).toBeUndefined();

    // Same email in another organization is another seat; another email is another person.
    await signIn("me@example.com", "Work");
    await signIn("you@example.com", "Me's Organization");
    expect(accounts.size).toBe(3);
});

// Before reconnects landed in place, a reconnect left the revoked row behind next to the new one. Reading the list never
// deletes it: the boot merge does (account-identity.ts), after moving every conversation and automation pinned to it
// onto the row that goes on. A revoked row nobody replaced still asks for its reconnect.
test("a revoked account the same person has since reconnected under a new row is merged into it, never by a read", async () => {
    const { claude, accounts } = doorOver([
        { id: "old", connectedAt: 1, accessToken: "dead", email: "me@example.com", organization: "Org", revokedAt: 5 },
        { id: "new", connectedAt: 2, accessToken: "tok", email: "Me@Example.com", organization: "Org" },
        { id: "lone", connectedAt: 3, accessToken: "dead", email: "you@example.com", organization: "Org", revokedAt: 5 },
    ]);
    expect((await claude.list(false)).map((account) => account.id)).toEqual(["old", "new", "lone"]);
    const repointAccount = jest.fn(async () => 1);
    const merged = await mergeSupersededAccounts(
        {
            agents: unstubbed<Services["agents"]>("agents", { repointAccount }),
            automations: unstubbed<Services["automations"]>("automations", { list: async () => [] }),
        },
        { claude },
    );
    expect(merged).toEqual([{ provider: "claude", from: "old", to: "new" }]);
    expect(repointAccount.mock.calls).toEqual([["old", "new"]] as never);
    expect([...accounts.keys()]).toEqual(["new", "lone"]);
});

// A device of the owner's that watches loopback turns the sign-in into Claude Code's own: Anthropic sends the browser to
// localhost on that machine, and the landing comes back up the device's stream.
describe("with a device watching", () => {
    const watched = async () => {
        const rog = fakeCatcher();
        const door = doorOver([], {}, { rog: { facts: CATCHING_DEVICE, catcher: rog } });
        const started = await door.claude.start(undefined);
        const redirect = new URL(started.url).searchParams.get("redirect_uri");
        return { ...door, rog, started, redirect };
    };

    test("the sign-in redirects to loopback and finishes from the caught landing, once, naming the same redirect", async () => {
        const exchange = anthropic(() => tokens());
        const { claude, accounts, rog, started, redirect } = await watched();
        expect(started).toMatchObject({ flow: "redirect", state: started.handshake, catchers: [{ kind: "device", label: "rog" }] });
        expect(redirect).toBe(`http://localhost:${rog.asked[0]?.port}/callback`);
        expect(claude.status!(started.handshake)).toEqual({ status: "wait", catchers: [{ kind: "device", label: "rog" }] });

        const landing = `${redirect}?code=caught-code&state=${started.handshake}`;
        rog.push({ type: "landed", url: landing });
        await waitFor(() => expect(claude.status!(started.handshake)).toMatchObject({ status: "ok", account: { id: [...accounts.keys()][0] } }));
        expect(exchange.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
            expect.objectContaining({ grant_type: "authorization_code", code: "caught-code", state: started.handshake, redirect_uri: redirect }),
        ]);
        // The same grant pasted afterwards finds the attempt gone rather than redeeming it twice.
        await expect(claude.complete!({ handshake: started.handshake, redirectUrl: landing })).rejects.toThrow(/start the connection again/);
    });

    // Seconds pass between the landing and the account: every status in them says it landed, never that nobody watches or
    // that it expired, and the address pasted meanwhile joins the exchange instead of being turned away.
    test("a caught landing reads as landed until its account is on file, and a paste of it meanwhile connects with it", async () => {
        const answer = Promise.withResolvers<Response>();
        const exchange = anthropic(() => answer.promise);
        const { claude, accounts, rog, started, redirect } = await watched();
        const landing = `${redirect}?code=caught-code&state=${started.handshake}`;
        rog.push({ type: "landed", url: landing });
        await waitFor(() => expect(exchange).toHaveBeenCalledTimes(1));
        const pasted = claude.complete!({ handshake: started.handshake, redirectUrl: landing });

        const said = new Set<string>();
        answer.resolve(tokens());
        await waitFor(() => {
            const status = claude.status!(started.handshake);
            said.add(JSON.stringify(status.status === "wait" ? status : status.status));
            expect(status.status).toBe("ok");
        }, { interval: 0 });
        expect([...said]).toEqual([JSON.stringify({ status: "wait", landed: true }), JSON.stringify("ok")]);
        expect(await pasted).toMatchObject({ id: [...accounts.keys()][0] });
        expect([exchange.mock.calls.length, accounts.size]).toEqual([1, 1]);
    });

    // Its link to the sandbox dropped, or its agent restarted: the card stops waiting on it and asks for the address.
    test("a watcher that drops is said on the attempt's status, and the dead-end address pasted still finishes it", async () => {
        anthropic(() => tokens());
        const { claude, accounts, rog, started, redirect } = await watched();
        rog.drop();
        await waitFor(() => expect(claude.status!(started.handshake)).toEqual({ status: "wait", catchers: [] }));
        await claude.complete!({ handshake: started.handshake, redirectUrl: `${redirect}?code=pasted-code&state=${started.handshake}` });
        expect(accounts.size).toBe(1);
    });
});
