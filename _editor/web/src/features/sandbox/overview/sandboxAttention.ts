import type { IconName } from "@intentic/ui";
import type { ViewBadge } from "@intentic/extension-api";
import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";
import { parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { NeedsYouRow } from "@intentic/sandbox-contract/schemas/needs-you";
import { formatBytes, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { desktopApp } from "../../../app/environments/desktop";
import { type Audience, useAudience } from "../../../app/useAudience";
import { floorUnlessPushed } from "../../../client/sandbox/daemon/runtimePushes";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../client/sandbox/useTier";
import { here, page } from "../../../lib/routes/links";
import { modelsHref } from "../../../lib/routes/modelsPath";
import { problemSentence } from "../../../models/changes/backup/backupWords";
import { troubleWords } from "../../../models/sandbox/devices/backups/backupGenerations";
import { BACKUPS_ANCHOR, syncRoute } from "../../../models/sandbox/devices/deviceLinks";
import { REBUILD_ANCHOR } from "../../../models/sandbox/environment/rebuildAnchor";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import { contactsPath } from "../../../models/sandbox/sandboxNav";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import { readNeeds } from "./needsYouRead";
import { STORAGE_ANCHOR } from "./storage/storageAnchor";
import { storageCategoryLabel } from "./storage/storageCategories";

// What the active sandbox needs from its owner, versus what's merely true of it: the daemon's list (GET
// /system/needs-you; models/needs-you/needs-rule.ts in the contract says what makes a row), said here in the reader's language. One
// list, split by `kind`, read by the getting-started ring on the desktop rail (gettingStarted/SandboxErrands.vue) and the
// mobile menu so they agree.
// Lives as a badge on that tile, not a dismissible bar, since
// none of these is urgent and each is a standing condition rather than an event.

export interface SandboxAttentionItem {
    // Glyph for this item's popover row, and the chip's badge when it's the top one.
    readonly icon: IconName;
    // `warning` is a debt that will bite; `info` is optional. Never `danger`: unfinished, not broken.
    readonly tone: "warning" | "info";
    // Whether this may badge the chip: a `needs` can, a `note` can't (a standing condition badging forever teaches
    // the reader to ignore it).
    readonly kind: "needs" | "note";
    // Stands alone in a popover row, and reads as a clause when the chip's tooltip joins several. No trailing period.
    readonly message: string;
    // Tab that resolves it, in the reader's own frame and sandbox; several items can share one.
    readonly to: string;
    // Set only when the amount is the message (e.g. how many secrets are missing).
    readonly count?: number;
    // Lets a `note` badge the chip when no `needs` does; only a staged update qualifies today, since acting on it is
    // one click.
    readonly badges?: boolean;
    // A press a surface may offer beside the row itself, where it is safe to take from there: the rebuild, or the update
    // that brings the same recipe with it, only where useRebuildOffer says so, and the disk's clean of settled checkouts'
    // build output. The row's link stays either way.
    readonly action?: "rebuild" | "update" | "clean";
}

// A row as it is said: `kind` comes from the row itself (`owed`), so no drawing decides what is owed.
type Drawing = Omit<SandboxAttentionItem, "kind">;
type RowOf<Kind extends NeedsYouRow["kind"]> = Extract<NeedsYouRow, { kind: Kind }>;

// The rebuild's rows point at the Environment card's rebuild step, which scrolls to and focuses it (rebuildAnchor.ts).
const rebuildStep = (): string => here(page.sandboxSettings(`environment`, { hash: REBUILD_ANCHOR }));

const freePercent = (pressure: DiskPressure): number => (pressure.totalBytes <= 0 ? 0 : Math.floor((pressure.freeBytes / pressure.totalBytes) * 100));

// The history volume under 10% free (system/resources/storage/disk-pressure.ts): how much is left, what the sandbox
// already removed, and what holds the most.
const diskMessage = (pressure: DiskPressure): string => {
    const free = `${t(`sandbox.sandboxAttention.diskLow`, { free: formatBytes(pressure.freeBytes), percent: freePercent(pressure) })}${pressure.limitedBy === undefined ? `` : `; ${t(`sandbox.sandboxAttention.diskHostLimit`, { drive: pressure.limitedBy.drive, free: formatBytes(pressure.limitedBy.driveFreeBytes) })}`}`;
    const reaped =
        pressure.reaped === undefined || pressure.reaped.bytes === 0
            ? ``
            : `; ${t(`sandbox.sandboxAttention.diskReaped`, { bytes: formatBytes(pressure.reaped.bytes), count: pressure.reaped.checkouts }, pressure.reaped.checkouts)}`;
    const biggest = pressure.using[0];
    const using =
        biggest === undefined ? `` : `; ${t(`sandbox.sandboxAttention.diskUsing`, { category: storageCategoryLabel(biggest.id), bytes: formatBytes(biggest.bytes) })}`;
    return `${free}${reaped}${using}`;
};

// One of the owner's computers that is gone, worded by what it said as it went, else since when it has been away. What is
// booked on it (a CI runner, a deployment) waits until it is back.
const awayMessage = (computer: RowOf<"away">): string => {
    const words = { device: computer.device, ago: timeAgo(computer.since, { days: true }) };
    if (computer.left === undefined) {
        return t(`sandbox.sandboxAttention.computerAway`, words);
    }
    const said = { ...words, reason: computer.left.reason };
    return computer.left.removing === `agent` ? t(`sandbox.sandboxAttention.computerUninstalled`, said) : t(`sandbox.sandboxAttention.computerUnlinked`, said);
};

// A computer whose CI disk nothing keeps, or that cannot be kept.
const ciDiskMessage = ({ device, trouble }: RowOf<"ciDisk">): string => {
    const words = { device, drive: trouble.drive, free: formatBytes(trouble.freeBytes), ago: timeAgo(trouble.since, { days: true }) };
    switch (trouble.kind) {
        case `unkept`:
            return t(`sandbox.sandboxAttention.ciDiskUnkept`, words);
        case `stopped`:
            return t(`sandbox.sandboxAttention.ciDiskStopped`, words);
        case `failing`:
            return t(`sandbox.sandboxAttention.ciDiskFailing`, words);
        case `short`:
            return t(`sandbox.sandboxAttention.ciDiskShort`, words);
        case `held`:
            return t(`sandbox.sandboxAttention.ciDiskHeld`, words);
    }
};

// Where what git does not have is sent there: the workspace itself is published from its own row, any other repository
// from the Changes panel.
const toGit = (repos: readonly string[]): string =>
    here(repos.includes(`root`) ? page.sandboxSettings(`environment`, { hash: PUBLISH_ANCHOR }) : page.workspace(undefined, { query: { panel: `changes` } }));

// A repository whose saved work did not reach its remote: the problem in a sentence, named by repository only when there
// are several.
const backupMessage = ({ repo }: RowOf<"backup">, several: boolean, audience: Audience): string => {
    const why = repo.problem === undefined ? `` : problemSentence(repo, repo.problem, audience);
    return several ? t(`sandbox.sandboxAttention.notBackedUpIn`, { repo: repo.repo, why }) : t(`sandbox.sandboxAttention.notBackedUp`, { why });
};

const updateMessage = (staged: boolean, environment: boolean): string => {
    if (environment) {
        return staged ? t(`sandbox.sandboxAttention.updateReadyWithEnvironment`) : t(`sandbox.sandboxAttention.updateBringsEnvironment`);
    }
    return staged ? t(`sandbox.sandboxAttention.sandboxUpdateReadyTo`) : t(`sandbox.sandboxAttention.newSandboxVersionAvailable`);
};

// What a drawing may turn on beside its row: whether several repositories have a problem, and who is reading.
interface Reading {
    readonly several: boolean;
    readonly audience: Audience;
}

// What each row says, and the tab that resolves it; undefined for one with nothing to say here. A kind with no entry is not
// drawn: people asking for access and extensions waiting for a yes are cards on the Agents board (features/asks/), and
// one a newer sandbox added has no words in this build.
const DRAWINGS: { readonly [Kind in NeedsYouRow["kind"]]?: (row: RowOf<Kind>, reading: Reading) => Drawing | undefined } = {
    // With the press that removes the rest of the settled build output.
    disk: (row) => ({
        icon: `database`,
        tone: `warning`,
        message: diskMessage(row.pressure),
        to: here(page.sandboxSettings(undefined, { hash: STORAGE_ANCHOR })),
        action: `clean`,
    }),
    // Only the owner's resume on the Overview's GPU row (SandboxGpuRow.vue) lifts it.
    gpu: () => ({ icon: `exclamation-triangle`, tone: `warning`, message: t(`sandbox.sandboxAttention.gpuPaused`), to: here(page.sandboxSettings()) }),
    away: (row) => ({ icon: `desktop`, tone: `warning`, message: awayMessage(row), to: here(page.devices()) }),
    ciDisk: (row) => ({ icon: `database`, tone: `warning`, message: ciDiskMessage(row), to: here(page.devices()) }),
    // Its Backups section, where each of them is put right. What neither git nor another place has is only offered, and git
    // is the way there: it costs no second disk.
    hostBackup: ({ device, trouble, notOnGit }) => ({
        icon: `history`,
        tone: trouble.kind === `outsideNone` ? `info` : `warning`,
        message: troubleWords(trouble, device, Date.now()),
        to: notOnGit === undefined ? here(page.devices({ query: { device: parseHostConnection(device).card }, hash: BACKUPS_ANCHOR })) : toGit(notOnGit),
    }),
    // The Changes panel, where its one press is.
    backup: (row, { several, audience }) => ({
        icon: `cloud-upload`,
        tone: `warning`,
        message: backupMessage(row, several, audience),
        to: here(page.workspace(undefined, { query: { panel: `changes` } })),
    }),
    // About the sandbox as a whole, not one conversation's missing provider (composer's connect gate).
    noAccount: () => ({ icon: `sparkles`, tone: `warning`, message: t(`sandbox.sandboxAttention.noAiAccountConnected`), to: modelsHref() }),
    // Where the change can go into the running sandbox the Environment card's step is an apply and the row names it;
    // otherwise a rebuild, which the popover starts itself (`action`).
    apply: () => ({ icon: `exclamation-triangle`, tone: `warning`, message: t(`sandbox.sandboxAttention.applyToFinish`), to: rebuildStep() }),
    rebuild: () => ({
        icon: `exclamation-triangle`,
        tone: `warning`,
        message: t(`sandbox.sandboxAttention.rebuildNeededToFinish`),
        to: rebuildStep(),
        action: `rebuild`,
    }),
    // The same change under way still points at the step, which says since when.
    building: () => ({ icon: `box`, tone: `info`, message: t(`sandbox.sandboxAttention.environmentBuilding`), to: rebuildStep() }),
    proposal: () => ({
        icon: `exclamation-triangle`,
        tone: `warning`,
        message: t(`sandbox.sandboxAttention.agentProposedChangeTo`),
        to: here(page.sandboxSettings(`environment`)),
    }),
    // The Extension tile holds its install, prefilled, for the owner to approve.
    movedExtension: (row) => ({
        icon: `extensions`,
        tone: `info`,
        message: t(`sandbox.sandboxAttention.extensionMoved`, { reason: row.reason }),
        to: here(page.capabilities(`extension`)),
    }),
    sync: (row) => ({
        icon: `desktop`,
        tone: `warning`,
        message: t(`sandbox.sandboxAttention.desktopSyncStopped`, { devices: row.devices.join(`, `) }),
        to: here(page.devices()),
    }),
    // Worth saying only at a computer that could hold the second copy: in a browser tab it would be telling somebody
    // about a feature they cannot reach. The desktop app announces itself on the window before the page loads.
    noCopy: () =>
        desktopApp() === undefined
            ? undefined
            : { icon: `desktop`, tone: `warning`, message: t(`sandbox.sandboxAttention.filesOnlyOnCloudMachine`), to: syncRoute() },
    // The Publish row itself, which says what it needs and links to connecting it (MoveOutPanel.vue).
    noRemote: () => ({
        icon: `code`,
        tone: `warning`,
        message: t(`sandbox.sandboxAttention.noRepositoryToPushTo`),
        to: here(page.sandboxSettings(`environment`, { hash: PUBLISH_ANCHOR })),
    }),
    // Not a debt: a port one of your own sandboxes took has a remedy on Devices whenever you want it.
    ports: ({ count }) => ({ icon: `desktop`, tone: `info`, message: t(`sandbox.sandboxAttention.portsTaken`, { count }, count), to: here(page.devices()), count }),
    // An available update stays a quiet note (still downloading in the background); once staged it may badge the chip
    // (`badges`), since applying it is now one click and a half-minute restart. Both point at the update card's button
    // rather than at the page (updateAnchor.ts). One that brings an approved environment too stands for the rebuild that
    // would otherwise be asked for beside it, so it is as pressing as that was.
    update: ({ staged, environment, owed }) => ({
        icon: `arrow-circle-up`,
        tone: owed ? `warning` : `info`,
        message: updateMessage(staged, environment === true),
        to: here(page.sandboxSettings(undefined, { hash: UPDATE_ACTION_ANCHOR })),
        ...(staged ? { badges: true } : {}),
        ...(environment === true ? { action: `update` as const } : {}),
    }),
    // Errands read on the Contacts page, so each may badge, worded as the count of what waits. Drops arrive as
    // messages, which is why the Overview's Received card that held them is gone.
    unread: ({ count }) => ({ icon: `envelope`, tone: `info`, message: t(`sandbox.sandboxAttention.messagesUnread`, { count }, count), to: contactsPath(), count }),
    contacts: ({ count }) => ({ icon: `users`, tone: `info`, message: t(`sandbox.sandboxAttention.contactRequests`, { count }, count), to: contactsPath(), count }),
};
const drawingOf = <Kind extends NeedsYouRow["kind"]>(kind: Kind, row: RowOf<Kind>, reading: Reading): Drawing | undefined => DRAWINGS[kind]?.(row, reading);

// How often an older daemon's rows are worked out again: it says nothing when one of them moves.
const OLDER_DAEMON_MS = 60_000;

export function useSandboxAttention() {
    // Nothing here is a guest's errand: every row resolves on a hub tab the daemon refuses it, and a badge over a door that
    // will not open is a debt it can never pay down.
    const { isGuest } = useTier();
    const { audience } = useAudience();
    const { query } = useSandboxQuery({
        queryKey: rpcQuery(`system.needsYou`).queryKey,
        queryFn: readNeeds,
        enabled: computed(() => !isGuest.value),
        // allow(product-polling): only for a daemon that does not push `needs-you` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(`needs-you`, OLDER_DAEMON_MS)),
    });

    // Worst first, as the daemon answers it: the head sets the badge, the rest fills the popover.
    const items = computed<readonly SandboxAttentionItem[]>(() => {
        const rows = isGuest.value ? [] : (query.data.value?.rows ?? []);
        const several = rows.filter((row) => row.kind === `backup`).length > 1;
        return rows.flatMap((row): SandboxAttentionItem[] => {
            const drawing = drawingOf(row.kind, row, { several, audience: audience.value });
            return drawing === undefined ? [] : [{ ...drawing, kind: row.owed ? `needs` : `note` }];
        });
    });

    // The two halves surfaces actually render; filed by `kind` rather than a second array to remember.
    const needs = computed<readonly SandboxAttentionItem[]>(() => items.value.filter((item) => item.kind === `needs`));
    const notes = computed<readonly SandboxAttentionItem[]>(() => items.value.filter((item) => item.kind === `note`));

    // One chip states one thing: the head `needs` sets shape and count, every `needs` message joined in the tooltip;
    // a `note` that earned `badges` only once no `needs` remains. A `needs` without a count is "!", not the row's glyph:
    // a database or a slider drawn for a 16px row is a smudge at the chip's 12px. The panel names what it is about.
    const badge = computed<ViewBadge | undefined>(() => {
        const [head] = needs.value;
        if (head !== undefined) {
            return {
                ...(head.count === undefined ? { mark: `exclamation-circle` } : { count: head.count }),
                tone: head.tone,
                tooltip: needs.value.map((item) => item.message).join(` · `),
            };
        }
        const ready = notes.value.find((item) => item.badges === true);
        if (ready === undefined) {
            return undefined;
        }
        return { mark: ready.icon, tone: ready.tone, tooltip: ready.message };
    });

    // Read at all yet: until then an empty list says nothing.
    const known = computed(() => isGuest.value || query.data.value !== undefined);

    // No `items`: a surface reading the undivided list is the old heading bug again.
    return { needs, notes, badge, known };
}
