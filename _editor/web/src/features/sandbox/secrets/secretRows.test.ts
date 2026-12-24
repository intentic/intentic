// Pins credential naming inherited from its card, the split between owner-set values and box-only credentials,
// and that this tab never surfaces another page's errand.
import type { ExtensionManifest } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { isUnused, matchesSecret, type SecretSources, secretRow, secretRows } from "./secretRows";

const entry = (over: Partial<SecretInventoryEntry> & Pick<SecretInventoryEntry, `key` | `kind`>): SecretInventoryEntry => ({
    status: `set`,
    storedAt: `the sandbox`,
    revealable: true,
    ...over,
});

const capability = (id: string, kind: string, config: Record<string, string> = {}): CapabilitySummary =>
    ({ id, kind, status: { state: `active` }, config }) as CapabilitySummary;

const extension = (name: string, manifest: Partial<ExtensionManifest>): ExtensionSummary =>
    ({ id: `intentic.${name}`, manifest: { publisher: `intentic`, name, version: `1.0.0`, ...manifest } }) as ExtensionSummary;

const connectors = extension(`connectors`, {
    contributes: {
        capabilities: [{ kind: `browser`, id: `reddit`, catalog: { name: `Reddit`, logo: `reddit`, description: ``, category: `communication` } }],
    } as ExtensionManifest[`contributes`],
});

const sources = (over: Partial<SecretSources> = {}): SecretSources => ({ capabilities: [], extensions: [], ...over });

it(`keeps a credential whose connection has gone, rather than dropping it from an inventory`, () => {
    const row = secretRow(entry({ key: `stripe`, kind: `capability`, status: `connected` }), sources());
    expect(row.title).toBe(`stripe`);
    expect(row.group).toBe(`credential`);
});

it(`splits what the owner keeps from what merely lives in the box`, () => {
    const groups = [
        entry({ key: `SPARE`, kind: `env` }),
        entry({ key: `claude:acc`, kind: `provider`, label: `Claude · you@example.com`, status: `connected`, revealable: false }),
    ].map((secret) => secretRow(secret, sources()));
    expect(groups.map((row) => row.group)).toEqual([`yours`, `provider`]);
    // Only the owner's own values are removable; provider rows never are.
    expect(groups.map((row) => row.removable)).toEqual([true, false]);
    expect(groups.map((row) => row.editable)).toEqual([true, false]);
});

it(`finds a credential by the things its row actually shows`, () => {
    const row = secretRow(entry({ key: `reddit-work`, kind: `capability`, status: `connected` }), {
        capabilities: [capability(`reddit-work`, `browser`, { platform: `reddit`, account: `u/work` })],
        extensions: [connectors],
    });
    // Matches on the brand and handle, neither of which appears in the stored key.
    expect(matchesSecret(row, `reddit`, `all`)).toBe(true);
    expect(matchesSecret(row, `u/work`, `all`)).toBe(true);
    // A credential's status is never `missing`; the Missing scope should exclude it.
    expect(matchesSecret(row, ``, `missing`)).toBe(false);
});

it(`offers a gate only where there is something to release, and forces conversation scope on a mounted account`, () => {
    // Nothing to release: an unset value, or an AI subscription (would gate every turn).
    expect(secretRow(entry({ key: `SPARE`, kind: `env`, status: `missing` }), sources()).gateSubject).toBeUndefined();
    expect(secretRow(entry({ key: `claude:default`, kind: `provider`, revealable: false }), sources()).gateSubject).toBeUndefined();
    // A stored value is released one use at a time.
    const stored = secretRow(entry({ key: `DATABASE_URL`, kind: `env` }), sources());
    expect([stored.gateSubject, stored.mountedForTurn]).toEqual([`DATABASE_URL`, false]);
    // A signed-in browser is mounted for the whole turn; the daemon forces conversation scope
    // (secrets/credential-grants.ts).
    const browser = secretRows([entry({ key: `reddit`, kind: `capability`, status: `connected` })], {
        capabilities: [capability(`reddit`, `browser`, { platform: `reddit` })],
        extensions: [connectors],
    })[0];
    expect([browser?.gateSubject, browser?.mountedForTurn]).toEqual([`reddit`, true]);
    // A connector credential is spent at an exit, like a stored secret, so scope stays a choice.
    const connector = secretRows([entry({ key: `github`, kind: `capability`, status: `connected` })], {
        capabilities: [capability(`github`, `cli`, { provider: `github` })],
        extensions: [connectors],
    })[0];
    expect([connector?.gateSubject, connector?.mountedForTurn]).toEqual([`github`, false]);
});

// A pointer to a keyring entry on one of the owner's computers: its own group, named by the computer and the share, never
// editable or removable here, and said to be unusable only where its share makes that true.
const kept = (device: NonNullable<SecretInventoryEntry[`device`]>, over: Partial<SecretInventoryEntry> = {}): SecretInventoryEntry =>
    entry({ key: `VPN_PASSWORD`, kind: `device`, storedAt: `the keyring on rog`, revealable: false, device, ...over });

it(`says a kept secret cannot be used only where its share makes that true`, () => {
    const offline = secretRow(kept({ machine: `rog`, mode: `while-here`, online: false, source: `keyring` }), sources());
    expect(offline.state?.label).toBe(`Offline`);
    expect(offline.note).toBe(`rog is offline: this cannot be used until it answers`);
    const locked = secretRow(kept({ machine: `rog`, mode: `while-here`, online: true, locked: true, source: `keyring` }), sources());
    expect([locked.state?.label, locked.note]).toEqual([`Locked`, `rog is locked: each use asks there`]);
    // Asking each time asks whether locked or not; a copy lives here and works with the computer off.
    const eachUse = secretRow(kept({ machine: `rog`, mode: `each-use`, online: true, locked: true, source: `keyring` }), sources());
    expect(eachUse.note).toBeUndefined();
    const copy = secretRow(kept({ machine: `rog`, mode: `copy`, online: false, source: `keyring` }), sources());
    expect([copy.state, copy.note, copy.detail]).toEqual([undefined, undefined, `rog · copy kept here`]);
    // Sorted with what needs a look first, inside its group.
    const rows = secretRows([kept({ machine: `rog`, mode: `copy`, online: true, source: `keyring` }, { key: `A_FIRST` }), kept({ machine: `rog`, mode: `while-here`, online: false, source: `keyring` }, { key: `Z_LAST` })], sources());
    expect(rows.map((one) => one.entry.key)).toEqual([`Z_LAST`, `A_FIRST`]);
});

it(`offers Type into… and a program list only for a value stored under a name the route takes`, () => {
    const stored = secretRow(entry({ key: `DATABASE_URL`, kind: `env` }), sources());
    expect([stored.typeable, stored.programsHere]).toEqual([true, true]);
    // Nothing to type yet, a model account's credential, a connection's: none of them.
    expect(secretRow(entry({ key: `SPARE`, kind: `env`, status: `missing` }), sources()).typeable).toBe(false);
    expect(secretRow(entry({ key: `claude:acc`, kind: `provider`, revealable: false }), sources()).typeable).toBe(false);
    expect(secretRow(entry({ key: `github`, kind: `capability`, status: `connected` }), sources()).typeable).toBe(false);
    // A keyring name may carry a dot, which the Type into… route's name rule refuses.
    expect(secretRow(kept({ machine: `rog`, mode: `each-use`, online: true, source: `keyring` }, { key: `vpn.password` }), sources()).typeable).toBe(false);
});

it(`owes attention for a value too short to hide, and offers one-press replacement only for a value a person set here`, () => {
    const yours = secretRow(entry({ key: `ROOT_PASSWORD`, kind: `env`, tooShort: [`ROOT_PASSWORD`] }), sources());
    expect(yours.attention).toBe(true);
    expect(yours.note).toBe(`too short to hide from the model`);
    expect(yours.tooShort).toEqual({ names: [`ROOT_PASSWORD`], replaceable: true });
    expect(matchesSecret(yours, `too short`, `all`)).toBe(true);
    // A connection's password must match its account, so it is changed there first.
    const account = secretRow(entry({ key: `identity`, kind: `capability`, status: `connected`, tooShort: [`identity/password`] }), sources());
    expect(account.tooShort).toEqual({ names: [`identity/password`], replaceable: false });
    expect(secretRow(entry({ key: `LONG_ENOUGH`, kind: `env` }), sources()).tooShort).toBeUndefined();
});

it(`counts as unused a value nobody spent in a month, never a missing one or a mounted account's`, () => {
    const now = 100 * 24 * 3_600_000;
    const spent = (daysAgo: number) => ({ at: now - daysAgo * 24 * 3_600_000, lane: `shell` as const });
    const stale = secretRow(entry({ key: `OLD`, kind: `env`, lastUse: spent(40) }), sources());
    const fresh = secretRow(entry({ key: `NEW`, kind: `env`, lastUse: spent(2) }), sources());
    const never = secretRow(entry({ key: `NEVER`, kind: `env` }), sources());
    const missing = secretRow(entry({ key: `GONE`, kind: `env`, status: `missing` }), sources());
    expect([stale, fresh, never, missing].map((row) => isUnused(row, now))).toEqual([true, false, true, false]);
    expect(matchesSecret(stale, ``, `unused`, now)).toBe(true);
    expect(matchesSecret(fresh, ``, `unused`, now)).toBe(false);
});
