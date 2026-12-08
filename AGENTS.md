# intentic

A TypeScript/Rust monorepo of `_area/package` packages; each package's README.md says what it is for. Test what you change with `pnpm --filter @intentic/<pkg> test <path>`.
Tests run on bun through `suites` (each package's `test` script), never vitest or jest; the vitest-style globals in test files are bun's.
