# base

Small runtime helpers that the browser, the sandbox and other tiers must run identically: conditions, cleanup, async tools, fuzzy search, formatting, files, SQLite and git.

A helper belongs here when more than one tier applies the same rule. Two copies would disagree on screen.

## Rules

- Import by subpath; there is no index. This keeps Node code out of browser bundles.
- `when.ts` is a closed grammar with no calls or property access, because its strings come from extension manifests.
- Wrap text from outside (chat, web pages, tool results) with `outside-text` before an agent reads it. Use `evidence-fence` for someone else's words inside a brief.
- Cancel async work with an `AbortSignal`.
- Register teardown in a `DisposableStore` when you create the thing.
- Write files with `writeFileAtomic`.
- Every git command goes through the `git/` runner, which syncs writes so a crash does not corrupt the repository.

## Key files

- [src/when.ts](src/when.ts): the condition language manifests use.
- [src/async.ts](src/async.ts): debouncing, locks, retries, timeouts.
- [src/lifecycle.ts](src/lifecycle.ts): disposal.
- [src/text/outside-text.ts](src/text/outside-text.ts): the envelope for outside text.
- [src/fuzzy.ts](src/fuzzy.ts): quick-open ranking.
- [src/node/fs.ts](src/node/fs.ts): atomic writes.

## Commands

```sh
pnpm --filter @intentic/base test
```
