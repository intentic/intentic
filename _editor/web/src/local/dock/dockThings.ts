import { useT } from "@intentic/ui/i18n";
import type { DockPress, DockShown } from "../../app/environments/localHost/dockHost";
import type { SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";

// WHAT STANDS IN THE DOCK OF ONE RESOURCE: itself first, then its views in its rail's own order, then its apps.

interface Thing {
    readonly key: string;
    readonly label: string;
    readonly press: DockPress;
    /** A dot stands under it. */
    readonly open: boolean;
}

export type DockThing = Thing &
    (
        | { readonly kind: `logo`; readonly image?: string | null; readonly presence?: SandboxPresence; readonly needsYou?: number }
        | { readonly kind: `view`; readonly icon?: string }
        | { readonly kind: `app`; readonly image?: string; readonly color: string }
    );

/** What every sandbox has, for one whose page has not said yet. */
const everyView = (t: ReturnType<typeof useT>): DockShown[`views`] => [
    { page: `agents`, label: t(`shared.agents`), icon: `robot` },
    { page: `workspace`, label: t(`shared.files`), icon: `file-tree` },
];

const own = <Value, Name extends string>(name: Name, value: Value | undefined): { readonly [key in Name]?: Value } =>
    (value === undefined ? {} : { [name]: value }) as { readonly [key in Name]?: Value };

export const useDockThings = (): ((shown: DockShown) => DockThing[]) => {
    const t = useT();
    return ({ resource, name, image, presence, needsYou, open, views, apps }) => [
        {
            kind: `logo`,
            key: `logo`,
            label: name,
            press: { do: `open`, resource },
            open,
            ...own(`image`, image),
            ...own(`presence`, presence),
            ...own(`needsYou`, needsYou),
        },
        ...(views.length > 0 ? views : everyView(t)).map(({ page, label, icon }): DockThing => ({
            kind: `view`,
            key: `view/${page}`,
            label,
            press: { do: `view`, resource, page },
            open: false,
            ...own(`icon`, icon),
        })),
        ...apps.map((app): DockThing => ({
            kind: `app`,
            key: `app/${app.key}`,
            label: app.name,
            press: { do: `app`, resource, key: app.key },
            open: app.running === true,
            color: app.color,
            ...own(`image`, app.image),
        })),
    ];
};
