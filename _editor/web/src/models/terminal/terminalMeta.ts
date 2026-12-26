import { sandboxRef } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";
import { storedJson, storeJson, terminalMetaKey } from "../../app/storage/browserStorage";
import { useSandbox } from "../../client/sandbox/useSandbox";
import type { TerminalTab } from "../../features/terminal/useTerminal";

// Per-terminal cosmetic overrides (label, pill color, pill icon) keyed by tmux session name: a preference of the signed-in
// account, kept in this browser per sandbox.

export interface TerminalMeta {
    readonly label?: string;
    readonly color?: TerminalColor;
    readonly icon?: IconName;
}

type TerminalKind = TerminalTab[`kind`];

// Per kind: glyph, whether it is work (tabbed only when shown), whether it is a read-only log view, and its count
// ("2 shells"), built when read so it follows the language.
export const KINDS = {
    shell: { icon: `terminal`, work: false, logs: false, counted: (count: number) => t(`terminal.terminalMeta.shells`, { count }, count) },
    panel: { icon: `apps`, work: false, logs: false, counted: (count: number) => t(`terminal.terminalMeta.devServers`, { count }, count) },
    agent: { icon: `robot`, work: true, logs: false, counted: (count: number) => t(`terminal.terminalMeta.agentShells`, { count }, count) },
    job: { icon: `bolt`, work: true, logs: false, counted: (count: number) => t(`terminal.terminalMeta.jobs`, { count }, count) },
    process: { icon: `cog`, work: false, logs: true, counted: undefined },
    // Not counted on the rail, which counts this sandbox's own sessions; it lives on the computer it names.
    device: { icon: `desktop`, work: false, logs: false, counted: undefined },
    // Nor is a runner's: it lives on the runner its conversation runs on.
    runner: { icon: `server`, work: false, logs: false, counted: undefined },
} as const satisfies Record<TerminalKind, { icon: IconName; work: boolean; logs: boolean; counted: ((count: number) => string) | undefined }>;

export const isWork = <T extends { readonly kind: TerminalKind }>(tab: T): tab is T & { readonly kind: `agent` | `job` } => KINDS[tab.kind].work;

// Offered pill colors, tuned for the dark pill background.
export const TERMINAL_COLORS = {
    red: `#f87171`,
    orange: `#fb923c`,
    yellow: `#facc15`,
    green: `#4ade80`,
    cyan: `#22d3ee`,
    blue: `#60a5fa`,
    purple: `#c084fc`,
    pink: `#f472b6`,
} as const;
export type TerminalColor = keyof typeof TERMINAL_COLORS;

// Icon choices offered in the picker, curated to read at pill size.
export const TERMINAL_ICONS: readonly IconName[] = [
    `terminal`,
    `apps`,
    `robot`,
    `desktop`,
    `code`,
    `server`,
    `database`,
    `globe`,
    `cloud`,
    `box`,
    `bolt`,
    `play`,
    `cog`,
    `wifi`,
    `shield`,
    `key`,
    `sitemap`,
    `wave-pulse`,
    `star`,
];

const storageKey = (): string => terminalMetaKey(useSandbox().activeSandboxId.value ?? `local`);

// What a stored override may hold: a pill color and icon this build offers, and any label. Read per terminal, so one
// entry another build wrote (a color since retired) costs that terminal its override and no other.
const StoredMeta = z.object({
    label: z.string().optional(),
    color: z.enum(Object.keys(TERMINAL_COLORS) as [TerminalColor, ...TerminalColor[]]).optional(),
    icon: z.enum(TERMINAL_ICONS as [IconName, ...IconName[]]).optional(),
});
// An entry that does not read is caught as nothing rather than failing the record.
const StoredMetas = z.record(z.string(), StoredMeta.optional().catch(undefined));

// An unreadable record is no overrides; the pills draw as they would unnamed.
export const storedTerminalMetas = (key: string): Record<string, TerminalMeta> =>
    Object.fromEntries(Object.entries(storedJson(key, StoredMetas) ?? {}).flatMap(([name, meta]) => (meta === undefined ? [] : [[name, meta] as const])));

// Each sandbox's own, read back from its key on a switch.
const metas = sandboxRef<Record<string, TerminalMeta>>(() => storedTerminalMetas(storageKey()));

const persist = (): void => storeJson(storageKey(), metas.value);

export const terminalMeta = (name: string): TerminalMeta => metas.value[name] ?? {};

// Merges patch into the stored meta; a field set to undefined clears that override, and an entry left
// with no fields is dropped.
export const setTerminalMeta = (name: string, patch: TerminalMeta): void => {
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...metas.value[name], ...patch })) {
        if (value !== undefined) {
            merged[key] = value;
        }
    }
    const next = { ...metas.value };
    if (Object.keys(merged).length === 0) {
        delete next[name];
    } else {
        // SAFETY: `merged` holds only the defined fields of two TerminalMetas spread together.
        next[name] = merged as TerminalMeta;
    }
    metas.value = next;
    persist();
};

// Drops meta for `web-*` sessions `kept` says are gone (absent from the list, and not closed with a way back); other
// names are kept regardless of state.
export const pruneTerminalMeta = (kept: (name: string) => boolean): void => {
    const entries = Object.entries(metas.value).filter(([name]) => !name.startsWith(`web-`) || kept(name));
    if (entries.length !== Object.keys(metas.value).length) {
        metas.value = Object.fromEntries(entries);
        persist();
    }
};
