import type { KeyringOp, KeyringResponse, RemovedInfo } from "./protocol.js";
import { keyFingerprint, pqKeyFits, pqPublicKey, seal, signPqPublicKey, unseal, type SealRecipient } from "@intentic/sandbox-contract/keyring-seal";
import { sealForKeyring } from "./seal.js";
import { fakeSandbox, type Harness, keyringHarness, passwordRules } from "./testing.js";
import type { KeyringShareMode, KeyringSyncItem } from "@intentic/sandbox-contract/schemas/keyring";

const SECRET = "fortinet-password-123";

// The inbox key as a sender on this computer reads it from `state`: with its post-quantum half, so a box to it is hybrid.
const inboxKey = async (h: Harness): Promise<SealRecipient> => {
    const state = await h.keyring.handle({ op: "state" });
    if (!state.ok || !("state" in state) || state.state.keys === undefined) {
        throw new Error("no inbox key");
    }
    return { key: state.state.keys.inbox, pq: state.state.keys.inboxPq };
};

// A keyring set up, with VPN_FORTI added and shared with `sandbox` under `mode`, then locked.
const withSharedEntry = async (h: Harness, sandboxUrl: string, mode: KeyringShareMode, rules = passwordRules()): Promise<void> => {
    expect(await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false })).toEqual({ ok: true });
    const sealed = sealForKeyring(await inboxKey(h), "VPN_FORTI", SECRET);
    expect(await h.keyring.handle({ op: "add", name: "VPN_FORTI", sealed, rules, replace: false })).toEqual({ ok: true });
    expect(await h.keyring.handle({ op: "share", name: "VPN_FORTI", sandbox: sandboxUrl, machine: "rog", mode })).toMatchObject({ ok: true });
    await h.keyring.handle({ op: "lock" });
    h.person.asked.length = 0;
};

// The outbox's items: `sync-outbox` is not the only answer with `items` (`recently-deleted` has them too).
const syncItems = (answer: KeyringResponse<KeyringOp>): KeyringSyncItem[] => {
    if (!answer.ok || !("items" in answer)) {
        throw new Error("no outbox");
    }
    const items: readonly (KeyringSyncItem | RemovedInfo)[] = answer.items;
    return items.filter((item): item is KeyringSyncItem => "sealed" in item);
};

const sealedOf = (answer: KeyringResponse<KeyringOp>): Parameters<typeof unseal>[1] => {
    if (!answer.ok || !("sealed" in answer)) {
        throw new Error(answer.ok ? "not a release" : answer.refusal);
    }
    return answer.sealed;
};

describe("setup and the vault's own ops", () => {
    test("set up, add and list never shows a value", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const sealed = sealForKeyring(await inboxKey(h), "GITHUB_TOKEN", "ghp_abcdefghijklmnop");
        expect(await h.keyring.handle({ op: "add", name: "GITHUB_TOKEN", sealed, rules: passwordRules({ kind: "text", programs: [] }), replace: false })).toEqual({ ok: true });
        const listed = await h.keyring.handle({ op: "list" });
        expect(listed).toMatchObject({ ok: true, entries: [{ name: "GITHUB_TOKEN", kind: "text" }] });
        expect(JSON.stringify(listed)).not.toContain("ghp_abcdefghijklmnop");
        expect(JSON.stringify(h.files.vault)).not.toContain("ghp_abcdefghijklmnop");
    });

    test("setting up twice is refused, so nothing set up can be overwritten", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        expect(await h.keyring.handle({ op: "setup", passphrase: "another passphrase", hello: false })).toMatchObject({ ok: false, code: "declined" });
    });

    test("a value not sealed to this keyring's inbox is refused", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const other = keyringHarness([]);
        await other.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const sealed = sealForKeyring(await inboxKey(other), "X", "value-value-value");
        expect(await h.keyring.handle({ op: "add", name: "X", sealed, rules: passwordRules(), replace: false })).toMatchObject({ ok: false, code: "bad-grant" });
    });

    test("an edit that only narrows asks nobody while unlocked; one that widens asks", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        h.person.asked.length = 0;
        expect(await h.keyring.handle({ op: "edit", name: "VPN_FORTI", patch: { programs: [] } })).toEqual({ ok: true });
        expect(h.person.asked).toHaveLength(0);
        expect(await h.keyring.handle({ op: "edit", name: "VPN_FORTI", patch: { programs: ["mstsc.exe"] } })).toEqual({ ok: true });
        expect(h.person.asked).toHaveLength(1);
        expect(h.person.asked[0]?.message).toContain("mstsc.exe");
    });
});

describe("releases", () => {
    test("each-use asks the person, and the value opens only with the sandbox's key and the grant's nonce", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        const { signed, grant } = sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" });
        const answer = await h.keyring.handle({ op: "release", grant: signed });
        expect(answer).toMatchObject({ ok: true, asked: true });
        expect(h.person.asked).toHaveLength(1);
        expect(unseal(sandbox.seal, sealedOf(answer), { kind: "release", sandbox: sandbox.url, secret: "VPN_FORTI", nonce: grant.nonce })).toBe(SECRET);
    });

    test("a grant answers once", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        const { signed } = sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" });
        await h.keyring.handle({ op: "release", grant: signed });
        expect(await h.keyring.handle({ op: "release", grant: signed })).toMatchObject({ ok: false, code: "replayed" });
    });

    test("a person's no is a refusal", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        h.person.replies.push("no");
        expect(await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: false, code: "declined" });
    });

    test("while-here goes unasked while unlocked and asks once locked", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        // Locking after minutes, not kept across restarts: the unlock lasts the minutes asked.
        await h.keyring.handle({ op: "set-settings", patch: { keepUnlockedDays: 0 } });
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        h.person.asked.length = 0;
        expect(await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: true, asked: false });
        expect(h.person.asked).toHaveLength(0);
        h.clock.now += 11 * 60_000;
        const later = sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }, { issuedAt: h.clock.now, expiresAt: h.clock.now + 60_000 });
        expect(await h.keyring.handle({ op: "release", grant: later.signed })).toMatchObject({ ok: true, asked: true });
    });

    test("a grant another key signed, or from a sandbox nothing is shared with, gets nothing", async () => {
        const sandbox = fakeSandbox();
        const impostor = fakeSandbox(sandbox.url);
        const stranger = fakeSandbox("https://ffffffffffff.intentic.dev");
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        expect(await h.keyring.handle({ op: "release", grant: impostor.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: false, code: "bad-grant" });
        expect(await h.keyring.handle({ op: "release", grant: stranger.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: false, code: "not-shared" });
        expect(h.person.asked).toHaveLength(0);
    });

    test("a mode the open part understates is not given away unasked", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        // Another process of this user rewrites the readable part to say `while-here`.
        const vault = h.files.vault;
        if (vault === undefined) {
            throw new Error("no vault");
        }
        for (const entry of vault.open.entries) {
            entry.shares = entry.shares.map((share) => ({ ...share, mode: "while-here" }));
        }
        const tampered = keyringHarness([sandbox]);
        Object.assign(tampered.files, h.files);
        await tampered.keyring.handle({ op: "unlock", minutes: 10 });
        tampered.person.asked.length = 0;
        expect(await tampered.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: false, code: "declined" });
    });
});

describe("typing", () => {
    test("into a program on the entry's list, in a password field, goes unasked while unlocked", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        h.person.asked.length = 0;
        const answer = await h.keyring.handle({ op: "type", input: { grant: sandbox.grant("VPN_FORTI", { kind: "window", programs: [], anyField: false }).signed } });
        expect(answer).toEqual({ ok: true, program: "FortiClient.exe", field: "password", asked: false });
        expect(h.window.typed).toEqual([{ value: SECRET, program: "FortiClient.exe" }]);
    });

    test("into a program off the list asks, and a no types nothing", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        h.window.focus = { program: "notepad.exe", path: "C:\\Windows\\notepad.exe", field: "text" };
        h.person.replies.push("no");
        expect(await h.keyring.handle({ op: "type", input: { grant: sandbox.grant("VPN_FORTI", { kind: "window", programs: [], anyField: false }).signed } })).toMatchObject({ ok: false, code: "declined" });
        expect(h.window.typed).toHaveLength(0);
    });

    test("a program the grant did not name is refused outright", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        await h.keyring.handle({ op: "unlock", minutes: 10 });
        expect(await h.keyring.handle({ op: "type", input: { grant: sandbox.grant("VPN_FORTI", { kind: "window", programs: ["mstsc.exe"], anyField: false }).signed } })).toMatchObject({ ok: false, code: "guard" });
        expect(h.window.typed).toHaveLength(0);
    });

    test("focus that moves while the person answers stops the typing", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        const consent = h.person.consent.ask;
        Object.assign(h.person.consent, {
            ask: async (...args: Parameters<typeof consent>) => {
                h.window.handle = "hwnd-2";
                return await consent(...args);
            },
        });
        expect(await h.keyring.handle({ op: "type", input: { grant: sandbox.grant("VPN_FORTI", { kind: "window", programs: [], anyField: false }).signed } })).toMatchObject({ ok: false, code: "guard" });
        expect(h.window.typed).toHaveLength(0);
    });

    test("a value the sandbox sent is typed under the grant's own guard", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        const keys = h.files.keys;
        if (keys === undefined) {
            throw new Error("no keys");
        }
        const { signed, grant } = sandbox.grant("DB_PASSWORD", { kind: "window", programs: ["FortiClient.exe"], anyField: false });
        const sealed = seal({ key: keys.seal.publicKey }, "sandbox-held-value", { kind: "type", sandbox: sandbox.url, secret: "DB_PASSWORD", nonce: grant.nonce });
        expect(await h.keyring.handle({ op: "type", input: { grant: signed, sealed } })).toMatchObject({ ok: true, asked: false });
        expect(h.window.typed).toEqual([{ value: "sandbox-held-value", program: "FortiClient.exe" }]);
        h.window.focus = { program: "chrome.exe", path: "C:\\chrome.exe", field: "password" };
        const second = sandbox.grant("DB_PASSWORD", { kind: "window", programs: ["FortiClient.exe"], anyField: false });
        const again = seal({ key: keys.seal.publicKey }, "sandbox-held-value", { kind: "type", sandbox: sandbox.url, secret: "DB_PASSWORD", nonce: second.grant.nonce });
        expect(await h.keyring.handle({ op: "type", input: { grant: second.signed, sealed: again } })).toMatchObject({ ok: false, code: "guard" });
    });

    test("a relay seals to the other computer, which types it under a grant with the same nonce", async () => {
        const sandbox = fakeSandbox();
        const a = keyringHarness([sandbox]);
        const b = keyringHarness([sandbox]);
        await withSharedEntry(a, sandbox.url, "each-use");
        await b.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        // B learns the sandbox's keys the way it does in practice: by being shared something.
        await b.keyring.handle({ op: "add", name: "B_OWN", sealed: sealForKeyring(await inboxKey(b), "B_OWN", "b-own-value-xx"), rules: passwordRules(), replace: false });
        await b.keyring.handle({ op: "share", name: "B_OWN", sandbox: sandbox.url, machine: "omen", mode: "each-use" });
        const bSeal = b.files.keys?.seal.publicKey ?? "";
        const relay = sandbox.grant("VPN_FORTI", { kind: "relay", sealTo: bSeal, toMachine: "omen" });
        const released = await a.keyring.handle({ op: "release", grant: relay.signed });
        const typeGrant = sandbox.grant("VPN_FORTI", { kind: "window", programs: ["FortiClient.exe"], anyField: false }, { nonce: relay.grant.nonce });
        expect(await b.keyring.handle({ op: "type", input: { grant: typeGrant.signed, sealed: sealedOf(released) } })).toMatchObject({ ok: true });
        expect(b.window.typed).toEqual([{ value: SECRET, program: "FortiClient.exe" }]);
    });
});

describe("inbox and copies", () => {
    test("a value sent while locked waits, and the next unlock takes it in shared back", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const inbox = await inboxKey(h);
        await h.keyring.handle({ op: "lock" });
        const sealed = seal(inbox, "kept-on-my-computer", { kind: "inbox", sandbox: sandbox.url, secret: "API_KEY" });
        expect(await h.keyring.handle({ op: "inbox", item: { name: "API_KEY", sealed, mode: "each-use", kind: "password", programs: [], hosts: [], sandbox: sandbox.url } })).toEqual({ ok: true, pending: true });
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { pendingInbox: 1 } });
        const unlocked = await h.keyring.handle({ op: "unlock", minutes: 5 });
        expect(unlocked.ok).toBe(true);
        expect(h.person.asked.at(-1)?.message).toContain("API_KEY");
        expect(h.keyring.shares(sandbox.url)).toMatchObject({ ok: true, pointers: [{ name: "API_KEY", mode: "each-use" }] });
        const released = await h.keyring.handle({ op: "release", grant: sandbox.grant("API_KEY", { kind: "sandbox", lane: "code" }).signed });
        expect(released.ok).toBe(true);
    });

    test("a copy is sealed to its sandbox, and follows a new value", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "copy");
        const copies = await h.keyring.handle({ op: "copies", sandbox: sandbox.url });
        if (!copies.ok || !("copies" in copies)) {
            throw new Error("no copies");
        }
        const [copy] = copies.copies;
        expect(copy?.name).toBe("VPN_FORTI");
        expect(copy === undefined ? "" : unseal(sandbox.seal, copy.sealed, { kind: "copy", sandbox: sandbox.url, secret: "VPN_FORTI", updatedAt: copy.updatedAt })).toBe(SECRET);
    });
});

describe("askpass", () => {
    test("answers the prompt its matcher fits, asking each time unless told to remember", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use", passwordRules({ askpass: ["ssh:radar@10.0.0.5"], askpassRememberMinutes: 0 }));
        expect(await h.keyring.handle({ op: "askpass", prompt: "radar@10.0.0.5's password: " })).toEqual({ ok: true, value: SECRET });
        expect(await h.keyring.handle({ op: "askpass", prompt: "radar@10.0.0.5's password: " })).toEqual({ ok: true, value: SECRET });
        expect(h.person.asked).toHaveLength(2);
        // Nothing answers root's prompt: the type-once box opens, and closing it is a no.
        expect(await h.keyring.handle({ op: "askpass", prompt: "root@10.0.0.5's password: " })).toMatchObject({ ok: false, code: "declined" });
        expect(h.person.boxes.at(-1)?.title).toContain("root@10.0.0.5");
    });

    test("remembers an answer for the minutes the entry says, only while unlocked", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use", passwordRules({ askpass: ["sudo"], askpassRememberMinutes: 5 }));
        await h.keyring.handle({ op: "unlock", minutes: 30 });
        h.person.asked.length = 0;
        await h.keyring.handle({ op: "askpass", prompt: "[sudo] password for radar: " });
        await h.keyring.handle({ op: "askpass", prompt: "[sudo] password for radar: " });
        expect(h.person.asked).toHaveLength(1);
        h.clock.now += 6 * 60_000;
        await h.keyring.handle({ op: "askpass", prompt: "[sudo] password for radar: " });
        expect(h.person.asked).toHaveLength(2);
    });
});

describe("sync", () => {
    test("two paired keyrings keep one set of entries, removals included", async () => {
        const a = keyringHarness([]);
        const b = keyringHarness([]);
        await a.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        await b.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const aState = await a.keyring.handle({ op: "sync-state" });
        const bState = await b.keyring.handle({ op: "sync-state" });
        if (!aState.ok || !("sync" in aState) || !bState.ok || !("sync" in bState)) {
            throw new Error("no sync state");
        }
        await a.keyring.handle({ op: "sync-pair", pair: { peer: { device: "omen", key: bState.sync.key }, self: "rog" } });
        await b.keyring.handle({ op: "sync-pair", pair: { peer: { device: "rog", key: aState.sync.key }, self: "omen" } });
        await a.keyring.handle({ op: "add", name: "SHARED", sealed: sealForKeyring(await inboxKey(a), "SHARED", "synced-value-1"), rules: passwordRules(), replace: false });
        const outbox = syncItems(await a.keyring.handle({ op: "sync-outbox" }));
        expect(JSON.stringify(outbox)).not.toContain("synced-value-1");
        expect(await b.keyring.handle({ op: "sync-deliver", deliver: { items: outbox } })).toMatchObject({ ok: true, accepted: outbox.length });
        expect(b.keyring.list()).toMatchObject({ ok: true, entries: [{ name: "SHARED" }] });
        a.clock.now += 1000;
        await a.keyring.handle({ op: "remove", name: "SHARED" });
        const second = syncItems(await a.keyring.handle({ op: "sync-outbox" }));
        await b.keyring.handle({ op: "sync-deliver", deliver: { items: second } });
        expect(b.keyring.list()).toMatchObject({ ok: true, entries: [] });
        // Removed on the other computer, it is kept in this one's Recently deleted too.
        expect(await b.keyring.handle({ op: "recently-deleted" })).toMatchObject({ ok: true, items: [{ entry: { name: "SHARED" } }] });
    });

    test("items from a keyring that is not paired are counted out", async () => {
        const a = keyringHarness([]);
        const stranger = keyringHarness([]);
        await a.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        await stranger.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const aState = await a.keyring.handle({ op: "sync-state" });
        if (!aState.ok || !("sync" in aState)) {
            throw new Error("no sync state");
        }
        await stranger.keyring.handle({ op: "sync-pair", pair: { peer: { device: "rog", key: aState.sync.key }, self: "evil" } });
        await stranger.keyring.handle({ op: "add", name: "PLANTED", sealed: sealForKeyring(await inboxKey(stranger), "PLANTED", "planted-value"), rules: passwordRules(), replace: false });
        const outbox = syncItems(await stranger.keyring.handle({ op: "sync-outbox" }));
        expect(await a.keyring.handle({ op: "sync-deliver", deliver: { items: outbox } })).toEqual({ ok: true, accepted: 0 });
    });
});

describe("post-quantum boxes and the no-downgrade rule", () => {
    const syncStateOf = async (h: Harness) => {
        const state = await h.keyring.handle({ op: "sync-state" });
        if (!state.ok || !("sync" in state)) {
            throw new Error("no sync state");
        }
        return state.sync;
    };

    test("publishes the post-quantum halves of its seal, inbox and sync keys once set up", async () => {
        const h = keyringHarness([]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const state = await h.keyring.handle({ op: "state" });
        const keys = state.ok && "state" in state ? state.state.keys : undefined;
        expect([keys?.sealPq, keys?.inboxPq].map((key) => key?.length)).toEqual([2134, 2134]);
        expect(keys === undefined ? false : pqKeyFits(keys.seal, keys.sealPq ?? "") && pqKeyFits(keys.inbox, keys.inboxPq ?? "")).toBe(true);
        expect((await syncStateOf(h)).keyPq).toHaveLength(2134);
    });

    test("a sandbox pinned before it showed a post-quantum key has it pinned from its own address at the next release", async () => {
        const clock = { now: Date.now() };
        const sandbox = fakeSandbox(undefined, () => clock.now);
        const h = keyringHarness([sandbox]);
        h.clock.now = clock.now;
        await withSharedEntry(h, sandbox.url, "each-use");
        const first = sealedOf(await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed }));
        expect(first.suite).toBeUndefined();
        sandbox.showsPq = true;
        // Asked again only after a while: an older sandbox costs one fetch now and then.
        clock.now += 11 * 60_000;
        h.clock.now = clock.now;
        const { signed, grant } = sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" });
        const hybrid = sealedOf(await h.keyring.handle({ op: "release", grant: signed }));
        expect(hybrid.suite).toBe("hkem/1");
        expect(unseal(sandbox.seal, hybrid, { kind: "release", sandbox: sandbox.url, secret: "VPN_FORTI", nonce: grant.nonce })).toBe(SECRET);
        expect(h.files.keys?.sandboxes[sandbox.url]?.sealPq).toBe(pqPublicKey(sandbox.seal));
    });

    test("a copy to a sandbox that showed a post-quantum key at sharing is hybrid", async () => {
        const sandbox = fakeSandbox();
        sandbox.showsPq = true;
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "copy");
        const copies = await h.keyring.handle({ op: "copies", sandbox: sandbox.url });
        expect(copies).toMatchObject({ ok: true, copies: [{ name: "VPN_FORTI", sealed: { suite: "hkem/1" } }] });
    });

    test("the inbox refuses a classical item from a sandbox once it has sent a hybrid one", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const inbox = await inboxKey(h);
        const item = (name: string, to: SealRecipient) => ({
            name,
            sealed: seal(to, `${name.toLowerCase()}-value`, { kind: "inbox", sandbox: sandbox.url, secret: name }),
            mode: "each-use" as const,
            kind: "password" as const,
            programs: [],
            hosts: [],
            sandbox: sandbox.url,
        });
        expect(await h.keyring.handle({ op: "inbox", item: item("CLASSICAL_FIRST", { key: inbox.key }) })).toEqual({ ok: true, pending: false });
        expect(await h.keyring.handle({ op: "inbox", item: item("HYBRID_NEXT", inbox) })).toEqual({ ok: true, pending: false });
        expect(h.files.keys?.sandboxes[sandbox.url]?.hybridSince).toBe(h.clock.now);
        expect(await h.keyring.handle({ op: "inbox", item: item("CLASSICAL_AFTER", { key: inbox.key }) })).toMatchObject({ ok: false, code: "bad-grant" });
    });

    test("a pair made by X25519 key alone takes the peer's post-quantum key unasked while unlocked, then syncs hybrid only", async () => {
        const a = keyringHarness([]);
        const b = keyringHarness([]);
        await a.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        await b.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false });
        const [aSync, bSync] = [await syncStateOf(a), await syncStateOf(b)];
        await a.keyring.handle({ op: "sync-pair", pair: { peer: { device: "omen", key: bSync.key }, self: "rog" } });
        await b.keyring.handle({ op: "sync-pair", pair: { peer: { device: "rog", key: aSync.key }, self: "omen" } });
        a.person.asked.length = 0;
        expect(await a.keyring.handle({ op: "sync-pair", pair: { peer: { device: "omen", key: bSync.key, keyPq: bSync.keyPq }, self: "rog" } })).toEqual({ ok: true });
        expect(a.person.asked).toEqual([]);
        expect((await syncStateOf(a)).peers).toMatchObject([{ device: "omen", keyPq: bSync.keyPq }]);
        await a.keyring.handle({ op: "add", name: "SHARED", sealed: sealForKeyring(await inboxKey(a), "SHARED", "synced-value-2"), rules: passwordRules(), replace: false });
        const outbox = syncItems(await a.keyring.handle({ op: "sync-outbox" }));
        expect(outbox.map((item) => item.sealed.suite)).toEqual(outbox.map(() => "hkem/1"));
        expect(await b.keyring.handle({ op: "sync-deliver", deliver: { items: outbox } })).toMatchObject({ ok: true, accepted: outbox.length });
        // From then on b turns away a classical item claiming to be from a.
        const forged = { from: aSync.key, to: bSync.key, revision: 99, sealed: seal({ key: bSync.key }, "{}", { kind: "sync", account: aSync.key, device: bSync.key, revision: 99 }) };
        expect(await b.keyring.handle({ op: "sync-deliver", deliver: { items: [forged] } })).toEqual({ ok: true, accepted: 0 });
    });
});

describe("post-quantum grants (hsig/1) and the no-downgrade rule", () => {
    const releaseOf = async (h: Harness, sandbox: ReturnType<typeof fakeSandbox>) =>
        await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed });

    test("says in its state that it checks a grant's hsig/1 signature", async () => {
        const h = keyringHarness([]);
        const state = await h.keyring.handle({ op: "state" });
        expect(state.ok && "state" in state ? state.state.grantSigs : undefined).toEqual(["hsig/1"]);
    });

    test("pins the sandbox's hsig/1 key at sharing, shows the fingerprint over both keys, and then takes only hybrid grants", async () => {
        const sandbox = fakeSandbox();
        sandbox.showsSignPq = true;
        const h = keyringHarness([sandbox]);
        expect(await h.keyring.handle({ op: "setup", passphrase: "correct horse battery staple", hello: false })).toEqual({ ok: true });
        expect(await h.keyring.handle({ op: "add", name: "VPN_FORTI", sealed: sealForKeyring(await inboxKey(h), "VPN_FORTI", SECRET), rules: passwordRules(), replace: false })).toEqual({ ok: true });
        const shared = await h.keyring.handle({ op: "share", name: "VPN_FORTI", sandbox: sandbox.url, machine: "rog", mode: "each-use" });
        const fingerprint = keyFingerprint(sandbox.sign.publicKey, signPqPublicKey(sandbox.sign));
        expect(shared).toEqual({ ok: true, fingerprint });
        expect(h.person.asked.at(-1)?.message).toContain(fingerprint);
        expect(h.files.keys?.sandboxes[sandbox.url]?.signPq).toBe(signPqPublicKey(sandbox.sign));
        // A grant with only its Ed25519 signature: the sandbox's own key, refused all the same once hsig/1 is pinned.
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: false, code: "bad-grant", refusal: expect.stringContaining("no post-quantum signature") });
        sandbox.signsPq = true;
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: true });
    });

    test("a sandbox pinned before it showed an hsig/1 key has it pinned from its own address, and from then on must sign with it", async () => {
        const clock = { now: Date.now() };
        const sandbox = fakeSandbox(undefined, () => clock.now);
        const h = keyringHarness([sandbox]);
        h.clock.now = clock.now;
        await withSharedEntry(h, sandbox.url, "each-use");
        // An old pairing: classical grants go through, and a hybrid one is read as one (its `sigPq` checked by nothing).
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: true });
        sandbox.signsPq = true;
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: true });
        sandbox.showsSignPq = true;
        clock.now += 11 * 60_000;
        h.clock.now = clock.now;
        // The release that finds it completes the pin (its Ed25519 half is the pinned key), keys.json included.
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: true });
        expect(h.files.keys?.sandboxes[sandbox.url]?.signPq).toBe(signPqPublicKey(sandbox.sign));
        sandbox.signsPq = false;
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: false, code: "bad-grant" });
    });

    test("sharing again with a sandbox that no longer shows its hsig/1 key keeps the one pinned", async () => {
        const sandbox = fakeSandbox();
        sandbox.showsSignPq = true;
        sandbox.signsPq = true;
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        sandbox.showsSignPq = false;
        expect(await h.keyring.handle({ op: "share", name: "VPN_FORTI", sandbox: sandbox.url, machine: "rog", mode: "while-here" })).toMatchObject({ ok: true });
        expect(h.files.keys?.sandboxes[sandbox.url]?.signPq).toBe(signPqPublicKey(sandbox.sign));
        sandbox.signsPq = false;
        expect(await releaseOf(h, sandbox)).toMatchObject({ ok: false, code: "bad-grant" });
    });
});

test("a sandbox named with a trailing slash in one place and without it in another is the same sandbox", async () => {
    const sandbox = fakeSandbox("https://a1b2c3d4e5f6.intentic.dev");
    const h = keyringHarness([sandbox, { ...sandbox, url: `${sandbox.url}/` }]);
    await withSharedEntry(h, `${sandbox.url}/`, "each-use");
    expect(h.keyring.shares(sandbox.url)).toMatchObject({ ok: true, pointers: [{ name: "VPN_FORTI" }] });
    expect(await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }).signed })).toMatchObject({ ok: true });
});

describe("an unlock kept across restarts", () => {
    const DAY = 86_400_000;

    test("lasts 30 days by default, survives a restart of the service, and asks nobody after it", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "while-here");
        const unlocked = await h.keyring.handle({ op: "unlock", minutes: 60 });
        expect(unlocked).toEqual({ ok: true, unlockedUntil: h.clock.now + 30 * DAY });
        expect(h.person.asked.at(-1)?.message).toContain("For 30 days, also after a restart,");
        expect(h.standing.kept?.until).toBe(h.clock.now + 30 * DAY);
        h.person.asked.length = 0;
        h.clock.now += 3 * DAY;
        h.restart();
        const state = await h.keyring.handle({ op: "state" });
        expect(state).toMatchObject({ ok: true, state: { locked: false } });
        expect(await h.keyring.handle({ op: "release", grant: sandbox.grant("VPN_FORTI", { kind: "sandbox", lane: "shell" }, { issuedAt: h.clock.now, expiresAt: h.clock.now + 60_000 }).signed })).toMatchObject({ ok: true, asked: false });
        expect(h.person.asked).toHaveLength(0);
        expect(h.audit.some((record) => record.op === "unlock" && record.how === "kept")).toBe(true);
    });

    test("ends when its time is up, restart or not", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 60 });
        h.clock.now += 31 * DAY;
        h.restart();
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { locked: true } });
    });

    test("Lock forgets it: after a restart the vault is locked and the next unlock asks", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 60 });
        await h.keyring.handle({ op: "lock" });
        expect(h.standing.kept).toBeUndefined();
        h.restart();
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { locked: true } });
    });

    test("locking after minutes keeps nothing across a restart, and shortens the unlock running now", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 60 });
        h.person.asked.length = 0;
        const changed = await h.keyring.handle({ op: "set-settings", patch: { keepUnlockedDays: 0, autoLockMinutes: 15 } });
        expect(changed).toMatchObject({ ok: true, settings: { keepUnlockedDays: 0 } });
        // Keeping it for less lets nothing in, so nobody was asked.
        expect(h.person.asked).toHaveLength(0);
        expect(h.standing.kept).toBeUndefined();
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { unlockedUntil: h.clock.now + 15 * 60_000 } });
        h.restart();
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { locked: true } });
    });

    test("keeping it longer asks the person, and then runs from now", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 60 });
        h.person.asked.length = 0;
        expect(await h.keyring.handle({ op: "set-settings", patch: { keepUnlockedDays: 3650 } })).toMatchObject({ ok: true });
        expect(h.person.asked.map((asked) => asked.message)).toEqual(["This change stays unlocked until you lock it, also after a restart."]);
        expect(h.standing.kept?.until).toBe(h.clock.now + 3650 * DAY);
    });

    test("a change of anything else leaves the unlock as it was", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        const unlocked = await h.keyring.handle({ op: "unlock", minutes: 60 });
        h.clock.now += DAY;
        await h.keyring.handle({ op: "set-settings", patch: { neverSave: [{ kind: "site", host: "bank.example.com" }] } });
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { unlockedUntil: unlocked.ok && "unlockedUntil" in unlocked ? unlocked.unlockedUntil : 0 } });
    });

    test("a kept key that does not open this vault is forgotten, and the vault stays locked", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        await h.keyring.handle({ op: "unlock", minutes: 60 });
        h.standing.kept = { key: Buffer.alloc(32, 7), until: h.clock.now + DAY };
        h.restart();
        expect(await h.keyring.handle({ op: "state" })).toMatchObject({ ok: true, state: { locked: true } });
        expect(h.standing.kept).toBeUndefined();
    });

    test("settings from a vault made before the two times existed read as the defaults", async () => {
        const sandbox = fakeSandbox();
        const h = keyringHarness([sandbox]);
        await withSharedEntry(h, sandbox.url, "each-use");
        expect(await h.keyring.handle({ op: "settings" })).toMatchObject({ ok: true, settings: { keepUnlockedDays: 30, askAgainMinutes: 10 } });
    });
});
