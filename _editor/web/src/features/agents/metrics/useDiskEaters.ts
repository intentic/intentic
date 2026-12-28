import { StorageCategoryIdSchema } from "@intentic/sandbox-contract/schemas/metrics";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { here, page } from "../../../lib/routes/links";
import { navigation } from "../../../workbench/navigation/navigation";
import { revealSideView } from "../../../workbench/side/sideViews";
import { choiceBytes, cleanChoices } from "../../sandbox/overview/storage/map/diskMap";
import { STORAGE_ANCHOR } from "../../sandbox/overview/storage/storageAnchor";
import { STORAGE_GLYPH, storageCategoryLabel } from "../../sandbox/overview/storage/storageCategories";
import { STORAGE_SIDE_VIEW, storageSideInput } from "../../sandbox/overview/storage/storageSide";
import { uncountedBytes } from "../../sandbox/overview/storage/storageView";
import { useSandboxStorage } from "../../sandbox/overview/storage/useSandboxStorage";
import { type EaterList, type EaterRow, fold, sized } from "./resourceEaters";

// WHAT FILLS THE DISK, FOR THE PANEL (2026-12-27): the Disk card's last scan, as the same ranked lists the CPU and the
// memory have, since a verdict reading "Disk 881 GiB / 1.1 TiB" opened a panel that could not say what was on it. Read,
// never measured, on opening: a scan reads every file on the volumes, so it starts only where the reader asks.

const LEAST = 100 * 2 ** 20;

interface Held {
    readonly key: string;
    readonly icon: EaterRow[`icon`];
    readonly label: string;
    readonly bytes: number;
    readonly opens?: string;
    readonly tip?: EaterRow[`tip`];
}

const listOf = (entries: readonly Held[]): EaterList => {
    const held = entries.filter((entry) => entry.bytes > 0).toSorted((left, right) => right.bytes - left.bytes);
    const heaviest = held[0]?.bytes ?? 0;
    const rowOf = ({ bytes, ...entry }: Held): EaterRow => ({ ...entry, ...sized(bytes), share: heaviest === 0 ? 0 : bytes / heaviest });
    const [rows, more] = fold(held, (entry) => entry.bytes, LEAST);
    return { rows: rows.map(rowOf), more: more.map(rowOf), moreValue: formatBinaryBytes(more.reduce((sum, entry) => sum + entry.bytes, 0)) };
};

export function useDiskEaters() {
    const t = useT();
    const storage = useSandboxStorage();
    const scan = computed(() => storage.report.value?.scan);
    const choices = computed(() => (scan.value === undefined ? [] : cleanChoices(scan.value.categories)));
    const faceOf = (id: Parameters<typeof storageCategoryLabel>[0]) => ({
        key: id,
        icon: STORAGE_GLYPH[id],
        label: storageCategoryLabel(id),
        opens: id,
    });

    // Every category the scan counted, and what the volume holds outside this sandbox, which is often the larger part.
    const outside = computed(() => ({
        key: `outside`,
        icon: `server` as const,
        label: t(`sandbox.diskMap.outside`),
        tip: { title: t(`sandbox.diskMap.outside`), note: t(`sandbox.diskMap.outsideNote`) },
    }));
    const fills = computed(() =>
        scan.value === undefined
            ? undefined
            : listOf([
                  ...scan.value.categories.map(({ id, bytes }) => ({ ...faceOf(id), bytes })),
                  { ...outside.value, bytes: uncountedBytes(scan.value) ?? 0 },
              ]),
    );
    const freeable = computed(() =>
        scan.value === undefined ? undefined : listOf(choices.value.map(({ id, bytes }) => ({ ...faceOf(id), bytes }))),
    );

    const toCard = (): void => void navigation().push(here(page.sandboxSettings(undefined, { hash: STORAGE_ANCHOR })));
    // A category's own page beside the board: why it is held, its largest parts and its clean. A window with nothing
    // beside it goes to the card.
    const open = (key: string): void => {
        const category = StorageCategoryIdSchema.safeParse(key).data;
        if (category === undefined || !revealSideView(STORAGE_SIDE_VIEW, storageSideInput(category))) {
            toCard();
        }
    };

    return {
        available: storage.available,
        fills,
        freeable,
        // What could go now, for the gauge's own bar; undefined until a scan has said.
        freeableBytes: computed(() => (scan.value === undefined ? undefined : choiceBytes(choices.value))),
        measuredAt: computed(() => scan.value?.finishedAt),
        scanning: storage.scanning,
        scan: storage.scan,
        open,
        toCard,
    };
}
