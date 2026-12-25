import { meantFor, readAccount, readDeviceAccounts, revokeAccount, sessionHolds, signOutAccount, switchAccount, updateAccount } from "./account";
import type { AccountAnswer, AccountAsk } from "./desktop";

// The page's half of the account calls: what it asks, and how it reads what the platform answered (the carrying is
// account.rs's, with its own tests). No catalog is registered here, so the app's own sentence reads back as its key.

const asked: AccountAsk[] = [];
const answering =
    (status: number, body: unknown) =>
    (ask: AccountAsk): Promise<AccountAnswer> => {
        asked.push(ask);
        return Promise.resolve({ status, body: typeof body === `string` ? body : JSON.stringify(body), contentType: `application/json` });
    };

// Each case starts with the window having read nobody, so no call it makes is meant for anyone yet.
beforeEach(async () => {
    await readAccount(answering(200, null));
    asked.length = 0;
});

const USER = { id: `u1`, email: `ada@example.com`, name: `Ada`, image: `https://example.com/ada.png`, createdAt: `2026-01-01T00:00:00.000Z` };
const SESSION = { session: { id: `s1`, userId: `u1`, token: `t1` }, user: { ...USER, emailVerified: true } };
const OUT_OF_SHAPE = { user: { id: `u1` } };
const BAD_GATEWAY = `<html>Bad gateway</html>`;

it(`reads the signed-in user from a session, and nobody from none or one out of shape`, async () => {
    expect(await readAccount(answering(200, SESSION))).toStrictEqual(USER);
    expect(await readAccount(answering(200, { ...SESSION, user: { id: `u1`, email: `ada@example.com`, name: null } }))).toStrictEqual({
        id: `u1`,
        email: `ada@example.com`,
        name: ``,
        image: null,
    });
    expect(await readAccount(answering(200, null))).toBeNull();
    expect(await readAccount(answering(200, OUT_OF_SHAPE))).toBeNull();
});

it(`tells a session that ended from a platform that cannot say`, async () => {
    expect(await sessionHolds(answering(200, SESSION))).toBe(true);
    expect(await sessionHolds(answering(200, null))).toBe(false);
    expect(await sessionHolds(answering(401, `{"message":"Not signed in."}`))).toBe(false);
    expect(await sessionHolds(answering(502, BAD_GATEWAY))).toBeUndefined();
    expect(await sessionHolds(answering(200, OUT_OF_SHAPE))).toBeUndefined();
    jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    expect(await sessionHolds(() => Promise.reject(new Error(`offline`)))).toBeUndefined();
});

it.each<[string, (relay: ReturnType<typeof answering>) => Promise<unknown>, string]>([
    [`reading the account`, readAccount, `sessionCheckFailed`],
    [`listing the accounts`, readDeviceAccounts, `sessionCheckFailed`],
    [`a profile change`, (relay) => updateAccount({ name: `x` }, relay), `profileUpdateFailed`],
    [`signing out`, signOutAccount, `signOutFailed`],
    [`switching`, (relay) => switchAccount(`t9`, relay), `switchFailed`],
    [`revoking`, (relay) => revokeAccount(`t9`, relay), `signOutFailed`],
])(`%s rejects with the platform's sentence, or its own when there is none`, async (_, call, own) => {
    await expect(call(answering(500, { message: `Database is waking up.` }))).rejects.toThrow(`Database is waking up.`);
    await expect(call(answering(502, BAD_GATEWAY))).rejects.toThrow(`desktop.account.${own}`);
});

it(`lists the accounts signed in beside this one, an entry out of shape left out, and none while nobody is`, async () => {
    const listed = [SESSION, { session: { token: `t2` }, user: { ...USER, id: `u2` } }, { session: {}, user: USER }];
    expect(await readDeviceAccounts(answering(200, listed))).toStrictEqual([
        { token: `t1`, user: USER },
        { token: `t2`, user: { ...USER, id: `u2` } },
    ]);
    expect(await readDeviceAccounts(answering(401, `{"message":"Not signed in."}`))).toEqual([]);
});

it(`names the account the window last read on every call that changes something, so another one's is never touched`, async () => {
    await readAccount(answering(200, SESSION));
    asked.length = 0;
    const ok = answering(200, { status: true });
    await updateAccount({ name: `Ada L.` }, ok);
    await signOutAccount(ok);
    await switchAccount(`t2`, ok);
    await revokeAccount(`t1`, ok);
    await readDeviceAccounts(answering(200, []));
    expect(asked).toEqual([
        { method: `POST`, path: `/api/auth/update-user`, body: `{"name":"Ada L."}`, account: `u1` },
        { method: `POST`, path: `/api/auth/sign-out`, body: `{}`, account: `u1` },
        { method: `POST`, path: `/api/auth/multi-session/set-active`, body: `{"sessionToken":"t2"}`, account: `u1` },
        { method: `POST`, path: `/api/auth/multi-session/revoke`, body: `{"sessionToken":"t1"}`, account: `u1` },
        { method: `GET`, path: `/api/auth/multi-session/list-device-sessions` },
    ]);

    // Nobody once the window reads nobody, or an id the app would refuse the call for.
    const post: AccountAsk = { method: `POST`, path: `/api/auth/sign-out`, body: `{}` };
    for (const read of [null, { ...SESSION, user: { ...USER, id: `u 1` } }]) {
        await readAccount(answering(200, read));
        expect(meantFor(post)).toEqual(post);
    }
});
