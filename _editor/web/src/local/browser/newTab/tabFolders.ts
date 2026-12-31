import { basename, parentDir } from "@intentic/ui/path";
import type { LocalBrowserFolder, LocalBrowserListed } from "../../../app/environments/localHost";

// THE FOLDERS OF THIS PC'S OWN SANDBOX THAT STAND ON A NEW TAB, and under the + with it (2026-12-29): the ones the person pinned
// there from Files, then the ones they open files out of. The rest are found by typing (opener/openThings.ts).

/** With Files, Downloads and Contacts before them, what a person takes in at a glance. */
const MOST = 4;

export const foldersOnTab = (own: LocalBrowserListed | undefined): readonly LocalBrowserFolder[] =>
    (own?.folders ?? []).filter(({ pinned, often }) => pinned === true || often === true).slice(0, MOST);

export const folderName = ({ path }: LocalBrowserFolder): string => basename(path);

/** What it is in, which tells one "2026" from another; none for one at the root. */
export const folderIn = ({ path }: LocalBrowserFolder): string | undefined => parentDir(path) || undefined;
