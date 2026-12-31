import type { AppFile } from "@intentic/sandbox-contract/schemas/native-apps";
import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type ForeignKind, foreignKind } from "../../../../models/install/installers";
import type { InstallWay } from "./installWays";

// THE WORDS OF THE INSTALL SHEET, each by its own literal key.

const facts = (...said: (string | undefined)[]): string => said.filter((fact) => fact !== undefined && fact !== ``).join(` · `);

/** Where it was downloaded from, as the sandbox wrote it down; undefined where nobody knows. */
export const fromLine = ({ from }: AppFile): string | undefined =>
    from === undefined ? undefined : t(`run.install.from`, { site: from.kind === `web` ? from.host : from.name });

export const fileLine = ({ file, size }: AppFile): string => facts(file, formatBytes(size));
export const makerLine = ({ publisher, version }: AppFile): string => facts(publisher, version);

const supportNote = (support: AppFile[`support`]): string | undefined => {
    if (support === undefined) {
        return undefined;
    }
    const adds = support.bytes === undefined ? t(`run.install.adds`) : t(`run.install.addsSized`, { size: formatBytes(support.bytes) });
    return support.restarts ? facts(adds, t(`run.install.restarts`)) : adds;
};

/** One way as a row: what it is, over what it means. */
export const wayWords = (way: InstallWay, file: AppFile): { readonly title: string; readonly note: string | undefined } => {
    switch (way.kind) {
        case `have`:
            return { title: t(`run.install.have`, { name: way.app.name }), note: t(`run.install.haveNote`) };
        case `catalog`:
            return {
                title: way.fit.build === `linux` ? t(`run.install.forLinux`, { name: file.name }) : t(`run.install.fromCatalog`, { name: file.name }),
                note: facts(t(`run.install.catalog`), way.fit.downloadBytes === undefined ? undefined : formatBytes(way.fit.downloadBytes)),
            };
        case `here`:
            return {
                title: t(`run.install.here`),
                note: file.build === `windows` ? (supportNote(way.support) ?? t(`run.install.withWine`)) : undefined,
            };
        case `computer`:
            return { title: t(`run.install.on`, { place: way.place.label }), note: t(`run.install.onNote`) };
    }
};

/** The one way there is, with nothing to tell it from. */
export const onlyWords = (way: InstallWay, file: AppFile): { readonly title: string; readonly note: string | undefined } => {
    const words = wayWords(way, file);
    switch (way.kind) {
        case `here`:
            return { ...words, title: t(`run.install.onlyHere`) };
        case `computer`:
            return { ...words, title: t(`run.install.onlyOn`, { place: way.place.label }) };
        default:
            return words;
    }
};

const FOREIGN_WORDS: Readonly<Record<ForeignKind, () => string>> = {
    rpm: () => t(`run.install.isRpm`),
    flatpak: () => t(`run.install.isFlatpak`),
    snap: () => t(`run.install.isSnap`),
    mac: () => t(`run.install.isMac`),
    store: () => t(`run.install.isStore`),
    script: () => t(`run.install.isScript`),
};

/** Why the file itself is not one of the ways. */
export const whyNot = (file: AppFile): string => {
    const kind = foreignKind(file.file);
    return file.problem ?? (kind === undefined ? t(`run.install.notTaken`) : FOREIGN_WORDS[kind]());
};
