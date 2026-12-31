import type { ChangeStatus, ShownChange, ShownChanges } from "@intentic/extension-api";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { type DiffStat, type Item, refOf } from "./wire";

// What a pull request changes, as the app draws a changed file: git's own word for what happened to it, and the name apart
// from the folder it is in.

type ChangedFile = DiffStat[`changed`][number];

// The forges' words (GitHub's `status`; GitLab's flags, which the daemon says in the same ones) as git's.
const STATUS: Readonly<Record<string, ChangeStatus>> = { added: `added`, copied: `added`, removed: `deleted`, renamed: `renamed` };

export const changeOf = ({ path, additions, deletions, status, was }: ChangedFile): ShownChange => ({
    path,
    status: STATUS[status ?? ``] ?? `modified`,
    additions,
    deletions,
    ...(was === undefined ? {} : { from: was }),
});

export const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf(`/`)));

/** The change as the app's viewer takes it, opened on one file; undefined where the forge would not say between which
 *  commits it runs, so no file can be read. */
export const shownChangesOf = (
    item: Item,
    diff: DiffStat,
    open: string,
    { sourceLabel, read }: { readonly sourceLabel: string; readonly read: (path: string) => Promise<FileDiff> },
): ShownChanges | undefined =>
    diff.from === undefined || diff.to === undefined
        ? undefined
        : {
              // The commits, not the item alone: a branch pushed to again is another change.
              key: `forge:${item.id}:${diff.from}:${diff.to}`,
              scope: item.repo,
              title: `${refOf(item)} ${item.title}`,
              files: diff.changed.map(changeOf),
              open,
              read: ({ path }) => read(path),
              source: { label: sourceLabel, url: filesPageOf(item) },
          };

/** The forge's own page of what a pull request changes. */
export const filesPageOf = (item: Pick<Item, `host` | `url`>): string => `${item.url}/${item.host === `gitlab` ? `diffs` : `files`}`;
