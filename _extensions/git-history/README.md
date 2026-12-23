# git-history

The Git tab of a repository's panel: its commit graph across every ref, with branch, tag, stash, merge, rebase and undo actions on it.

Every git operation is a daemon route listed in the manifest's `permissions.sandbox`; the extension never touches the repository itself.

## Rules

- Nothing here switches the shared workspace off a repository's main line. A branch offers View in Workspace and Start agent from.
- Undo walks the branch back over its last move; Checkpoints restore the working tree instead.
- Search covers only the pages of history already loaded.

## Key files

- [src/extension.ts](src/extension.ts): the repository tab, the root document and the command.
- [src/GitHistoryTab.vue](src/GitHistoryTab.vue): the graph and its menus.
- [src/graph/graphLayout.ts](src/graph/graphLayout.ts): lane and colour geometry.
- [src/useGitLog.ts](src/useGitLog.ts): the paged log.
