import type { SealRecipient } from "@intentic/sandbox-contract/keyring-seal";
import { sealForKeyring, sealMasterPassword } from "../seal.js";
import { generateKeyPairSync } from "node:crypto";
import { fakeDpapi } from "../dpapi.testing.js";
import { fakeHello, type Harness, helloV1Wrap, keyringHarness, TEST_PASSPHRASE } from "../testing.js";
import { hasMasterPassword, helloWrapOf, unwrapHello, unwrapPassphrase, type Wrap } from "../vault.js";

// The inbox key as a sender on this computer reads it from `state`: with its post-quantum half, so a box to it is hybrid.
const inboxKey = async (h: Harness): Promise<SealRecipient> => {
    const state = await h.keyring.handle({ op: "state" });
    if (!state.ok || !("state" in state) || state.state.keys === undefined) {
        throw new Error("no inbox key");
    }
    return { key: state.state.keys.inbox, pq: state.state.keys.inboxPq };
};

const stateOf = async (h: Harness) => {
    const state = await h.keyring.handle({ op: "state" });
    if (!state.ok || !("state" in state)) {
        throw new Error("no state");
    }
    return state.state;
};

describe("Windows Hello added after setup", () => {
    test("a vault set up without Hello offers it, and add-hello wraps the key for Hello's signature", async () => {
        const hello = fakeHello();
        const dpapi = fakeDpapi();
        const h = keyringHarness([], undefined, hello, dpapi);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        expect(await stateOf(h)).toMatchObject({ helloAddable: true, unlock: ["passphrase"] });
        await h.keyring.handle({ op: "lock" });
        h.person.asked.length = 0;
        expect(await h.keyring.handle({ op: "add-hello" })).toEqual({ ok: true });
        // Asked once by the way it opened before: the recovery key.
        expect(h.person.asked).toHaveLength(1);
        const wrap = helloWrapOf(h.files.vault?.wraps ?? []);
        // A copy: Bun 1.4.5's toMatchObject writes its asymmetric matchers into the object it was handed.
        expect({ ...wrap }).toMatchObject({ method: "hello2", publicKey: hello.publicKey, dpapi: expect.any(String) });
        const opened = wrap === undefined ? undefined : await unwrapHello(wrap, hello.signatureOver(wrap.challenge), dpapi);
        expect(opened?.kind === "opened" && opened.key.equals((await unwrapPassphrase(h.files.vault?.wraps ?? [], TEST_PASSPHRASE)) ?? Buffer.alloc(0))).toBe(true);
        expect(await stateOf(h)).toMatchObject({ helloAddable: false, unlock: ["hello", "passphrase"] });
        expect(await h.keyring.handle({ op: "add-hello" })).toMatchObject({ ok: false, code: "declined" });
    });

    test("where Hello is not, nothing is offered and add-hello says why", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        expect(await stateOf(h)).toMatchObject({ helloAddable: false });
        expect(await h.keyring.handle({ op: "add-hello" })).toMatchObject({ ok: false, code: "unavailable" });
    });
});

describe("the Windows Hello wrap at unlock", () => {
    const unlock = async (h: Harness) => await h.keyring.handle({ op: "unlock", minutes: 5 });
    // Copies, since Bun 1.4.5's matchers write their asymmetric matchers into what they were handed.
    const helloWraps = (h: Harness): Wrap[] => structuredClone(h.files.vault?.wraps ?? []).filter((wrap) => wrap.method === "hello" || wrap.method === "hello2");
    // A harness over `from`'s files, as the same vault read by a keyring that starts afresh.
    const reopened = (from: Harness, hello: ReturnType<typeof fakeHello>, dpapi?: ReturnType<typeof fakeDpapi>): Harness => {
        const h = keyringHarness([], undefined, hello, dpapi);
        h.files.vault = structuredClone(from.files.vault);
        h.files.keys = structuredClone(from.files.keys);
        return h;
    };

    test("Hello unlocks a vault set up with it, and a wrap with its DPAPI secret is left as it is", async () => {
        const dpapi = fakeDpapi();
        const h = keyringHarness([], undefined, fakeHello(), dpapi);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: true });
        await h.keyring.handle({ op: "lock" });
        const before = helloWraps(h);
        h.person.asked.length = 0;
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        expect(h.audit.filter((record) => record.op === "unlock")).toEqual([{ op: "unlock", outcome: "done", how: "hello" }]);
        expect(helloWraps(h)).toEqual(before);
        expect(h.logged).toEqual([]);
    });

    test("a wrap from before opens with Hello once and is replaced by a hello2 wrap over the same challenge, no second gesture asked", async () => {
        const hello = fakeHello();
        const first = keyringHarness([]);
        await first.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        const key = (await unwrapPassphrase(first.files.vault?.wraps ?? [], TEST_PASSPHRASE)) ?? Buffer.alloc(0);
        const challenge = "q7Jx0d6vH1lD0m1Zr3gZ9o6tqPj0bA2kq5yS3cW8xYo";
        const old = helloV1Wrap(key, { credential: "intentic-keyring-test", challenge, signature: hello.signatureOver(challenge), publicKey: hello.publicKey });
        const vault = first.files.vault;
        if (vault !== undefined) {
            vault.wraps = [...vault.wraps, old];
        }
        const dpapi = fakeDpapi();
        const h = reopened(first, hello, dpapi);
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        const [wrap, ...more] = helloWraps(h);
        expect(more).toEqual([]);
        expect({ ...wrap }).toMatchObject({ method: "hello2", credential: "intentic-keyring-test", challenge, publicKey: hello.publicKey, dpapi: expect.any(String) });
        if (wrap === undefined || wrap.method !== "hello2") {
            throw new Error("no hello2 wrap");
        }
        const opened = await unwrapHello(wrap, hello.signatureOver(challenge), dpapi);
        expect(opened?.kind === "opened" && opened.key.equals(key)).toBe(true);
        expect(h.audit.filter((record) => record.op === "hello-rewrap")).toEqual([{ op: "hello-rewrap", outcome: "done", how: "hello2+dpapi" }]);
        // The next unlock opens the new wrap and writes nothing more.
        await h.keyring.handle({ op: "lock" });
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(helloWraps(h)).toEqual([wrap]);
        expect(h.audit.filter((record) => record.op === "hello-rewrap")).toHaveLength(1);
    });

    test("where DPAPI fails, Hello is wrapped without it and the log says so; an unlock once it answers wraps it again", async () => {
        const dpapi = fakeDpapi();
        dpapi.available = false;
        const h = keyringHarness([], undefined, fakeHello(), dpapi);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: true });
        expect(helloWraps(h)).toEqual([expect.not.objectContaining({ dpapi: expect.any(String) })]);
        expect(h.logged).toEqual([
            "the Windows Hello wrap was made without its DPAPI secret (DPAPI: the fake is switched off): with vault.json, the Hello signature alone opens it, until an unlock where DPAPI answers wraps it again",
        ]);
        // Still off: Hello unlocks, and nothing is written for a wrap no better than the one there.
        await h.keyring.handle({ op: "lock" });
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.audit.filter((record) => record.op === "hello-rewrap")).toEqual([]);
        dpapi.available = true;
        await h.keyring.handle({ op: "lock" });
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        expect(helloWraps(h)).toEqual([expect.objectContaining({ method: "hello2", dpapi: expect.any(String) })]);
        expect(h.audit.filter((record) => record.op === "hello-rewrap")).toEqual([{ op: "hello-rewrap", outcome: "done", how: "hello2+dpapi" }]);
    });

    test("a signature that is not the pinned key's is refused, and the passphrase is asked instead", async () => {
        const first = keyringHarness([], undefined, fakeHello(), fakeDpapi());
        await first.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: true });
        // allow(crypto-primitives): Windows Hello signs with RSA-2048 PKCS#1 v1.5, outside our control (cryptography.md rule 7)
        const h = reopened(first, fakeHello(generateKeyPairSync("rsa", { modulusLength: 2048 })), fakeDpapi());
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(1);
        expect(h.audit.filter((record) => record.op === "unlock")).toEqual([{ op: "unlock", outcome: "done", how: "passphrase" }]);
        expect(h.logged).toEqual(["refused a Windows Hello signature that is not the pinned key's over the vault's challenge"]);
        expect(helloWraps(h)).toEqual(helloWraps(first));
    });

    test("a wrap whose DPAPI secret is lost is wrapped again once the passphrase opens the vault", async () => {
        const hello = fakeHello();
        const first = keyringHarness([], undefined, hello, fakeDpapi());
        await first.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: true });
        const dpapi = fakeDpapi();
        const h = reopened(first, hello, dpapi);
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(1);
        expect(h.logged).toEqual(["the Windows Hello wrap's DPAPI secret did not come back (DPAPI: the data is invalid): the passphrase opens Passwords instead"]);
        await h.keyring.handle({ op: "lock" });
        h.person.asked.length = 0;
        expect(await unlock(h)).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        expect(h.audit.filter((record) => record.op === "unlock").map((record) => record.how)).toEqual(["passphrase", "hello"]);
    });
});

describe("the passphrase (the vault's master wrap)", () => {
    test("chosen at setup, it is wrapped first beside the recovery key, in the one setup", async () => {
        const h = keyringHarness([]);
        expect(await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, master: "a passphrase of my own", hello: false })).toEqual({ ok: true });
        expect(await stateOf(h)).toMatchObject({ masterPassword: true });
        const wraps = h.files.vault?.wraps ?? [];
        expect(wraps[0]).toMatchObject({ method: "passphrase", role: "master" });
        expect(await unwrapPassphrase(wraps, "a passphrase of my own")).toBeInstanceOf(Buffer);
        expect(await unwrapPassphrase(wraps, TEST_PASSPHRASE)).toBeInstanceOf(Buffer);
    });

    test("one at setup that reads as a recovery key makes no vault", async () => {
        const h = keyringHarness([]);
        expect(await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, master: "ABCDE-FGHJK-MNPQR-STVWX-YZ012-34567", hello: false })).toMatchObject({ ok: false, code: "declined" });
        expect(h.files.vault).toBeUndefined();
    });

    test("opens the vault beside the recovery key, is tried first, and can be taken away again", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        expect(await stateOf(h)).toMatchObject({ masterPassword: false });
        const sealed = sealMasterPassword(await inboxKey(h), "my own master password");
        expect(await h.keyring.handle({ op: "set-master-password", sealed })).toEqual({ ok: true });
        const wraps = h.files.vault?.wraps ?? [];
        expect(wraps[0]).toMatchObject({ method: "passphrase", role: "master" });
        expect(await unwrapPassphrase(wraps, "my own master password")).toBeInstanceOf(Buffer);
        expect(await unwrapPassphrase(wraps, TEST_PASSPHRASE)).toBeInstanceOf(Buffer);
        expect(await stateOf(h)).toMatchObject({ masterPassword: true });
        expect(await h.keyring.handle({ op: "remove-master-password" })).toEqual({ ok: true });
        expect(hasMasterPassword(h.files.vault?.wraps ?? [])).toBe(false);
        expect(await unwrapPassphrase(h.files.vault?.wraps ?? [], TEST_PASSPHRASE)).toBeInstanceOf(Buffer);
    });

    test("changing it replaces the old one", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        await h.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(await inboxKey(h), "first master password") });
        await h.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(await inboxKey(h), "second master password") });
        const wraps = h.files.vault?.wraps ?? [];
        expect(wraps.filter((wrap) => wrap.method === "passphrase" && wrap.role === "master")).toHaveLength(1);
        expect(await unwrapPassphrase(wraps, "first master password")).toBeUndefined();
        expect(await unwrapPassphrase(wraps, "second master password")).toBeInstanceOf(Buffer);
    });

    test("is asked for by the person, refused when short, key-shaped, or sealed for something else", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        h.person.asked.length = 0;
        const inbox = await inboxKey(h);
        expect(await h.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(inbox, "short") })).toMatchObject({ ok: false, code: "declined" });
        expect(await h.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(inbox, "ABCDE-FGHJK-MNPQR-STVWX-YZ012-34567") })).toMatchObject({ ok: false, code: "declined" });
        expect(await h.keyring.handle({ op: "set-master-password", sealed: sealForKeyring(inbox, "GITHUB", "an entry's value here") })).toMatchObject({ ok: false, code: "bad-grant" });
        expect(h.person.asked).toHaveLength(3);
        expect(hasMasterPassword(h.files.vault?.wraps ?? [])).toBe(false);
    });

    // A keyring with no Hello to ask (Linux, where polkit's check comes first) says nothing of Windows Hello.
    test("says Windows Hello in its prompt only where there is a Hello to ask", async () => {
        const linux = keyringHarness([]);
        await linux.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
        linux.person.asked.length = 0;
        expect(await linux.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(await inboxKey(linux), "a new passphrase here") })).toEqual({ ok: true });
        expect(linux.person.asked.map((asked) => asked.message)).toEqual([expect.stringContaining("whenever your computer's own check can't answer")]);
        // Windows: the same yes, asked of Hello, which shows the message itself.
        const hello = fakeHello();
        const shown: string[] = [];
        const windows = keyringHarness(
            [],
            undefined,
            {
                ...hello,
                verify: async (notice) => {
                    shown.push(notice.message);
                    return await hello.verify(notice);
                },
                sign: async (credential, challenge, notice) => {
                    shown.push(notice.message);
                    return await hello.sign(credential, challenge, notice);
                },
            },
            fakeDpapi(),
        );
        await windows.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: true });
        shown.length = 0;
        windows.person.asked.length = 0;
        expect(await windows.keyring.handle({ op: "set-master-password", sealed: sealMasterPassword(await inboxKey(windows), "a new passphrase here") })).toEqual({ ok: true });
        expect([...shown, ...windows.person.asked.map((asked) => asked.message)]).toEqual([expect.stringContaining("whenever Windows Hello or your computer's own check can't answer")]);
    });
});
