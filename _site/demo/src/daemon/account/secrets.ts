import { refuse } from "@intentic/contract-serve";
import type { SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import type { CredentialGate,
    CredentialGateKind,
    CredentialPolicy,
    CredentialPolicySet,
    SecretHostGuard,
    SecretInventoryEntry,
    SecretProgramGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { SECRET_MASK_MIN, type SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { type SecretGroupPick, withSecretGroups } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import { STATE_DIR } from "@intentic/constants";

import { demoCapabilities } from "../../fixture/sandbox";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";
import { demoWants } from "./wants";

type BrokerRule = CredentialPolicy[`rules`][number];

// The Secrets page's store: values the owner keeps, the connections' own credentials, and the rules on each (who
// releases it, where it may go, what it may be typed into, how a connection hands it over), so every state an open
// secret can show is reachable and every editor on it saves for real, for this page load.

const HOUR = 3_600_000;

const values = new Map<string, string>([
    [`DATABASE_URL`, `postgres://shop:hunter2@db.internal:5432/shop`],
    [`SENTRY_DSN`, `https://o1.ingest.sentry.io/api/678/envelope/?sentry_key=4f0c2e`],
    [`STRIPE_WEBHOOK_SECRET`, `whsec_5f2d8c1a9b7e4f60`],
    [`GITLAB_LAN_TOKEN`, `${"glpat-"}xY7mQ2vR9kL4nT8wZ1aB`],
    [`VPN_PASSWORD`, `correct horse battery staple`],
    // Too short to mask everywhere: the Secrets page warns on it and offers a random replacement.
    [`ROUTER_PASSWORD`, `admin42`],
    [`SESSION_SECRET`, `9c1f7e2a4b6d8e0f1a3c5e7b9d2f4a6c`],
    [`github`, `ghp_demo0000000000000000000000000000`],
    [`postgres`, `postgres://shop@db.internal/shop`],
    [`sentry`, `sntrys_demo`],
    [`discord`, `MTA5.demo.token`],
    [`stripe`, `sk_live_demo`],
    // (2026-12-16) Enough to group the way a sandbox in use groups (policy/secrets/secret-groups.ts): one stack's names, one API's
    // tokens under two spellings, a password named after a computer, three signed-in accounts owing one thing.
    [`ANTHROPIC_API_KEY`, `sk-ant-api03-demo-4f0c2e9b7a1d`],
    [`CLAUDE_CODE_OAUTH_TOKEN`, `sk-ant-oat01-demo-9c1f7e2a4b6d`],
    [`GH_RELEASE_TOKEN`, `${"ghp_"}demoRelease7Yx2Qv9Lm4`],
    [`SHOP_REDIS_URL`, `redis://:demo-pass@cache.internal:6379/0`],
    [`SHOP_MAIL_API_KEY`, `re_demo_5f2d8c1a9b7e4f60`],
    [`BUILD_BOX_ROOT_PASSWORD`, `build box root password`],
    [`ANDROID_KEYSTORE_PASSWORD`, `keystore-demo-0f1a3c5e`],
    [`brand`, `hunter22`],
    [`x-brand`, `acme1234`],
    [`reddit`, `r3ddit!`],
    [`ops-box`, `-----BEGIN OPENSSH PRIVATE KEY-----demo`],
]);

// The shop's API, deployed by the Deployments extension: the names its grant lets it receive.
const stackGrants = [
    { stack: `shop-api`, secrets: [`DATABASE_URL`, `SENTRY_DSN`, `STRIPE_WEBHOOK_SECRET`, `SESSION_SECRET`, `SHOP_REDIS_URL`, `SHOP_MAIL_API_KEY`] },
];
// Groups the visitor picked with Move to…, for this page load.
const picks = new Map<string, SecretGroupPick>();
// How a few of them came to be here: one an agent asked for on a card, one it generated.
const abouts = new Map<string, SecretAbout>();

const gates: CredentialGate[] = [{ subject: `VPN_PASSWORD`, kind: `secret`, approvers: [`ada@acme.dev`, `jo@acme.dev`], scope: `use` }];

const hosts = new Map<string, SecretHostGuard>([
    [`STRIPE_WEBHOOK_SECRET`, { subject: `STRIPE_WEBHOOK_SECRET`, kind: `secret`, guard: true, hosts: [`api.stripe.com`], source: `owner` }],
    [`ANTHROPIC_API_KEY`, { subject: `ANTHROPIC_API_KEY`, kind: `secret`, guard: true, hosts: [`api.anthropic.com`], source: `owner` }],
    [`CLAUDE_CODE_OAUTH_TOKEN`, { subject: `CLAUDE_CODE_OAUTH_TOKEN`, kind: `secret`, guard: true, hosts: [`api.anthropic.com`], source: `owner` }],
    [`GH_RELEASE_TOKEN`, { subject: `GH_RELEASE_TOKEN`, kind: `secret`, guard: true, hosts: [`api.github.com`, `uploads.github.com`], source: `owner` }],
    [`github`, { subject: `github`, kind: `capability`, guard: true, hosts: [`api.github.com`, `*.githubusercontent.com`], source: `connector` }],
]);

const programs = new Map<string, Omit<SecretProgramGuard, `subject`>>([
    [`VPN_PASSWORD`, { programs: [`FortiClient.exe`], packages: [`com.fortinet.forticlient`], anyField: false }],
]);

const CONNECTOR_RULES = {
    github: [
        { action: `deny`, methods: [`DELETE`], paths: [`/repos/*/*`], why: `Never delete a repository` },
        { action: `ask`, methods: [`PUT`, `PATCH`], paths: [`/repos/*/*/branches/*/protection`], why: `Branch protection is yours` },
    ],
    stripe: [{ action: `ask`, methods: [`POST`], paths: [`/v1/refunds`], why: `Refunds move money` }],
} satisfies Readonly<Record<string, BrokerRule[]>>;
const connectorRules = (subject: string): BrokerRule[] => (subject === `github` || subject === `stripe` ? CONNECTOR_RULES[subject] : []);
const policies = new Map<string, Omit<CredentialPolicy, `subject`>>([
    [`github`, { delivery: `gateway`, rules: CONNECTOR_RULES.github, rulesFrom: `connector` }],
    [`stripe`, { delivery: `gateway`, rules: CONNECTOR_RULES.stripe, rulesFrom: `connector` }],
    [`postgres`, { delivery: `direct`, rules: [], rulesFrom: `connector` }],
]);

const removed = new Set<string>();

// Names added this page load, kept with the owner's own: ones the sandbox made (`secrets generate`, the Secrets page's
// Generate) and ones the visitor set by hand under a name the fixture does not already list.
const addedKeys = new Set<string>();

const ALPHABETS = {
    hex: `0123456789abcdef`,
    base64url: `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_`,
    alnum: `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789`,
};

// A random value of the asked strength, spelled the asked way; only its length ever leaves this module.
const randomValue = (bytes: number, format: keyof typeof ALPHABETS): string => {
    const alphabet = ALPHABETS[format];
    const random = crypto.getRandomValues(new Uint8Array(format === `hex` ? bytes * 2 : Math.ceil((bytes * 4) / 3)));
    return [...random].map((byte) => alphabet[byte % alphabet.length]).join(``);
};

// Connections added on the Capabilities page this page load: their credentials join the inventory as the vault's.
const addedConnections = new Set<string>();

/** A connection's credential, stored or replaced (an add with a key, the Secrets page's edit of a connection). */
export const vaultConnection = (id: string, value: string | undefined): void => {
    addedConnections.add(id);
    removed.delete(id);
    if (value !== undefined) {
        values.set(id, value);
    }
};

/** A removed connection takes its credential with it. */
export const forgetConnection = (id: string): void => {
    values.delete(id);
    addedConnections.delete(id);
    removed.add(id);
};

const joined = (entry: SecretInventoryEntry): SecretInventoryEntry => {
    const row: SecretInventoryEntry = { ...entry };
    const gate = gates.find((held) => held.subject === entry.key);
    if (gate !== undefined) {
        row.gate = { approvers: gate.approvers, scope: gate.scope };
    }
    const host = hosts.get(entry.key);
    if (host !== undefined) {
        row.hosts = { guard: host.guard, list: host.hosts, source: host.source };
    }
    const program = programs.get(entry.key);
    if (program !== undefined && entry.kind !== `capability`) {
        row.programs = { ...program, source: `owner` };
    }
    const policy = policies.get(entry.key);
    if (policy !== undefined) {
        row.credential = policy;
    }
    return row;
};

// The sandbox's own store for the owner's values: a path, so the open row shows how one wraps.
const OWN_STORE = `${STATE_DIR}/secrets/auth/sandbox-secrets.json`;

const base = (now: number): SecretInventoryEntry[] => [
    ...[...new Set([`github`, `postgres`, `sentry`, `discord`, `stripe`, `brand`, `x-brand`, `reddit`, `ops-box`, ...addedConnections])].map((key) => {
        const entry: SecretInventoryEntry = {
            key,
            kind: `capability`,
            status: `connected`,
            storedAt: `the capability vault`,
            revealable: true,
        };
        if (key === `github`) {
            entry.lastUse = { at: now - 2 * HOUR, lane: `gateway`, detail: `api.github.com` };
        }
        return entry;
    }),
    {
        key: `DATABASE_URL`,
        kind: `env`,
        status: `set`,
        storedAt: OWN_STORE,
        revealable: true,
        lastUse: { at: now - 20 * 60_000, lane: `code`, detail: `node scripts/migrate.mjs` },
    },
    { key: `SENTRY_DSN`, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true },
    { key: `STRIPE_WEBHOOK_SECRET`, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true },
    {
        key: `GITLAB_LAN_TOKEN`,
        kind: `env`,
        status: `set`,
        storedAt: OWN_STORE,
        revealable: true,
        lastUse: {
            at: now - 7 * HOUR,
            lane: `shell`,
            detail: `cd /tmp && H=$(mktemp -d) && printf 'https://oauth2:%s@192.168.0.168\\n' '{{secret:GITLAB_LAN_TOKEN}}' > "$H/creds"`,
        },
    },
    {
        key: `VPN_PASSWORD`,
        kind: `env`,
        status: `set`,
        storedAt: OWN_STORE,
        revealable: true,
        lastUse: { at: now - 26 * HOUR, lane: `device`, detail: `rog · FortiClient.exe`, approvedBy: `ada@acme.dev` },
    },
    { key: `ROUTER_PASSWORD`, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true },
    { key: `SESSION_SECRET`, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true },
    ...[`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `SHOP_REDIS_URL`, `SHOP_MAIL_API_KEY`, `BUILD_BOX_ROOT_PASSWORD`, `ANDROID_KEYSTORE_PASSWORD`].map(
        (key): SecretInventoryEntry => ({ key, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true }),
    ),
    {
        key: `GH_RELEASE_TOKEN`,
        kind: `env`,
        status: `set`,
        storedAt: OWN_STORE,
        revealable: true,
        lastUse: { at: now - 3 * HOUR, lane: `gateway`, detail: `uploads.github.com` },
    },
    ...[...addedKeys].map((key): SecretInventoryEntry => ({ key, kind: `env`, status: `set`, storedAt: OWN_STORE, revealable: true })),
    {
        key: `BANK_PIN`,
        label: `Bank PIN`,
        kind: `device`,
        status: `set`,
        storedAt: `the keyring on rog`,
        revealable: false,
        programs: { programs: [`chrome.exe`], packages: [], anyField: false, source: `keyring` },
        device: { machine: `rog`, mode: `each-use`, online: true, locked: false, source: `keyring` },
    },
];

/** The secrets inventory: the connections' own credentials, the values the owner keeps, one the sandbox made and one kept
 *  in a computer's keyring, each with its rules joined on, so the Secrets page and the person dialog's reach both read as
 *  a working sandbox's. */
const demoSecretInventory = (now: number = Date.now()): SecretInventoryEntry[] => {
    const entries = base(now)
        .filter((entry) => !removed.has(entry.key))
        .map((entry) => (values.has(entry.key) || entry.kind === `device` ? joined(entry) : { ...joined(entry), status: `missing` as const }))
        .map(withTooShort)
        .map((entry) => withAbout(entry, now));
    // Grouped by the daemon's own rule over the same facts it reads: the stack grants, the picks, the paired computers.
    const capabilities = demoCapabilities();
    return withSecretGroups(entries, {
        picks,
        stacks: stackGrants,
        computers: capabilities.filter((capability) => capability.kind === `device`).map((capability) => capability.id),
        kinds: new Map(capabilities.map((capability) => [capability.id, capability.kind])),
    });
};

// The two the fixture tells the story of, then whatever the visitor stored this page load.
const withAbout = (entry: SecretInventoryEntry, now: number): SecretInventoryEntry => {
    const about =
        abouts.get(entry.key) ??
        (entry.key === `ANTHROPIC_API_KEY`
            ? {
                  how: `asked` as const,
                  at: now - 6 * 24 * HOUR,
                  conversation: FEATURED_AGENT_ID,
                  where: `x-api-key header of the eval runner's requests`,
                  link: `https://console.anthropic.com/settings/keys`,
              }
            : entry.key === `SESSION_SECRET`
              ? { how: `generated` as const, at: now - 30 * 24 * HOUR, conversation: FEATURED_AGENT_ID }
              : undefined);
    return about === undefined ? entry : { ...entry, about };
};

// The daemon's masking floor (SECRET_MASK_MIN): a shorter value is named on its row, a connection's under its field.
const withTooShort = (entry: SecretInventoryEntry): SecretInventoryEntry => {
    const value = values.get(entry.key);
    if (value === undefined || value.length >= SECRET_MASK_MIN) {
        return entry;
    }
    return { ...entry, tooShort: [entry.kind === `capability` ? `${entry.key}/token` : entry.key] };
};

const policyOf = (subject: string): CredentialPolicy => {
    const policy = policies.get(subject);
    if (policy === undefined) {
        throw new Error(`No credential policy for ${subject}`);
    }
    return { subject, ...policy };
};

// The daemon's `/secrets` routes over the stores above, spread into the fixture router (daemon/procedures.ts).
// How long both computers take to be told yes; and each keyring's sync-key fingerprint, the same for a machine every time.
const KEYRING_PAIR_MS = 2_500;
const keyringFingerprint = (machine: string): string =>
    [...machine]
        .reduce((hash, char) => (Math.imul(hash, 31) + (char.codePointAt(0) ?? 0)) >>> 0, 2_166_136_261)
        .toString(16)
        .padStart(8, `0`)
        .toUpperCase()
        .replace(/(.{4})(.{4})/, `$1 $2`);

export const secretDoors = {
    inventory: () => ({ entries: demoSecretInventory() }),
    wants: () => demoWants(),
    // The names the sandbox's own store holds: every value the owner keeps or the sandbox made, not the connections' own.
    list: () => ({ keys: demoSecretInventory().filter((entry) => entry.kind === `env` && entry.status === `set`).map((entry) => entry.key) }),
    // Refused for a name something already holds, since a new value would break whatever reads the old one.
    generate: ({ key, bytes, format }: { readonly key: string; readonly bytes: number; readonly format: keyof typeof ALPHABETS }): SandboxHandlerOutput<`secrets`, `generate`> => {
        if (values.has(key)) {
            refuse(`${key} already holds a value. Generate under a new name, or set this one by hand.`, 409);
        }
        const value = randomValue(bytes, format);
        values.set(key, value);
        removed.delete(key);
        addedKeys.add(key);
        abouts.set(key, { how: `generated`, at: Date.now() });
        return { key, length: value.length, stored: `sandbox` };
    },
    // Only a value a person set: a connection's password changes on its site.
    regenerate: ({ key, bytes, format }: { readonly key: string; readonly bytes: number; readonly format: keyof typeof ALPHABETS }): SandboxHandlerOutput<`secrets`, `regenerate`> => {
        if (!values.has(key) || base(Date.now()).find((entry) => entry.key === key)?.kind !== `env`) {
            refuse(`${key} is not a secret set here: only one you set can be replaced with a random value.`, 404);
        }
        const value = randomValue(bytes, format);
        values.set(key, value);
        return { key, length: value.length, stored: `sandbox` };
    },
    reveal: ({ key }: { readonly key: string }) => {
        const value = values.get(key);
        if (value === undefined) {
            throw new Error(`${key} has no value`);
        }
        return { value };
    },
    set: ({ key, value }: { readonly key: string; readonly value: string }) => {
        if (!base(Date.now()).some((entry) => entry.key === key)) {
            addedKeys.add(key);
            abouts.set(key, { how: `set`, at: Date.now() });
        }
        values.set(key, value);
        removed.delete(key);
        return { ok: true as const };
    },
    remove: ({ key }: { readonly key: string }) => {
        values.delete(key);
        removed.add(key);
        picks.delete(key);
        abouts.delete(key);
        return { ok: true as const };
    },
    // The visitor's Move to…: a group of their naming, or none to go back to the one worked out.
    group: ({ key, group }: { readonly key: string; readonly group?: string | undefined }) => {
        if (!demoSecretInventory().some((entry) => entry.key === key)) {
            refuse(`Nothing here is called ${key}.`, 404);
        }
        if (group === undefined) {
            picks.delete(key);
        } else {
            picks.set(key, { name: group, by: `owner` });
        }
        return { ok: true as const };
    },
    gates: () => ({ gates }),
    setGate: (gate: CredentialGate) => {
        const at = gates.findIndex((held) => held.subject === gate.subject);
        if (at === -1) {
            gates.push(gate);
        } else {
            gates[at] = gate;
        }
        return { ok: true as const };
    },
    removeGate: ({ subject }: { readonly subject: string }) => {
        const at = gates.findIndex((held) => held.subject === subject);
        if (at !== -1) {
            gates.splice(at, 1);
        }
        return { ok: true as const };
    },
    hosts: () => ({ guards: [...hosts.values()] }),
    setHosts: ({ subject, kind, guard, hosts: list }: { subject: string; kind?: CredentialGateKind | undefined; guard: boolean; hosts: string[] }) => {
        const before = hosts.get(subject);
        hosts.set(subject, { subject, kind: kind ?? before?.kind ?? `secret`, guard, hosts: list, source: `owner` });
        return { guard, hosts: list };
    },
    programs: () => ({ guards: [...programs.entries()].map(([subject, guard]) => ({ subject, ...guard })) }),
    setPrograms: ({ subject, programs: list, packages, anyField }: SecretProgramGuard) => {
        programs.set(subject, { programs: list, packages, anyField });
        return { programs: list, packages, anyField };
    },
    // The owner's workstation, with its keyring unlocked, so Type into… has somewhere to type.
    keyrings: () => ({ keyrings: [{ machine: `rog`, online: true, locked: false, setUp: true, shared: 1 }] }),
    // Waits out the countdown the way the computer does, then answers where it went.
    typeInto: async ({ key, countdownSeconds }: { key: string; countdownSeconds: number }) => {
        await new Promise((resolve) => setTimeout(resolve, countdownSeconds * 1000));
        const listed = programs.get(key)?.programs[0];
        return { program: listed ?? `notepad.exe`, field: listed === undefined ? (`text` as const) : (`password` as const), asked: listed === undefined };
    },
    policy: ({ subject }: { readonly subject: string }) => policyOf(subject),
    setPolicy: ({ subject, delivery, rules }: CredentialPolicySet) => {
        const before = policyOf(subject);
        const next = {
            delivery: delivery ?? before.delivery,
            rules: rules === undefined ? before.rules : rules === null ? connectorRules(subject) : rules,
            rulesFrom: rules === undefined ? before.rulesFrom : rules === null ? (`connector` as const) : (`owner` as const),
        };
        policies.set(subject, next);
        return { subject, ...next };
    },
    // Pairs two computers' keyrings, so a secret kept on one opens on the other: each shows the other's sync-key
    // fingerprint and waits for a yes there, which a person takes a few seconds to give.
    keyringPair: async ({ a, b }: { readonly a: string; readonly b: string }) => {
        await new Promise((resolve) => setTimeout(resolve, KEYRING_PAIR_MS));
        return { fingerprints: { a: keyringFingerprint(a), b: keyringFingerprint(b) } };
    },
};
