import type { CopyKind } from "../kind.js";
import { type ConversationsKindDeps, conversationsKind } from "./conversations-kind.js";
import { type FilesKindDeps, filesKind } from "./files-kind.js";
import { type RepoKindDeps, repoKind } from "./repo-kind.js";

export type ContentKindDeps = FilesKindDeps & RepoKindDeps & ConversationsKindDeps;

/** What people and agents made here. Conversations last: their branches are in the repositories. */
export const contentKinds = (deps: ContentKindDeps): readonly CopyKind[] => [filesKind(deps), repoKind(deps), conversationsKind(deps)];
