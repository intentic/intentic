# text-search

The searches behind the editor's search box, in a sandbox and over a folder on your own disk: text in files and file names, each one a ripgrep walk of the tree as it is on disk, with no index to build or keep.

## Rules

- Both searches see what the file tree shows: `.gitignore` applies, dotfiles are in, junk folders and agent worktrees are out.
- Inside `.intentic`, only its versioned part is searchable, even with ignored files on (`src/floor.ts`). `artifacts` adds the artifacts folder, for a person's search; an agent's never sets it.
- A caller with a folder that is no workspace brings its own rules (`admits`) and its own way to run ripgrep (`run`), as [local-files](../../_devices/local-files) does.
- A search that found nothing can be retried with one option changed, to say what would have matched.
- `_tools/output-cleaners` keeps its own copy of that retry for shell `rg` and `grep`; its tests hold the two together.

## Key files

- [src/text-search.ts](src/text-search.ts): text search and its limits.
- [src/file-search.ts](src/file-search.ts): file-name search and ranking.
- [src/floor.ts](src/floor.ts): what no search may return.
- [src/probes.ts](src/probes.ts): the retries for an empty result.
