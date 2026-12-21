import type { SealRecipient } from "@intentic/sandbox-contract/keyring-seal";
import { sealForKeyring } from "../seal.js";
import { type Harness, keyringHarness, passwordRules } from "../testing.js";

// The Passwords app's Copy: the keyring puts the value on the clipboard itself, for the seconds the app asked, and the
// app never holds it. A password asks the person; a user name, which is not a secret, does not.

const inboxKey = async (h: Harness): Promise<SealRecipient> => {
    const state = await h.keyring.handle({ op: "state" });
    if (!state.ok || !("state" in state) || state.state.keys === undefined) {
        throw new Error("no inbox key");
    }
    return { key: state.state.keys.inbox, pq: state.state.keys.inboxPq };
};

const withEntry = async (): Promise<Harness> => {
    const h = keyringHarness([]);
    await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
    await h.keyring.handle({ op: "add", name: "GITHUB", sealed: sealForKeyring(await inboxKey(h), "GITHUB", "gh-value-123"), rules: passwordRules({ username: "ada" }), replace: false });
    h.person.asked.length = 0;
    return h;
};

describe("Copy", () => {
    test("puts the password on the clipboard after the person's yes, for the seconds asked", async () => {
        const h = await withEntry();
        const answer = await h.keyring.handle({ op: "copy", name: "GITHUB", field: "password", clearAfterSeconds: 45 });
        expect(answer).toEqual({ ok: true, clearsAt: h.clock.now + 45_000 });
        expect(h.person.asked).toHaveLength(1);
        expect(h.window.copied).toEqual([{ value: "gh-value-123", clearAfterSeconds: 45 }]);
        expect(JSON.stringify(answer)).not.toContain("gh-value-123");
    });

    test("puts a user name there without asking", async () => {
        const h = await withEntry();
        expect(await h.keyring.handle({ op: "copy", name: "GITHUB", field: "username", clearAfterSeconds: 30 })).toMatchObject({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        expect(h.window.copied).toEqual([{ value: "ada", clearAfterSeconds: 30 }]);
    });

    // polkit's dialog read "Passwords asks: Copy TEST_EXAMPLE's password?" for what the app lists as example.com (2026-12-04).
    test("asks by the name the Passwords app shows, and says where the value goes", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        await h.keyring.handle({ op: "add", name: "TEST_EXAMPLE", sealed: sealForKeyring(await inboxKey(h), "TEST_EXAMPLE", "ex-value-123"), rules: passwordRules({ programs: [], hosts: ["example.com"] }), replace: false });
        // Asked every time, so the second ask shows too.
        await h.keyring.handle({ op: "set-settings", patch: { askAgainMinutes: 0 } });
        h.person.asked.length = 0;
        await h.keyring.handle({ op: "copy", name: "TEST_EXAMPLE", field: "password", clearAfterSeconds: 30 });
        await h.keyring.handle({ op: "reveal", name: "TEST_EXAMPLE" });
        expect(h.person.asked.map(({ title, message }) => `${title} ${message}`)).toEqual([
            "Copy example.com's password? It goes on the clipboard for 30 seconds.",
            "Show example.com's password? It shows in the Passwords app on this computer.",
        ]);
    });

    test("a yes to one password stands for that password alone, for askAgainMinutes", async () => {
        const h = await withEntry();
        await h.keyring.handle({ op: "add", name: "OTHER", sealed: sealForKeyring(await inboxKey(h), "OTHER", "other-value-1"), rules: passwordRules({ username: "bo" }), replace: false });
        h.person.asked.length = 0;
        await h.keyring.handle({ op: "copy", name: "GITHUB", field: "password", clearAfterSeconds: 30 });
        expect(h.person.asked).toHaveLength(1);
        expect(await h.keyring.handle({ op: "reveal", name: "GITHUB" })).toMatchObject({ ok: true, value: "gh-value-123" });
        expect(h.person.asked).toHaveLength(1);
        expect(h.audit.at(-1)).toMatchObject({ op: "reveal", asked: false, how: "again" });
        // Another password asks for itself.
        await h.keyring.handle({ op: "reveal", name: "OTHER" });
        expect(h.person.asked).toHaveLength(2);
        // Ten minutes later the first asks again.
        h.clock.now += 10 * 60_000 + 1;
        await h.keyring.handle({ op: "reveal", name: "GITHUB" });
        expect(h.person.asked).toHaveLength(3);
    });

    test("an earlier value, and anything after Lock, asks again", async () => {
        const h = await withEntry();
        await h.keyring.handle({ op: "copy", name: "GITHUB", field: "password", clearAfterSeconds: 30 });
        h.person.asked.length = 0;
        await h.keyring.handle({ op: "lock" });
        await h.keyring.handle({ op: "reveal", name: "GITHUB" });
        expect(h.person.asked).toHaveLength(1);
    });

    test("a no copies nothing", async () => {
        const h = await withEntry();
        h.person.replies.push("no");
        expect(await h.keyring.handle({ op: "copy", name: "GITHUB", field: "password", clearAfterSeconds: 30 })).toMatchObject({ ok: false, code: "declined" });
        expect(h.window.copied).toEqual([]);
    });
});
