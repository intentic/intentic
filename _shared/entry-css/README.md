# entry-css

The cast bronze intentic.dev shares with the editor's loud button, as `--house-*` variables in one stylesheet.

## Rules

- Imported by relative path, not by package name.
- Nothing here styles an element. The site's looks and the app's skins read the variables.
- The screens before the editor (sign-in, the desktop hand-off) have no look of their own: they wear the reader's, in [_editor/web/src/features/auth/entry](../../_editor/web/src/features/auth/entry).

## Key files

- [house.css](house.css): the variables.
