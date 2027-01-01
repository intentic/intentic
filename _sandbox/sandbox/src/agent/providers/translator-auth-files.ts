import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { parseJsonOr } from "@intentic/base/json";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { cliProxyIdOf, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { modelCooldowns, type TranslatorAuthFile } from "../../usage/translator-usage.js";
import { opt } from "../../opt.js";

// The translator's credential files as they sit in its auth dir, read without asking the proxy: who holds which
// subscription while the proxy boots or restarts, and the one field its Management API listing leaves out, the prefix
// that pins a request to one of them (translator-prefixes.ts).

// The subscription-token store; survives sandbox rebuilds alongside the other AI-provider credentials.
export const cliProxyAuthDir = (authRoot: string): string => join(authRoot, "cliproxy");

// What an auth file on disk stamps itself with (CLIProxyAPI's id: xai, antigravity), back to our provider id.
const KEYED_PROVIDER: ReadonlyMap<string, KeyedProvider> = new Map(
    KeyedProviderSchema.options.map((provider) => [cliProxyIdOf(provider) ?? provider, provider] as const),
);

// The fields of one auth file this reads, each dropped rather than failing the file when it is not what it should be;
// anything else in it is the proxy's.
const OnDiskSchema = z.object({
    type: z.string().optional().catch(undefined),
    email: z.string().optional().catch(undefined),
    project_id: z.string().optional().catch(undefined),
    // Codex's OpenID token, a JWT on disk: its claims name the ChatGPT account and user, which only a fingerprint of
    // them leaves the sandbox as (agent/providers/accounts/pool-signals.ts).
    id_token: z.string().optional().catch(undefined),
    disabled: z.boolean().optional().catch(undefined),
    prefix: z.string().optional().catch(undefined),
});
type OnDisk = z.infer<typeof OnDiskSchema>;

// One parsed file as the Management API's row would carry it, plus its prefix, which only the file holds. Shaped like
// the Management API's row; `auth_index` is absent, only the proxy can supply it. `project_id` is carried because a
// Google credential is judged on it, and reading a file as project-less for the sole reason that the proxy is down
// would bench every Google account at once. `disabled` persists into the file, so a credential already taken out of the
// rotation still reads as benched here.
const rowOf = (name: string, parsed: OnDisk): TranslatorAuthFile[] => {
    if (parsed.type === undefined || !KEYED_PROVIDER.has(parsed.type)) {
        return [];
    }
    const prefix = parsed.prefix?.trim();
    return [
        {
            name,
            provider: parsed.type,
            ...opt("email", parsed.email),
            ...opt("project_id", parsed.project_id),
            ...opt("id_token", parsed.id_token),
            ...opt("disabled", parsed.disabled === true ? true : undefined),
            ...opt("prefix", prefix === "" ? undefined : prefix),
        },
    ];
};

// Connection view that doesn't need a running proxy: reads subscriptions off the auth-dir, for callers when the proxy
// can't be asked (before it exists, or while down). A stale credential still counts as connected.
export const authFilesOnDisk = async (authDir: string): Promise<TranslatorAuthFile[]> => {
    // an auth-dir that cannot be listed (not created yet: nothing signed in) holds no subscriptions.
    const names = (await readdir(authDir).catch(() => [])).filter((name) => name.endsWith(".json"));
    const files = await Promise.all(
        names.map(async (name): Promise<TranslatorAuthFile[]> => {
            // a file gone or unreadable mid-read counts as not there, and is read again next time.
            const raw = await readFile(join(authDir, name), "utf8").catch(() => undefined);
            const parsed = OnDiskSchema.safeParse(raw === undefined ? undefined : parseJsonOr(raw, undefined));
            // Unread, or half-written by a login still polling: it counts on the next read.
            return parsed.success ? rowOf(name, parsed.data) : [];
        }),
    );
    return files.flat();
};

export const connectedTranslatorProviders = async (authRoot: string): Promise<Set<KeyedProvider>> => {
    const files = await authFilesOnDisk(cliProxyAuthDir(authRoot));
    return new Set(
        files.flatMap((file) => {
            const keyed = file.provider === undefined ? undefined : KEYED_PROVIDER.get(file.provider);
            return keyed === undefined ? [] : [keyed];
        }),
    );
};

// A provider's files in the proxy's own listing (TranslatorAuthFile), the ones it names.
export const providerFiles = (files: readonly TranslatorAuthFile[], provider: KeyedProvider): (TranslatorAuthFile & { readonly name: string })[] =>
    files.flatMap((file) => (file.provider === (cliProxyIdOf(provider) ?? provider) && file.name !== undefined ? [{ ...file, name: file.name }] : []));

// The names of a provider's credentials the proxy may hand a turn to: connected and not switched off.
export const enabledNames = (files: readonly TranslatorAuthFile[], provider: KeyedProvider): string[] =>
    providerFiles(files, provider).flatMap((file) => (file.disabled === true ? [] : [file.name]));

const nonEmpty = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

// A credential's own name where it carries one; some logins (Kimi) carry no email, and the proxy leaves `label` empty
// or echoes its auth filename, which names nothing to a person.
const statedLabel = (file: TranslatorAuthFile & { readonly name: string }): string | undefined => {
    const email = nonEmpty(file.email);
    if (email !== undefined) {
        return email;
    }
    const label = nonEmpty(file.label);
    return label === undefined || label === file.name ? undefined : label;
};

const fallbackLabel = (provider: KeyedProvider): string => providerSpec(provider)?.accountLabel ?? providerLabel(provider);

// When several credentials of a provider lack an identity, number them in filename order (timestamps for Kimi) so
// their rows stay distinct without exposing `.json` filenames.
const namelessLabels = (provider: KeyedProvider, names: readonly string[]): ReadonlyMap<string, string> => {
    const base = fallbackLabel(provider);
    if (names.length === 1 && names[0] !== undefined) {
        return new Map([[names[0], base]]);
    }
    return new Map(names.toSorted().map((name, index) => [name, `${base} ${String(index + 1)}`]));
};

/** One provider's credentials as the account list shows them, preserving file order and naming nameless rows for the provider. */
export const providerAccountRows = (
    provider: KeyedProvider,
    files: readonly (TranslatorAuthFile & { readonly name: string })[],
    knownOf: (
        file: TranslatorAuthFile & { readonly name: string },
    ) => Pick<TranslatorAccount, "usage" | "cooling"> & { readonly models: readonly string[] | undefined },
): TranslatorAccount[] => {
    const stated = files.map((file) => ({ file, label: statedLabel(file) }));
    const fallbacks = namelessLabels(
        provider,
        stated.flatMap((entry) => (entry.label === undefined ? [entry.file.name] : [])),
    );
    return stated.map(({ file, label }) => {
        const known = knownOf(file);
        const cooldowns = modelCooldowns(file);
        return {
            name: file.name,
            label: label ?? fallbacks.get(file.name) ?? fallbackLabel(provider),
            ...opt("usage", known.usage),
            ...opt("cooling", known.cooling),
            ...opt("cooldowns", cooldowns.length > 0 ? cooldowns : undefined),
            ...opt("models", known.models === undefined ? undefined : [...known.models]),
        };
    });
};
