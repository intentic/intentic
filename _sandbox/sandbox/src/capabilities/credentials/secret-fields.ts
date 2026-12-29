import { isVaulted, VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    addressCredentials,
    headerCredentials,
    heldHeaders,
    type PlacedCredentials,
    publicAddress,
    publicHeaders,
    withCredentialOf,
} from "../../endpoints/address-credentials.js";
import type { ResolvedContribution } from "../contributions.js";
import { registry } from "../registry.js";

type Connectors = ReadonlyMap<string, ResolvedContribution>;

// The fields that are no credential's and can hold one all the same, typed among what anyone may read: where a server is
// (`shown` stands in the manifest in its place, so the entry still says where it goes) and what is sent to it beside the key.
interface MixedField {
    readonly key: string;
    readonly shown: boolean;
    // What of a value anyone may read.
    readonly open: (value: string) => string;
    // The rest of it, by place, so each masks and is referred to on its own.
    readonly held: (value: string) => PlacedCredentials;
    // The rest of it in words that name no value; undefined when there is none.
    readonly said: (value: string) => string | undefined;
}
const addressField = (key: string): MixedField => ({
    key,
    shown: true,
    open: publicAddress,
    held: addressCredentials,
    said: (value) => (publicAddress(value) === value ? undefined : "the sign-in or key in its address"),
});
const HEADERS: MixedField = { key: "headers", shown: false, open: publicHeaders, held: headerCredentials, said: heldHeaders };
const MIXED: Partial<Record<Capability["kind"], readonly MixedField[]>> = {
    mcp: [addressField("url")],
    endpoint: [HEADERS, addressField("baseUrl")],
};
const mixedField = (kind: Capability["kind"], key: string): MixedField | undefined => MIXED[kind]?.find((field) => field.key === key);

// Credential keys are the complement of a kind's `echo`, not a second declared list, so echo alone decides what gets
// vaulted; an address is echoed without the key in it, and is one while it has one. Distinct from `handler.secret()` (the
// one rotatable key); also backs CapabilitySummary.secrets for the edit form.
export const secretFieldsOf = (capability: Capability, connectors: Connectors): readonly string[] => {
    const config = capability.config as Record<string, unknown>;
    const echoed = new Set(Object.keys(registry[capability.kind].echo(config, connectors)));
    return Object.keys(config).filter((key) => {
        const value = config[key];
        return !echoed.has(key) || (typeof value === "string" && mixedField(capability.kind, key)?.said(value) !== undefined);
    });
};

// A pasted one-line credential without the whitespace a paste carries: a token copied with its trailing newline is
// refused by every HTTP client as a header value ("Invalid character in header content"). A value that is several lines
// (a PEM key) is kept exactly as given, since its final newline is part of the format.
export const pastedSecret = (value: string): string => {
    const trimmed = value.trim();
    return trimmed.includes("\n") ? value : trimmed;
};

// Only string values are vaulted, since every credential shape today is stored as text. A non-string secret field is
// returned as `unvaultable` rather than silently left in the manifest.
export const partitionSecretValues = (
    capability: Capability,
    connectors: Connectors,
): { readonly values: Record<string, string>; readonly unvaultable: readonly string[] } => {
    const config = capability.config as Record<string, unknown>;
    const values: Record<string, string> = {};
    const unvaultable: string[] = [];
    for (const key of secretFieldsOf(capability, connectors)) {
        const value = config[key];
        if (typeof value === "string") {
            values[key] = pastedSecret(value);
        } else if (value !== undefined) {
            unvaultable.push(key);
        }
    }
    return { values, unvaultable };
};

// What of a secret field anyone may read: an address without its key, the headers that say nothing secret; empty for any other.
const openPartOf = (kind: Capability["kind"], key: string, value: unknown): string =>
    typeof value === "string" ? (mixedField(kind, key)?.open(value) ?? "") : "";

/** An entry's settings without its credentials, what a secret field holds besides one kept. */
export const openConfigOf = (capability: Capability, connectors: Connectors): Record<string, unknown> => {
    const secret = new Set(secretFieldsOf(capability, connectors));
    return Object.fromEntries(
        Object.entries(capability.config)
            .map(([key, value]) => [key, secret.has(key) ? openPartOf(capability.kind, key, value) : value] as const)
            .filter(([key, value]) => !secret.has(key) || value !== ""),
    );
};

/** Whether an entry holds a credential now, rather than a field for one or headers that say nothing secret. */
export const holdsCredential = (capability: Capability, connectors: Connectors): boolean => {
    const config: Record<string, unknown> = capability.config;
    return secretFieldsOf(capability, connectors).some((key) => {
        const value = config[key];
        return value !== undefined && value !== "" && value !== openPartOf(capability.kind, key, value);
    });
};

/** The fields of an entry that hold a credential among what is none, as they are: for a caller that leaves it out and says so. */
export const mixedConfigOf = (capability: Capability): Record<string, unknown> => {
    const keys = new Set((MIXED[capability.kind] ?? []).map(({ key }) => key));
    return Object.fromEntries(Object.entries(capability.config).filter(([key]) => keys.has(key)));
};

// SAFETY: the same kind's config, each changed field a string where one was.
const configOf = (capability: Capability, change: Record<string, unknown>): Capability =>
    ({ ...capability, config: { ...capability.config, ...change } }) as Capability;

/** The entry as the tracked manifest holds it: the marker where a value was vaulted, and an address without its key. */
export const withMarkers = (capability: Capability, values: Readonly<Record<string, string>>): Capability =>
    configOf(
        capability,
        Object.fromEntries(
            Object.entries(values).map(([key, value]) => [key, mixedField(capability.kind, key)?.shown === true ? publicAddress(value) : VAULTED]),
        ),
    );

/**
 * The vault's row for an entry's values: each whole, and beside one that holds more than a credential each credential in
 * it as `<field>/<place>`, which is what masks (output-cleaners `vaultValues`).
 */
export const vaultRowOf = (kind: Capability["kind"], values: Readonly<Record<string, string>>): Record<string, string> => ({
    ...values,
    ...Object.fromEntries(
        Object.entries(values).flatMap(([key, value]) =>
            Object.entries(isVaulted(value) ? {} : (mixedField(kind, key)?.held(value) ?? {})).map(([place, held]) => [`${key}/${place}`, held]),
        ),
    ),
});

/** The entry with the key its address has in `stored`, unless the address was given one of its own or names another server. */
export const withKeptAddress = (capability: Capability, stored: Readonly<Record<string, unknown>>): Capability => {
    const config: Record<string, unknown> = capability.config;
    const kept = (MIXED[capability.kind] ?? []).flatMap(({ key, shown }) => {
        const [held, now] = [stored[key], config[key]];
        return shown && typeof held === "string" && typeof now === "string" ? [[key, withCredentialOf(held, now)] as const] : [];
    });
    return kept.length === 0 ? capability : configOf(capability, Object.fromEntries(kept));
};

/** The entry as every reader gets it: the vault's row for it back in its fields. */
export const withVaulted = (capability: Capability, row: Readonly<Record<string, string>>): Capability => {
    const mixed = MIXED[capability.kind] ?? [];
    const whole = Object.entries(row).filter(([name]) => !mixed.some(({ key, shown }) => name.startsWith(`${key}/`) || (shown && name === key)));
    const addressed = withKeptAddress(capability, row);
    return whole.length === 0 ? addressed : configOf(addressed, Object.fromEntries(whole));
};

/** The credentials among an entry's values, in words that say where each was and never what it is. */
export const saidOf = (kind: Capability["kind"], values: Readonly<Record<string, string>>): readonly string[] =>
    Object.entries(values).flatMap(([key, value]) => {
        const mixed = mixedField(kind, key);
        return (mixed === undefined ? `its ${key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)}` : mixed.said(value)) ?? [];
    });
