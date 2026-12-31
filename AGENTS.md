# intentic

A TypeScript/Blood/Rust monorepo of `_area/package` packages; each package's README.md says what it is for. Test what you change with `pnpm --filter @intentic/<pkg> test <path>`.
Tests run on bun through `suites` (each package's `test` script), never vitest or jest; the vitest-style globals in test files are bun's.
What the web editor gains, the native Android app gains in the same change wherever it makes sense on a phone: its core in `_editor/mobile-core` (Blood and Rust alike), its views in `_editor/android-app` (`knowledge/decision/web-features-come-to-the-native-app-in-the-same-change.md`).
The model is best in its empty state: what the harness tells it is limited to what it cannot know otherwise (its tools, this environment, the owner's settings). Never add guidance, turn notes, reminders or hooks that tell it how to work; fix the cause or remove steering (`knowledge/decision/no-patch-steering-of-agents.md`).
