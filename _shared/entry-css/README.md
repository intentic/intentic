# entry-css

The metals intentic.dev shares with the editor, and the look of the editor's sign-in and setup screens, in two stylesheets.

`house.css` holds only `--house-*` variables (bronze, frames, glows); the site and the editor both import it. `entry.css` styles the editor screens inside `.entry`, leaving the rest of the editor's theme alone.

## Rules

- Both are imported by relative path, not by package name.
- Ember is for small marks, never broad fills.
- The light half of `entry.css` copies the metals of the site's Paper look. The site's `check-looks.mjs` fails when they differ.
- Screens add layout, never colour.

## Key files

- [house.css](house.css): the shared variables.
- [entry.css](entry.css): the `.entry` styles, with their light version.
- [../../_site/site/scripts/check-looks.mjs](../../_site/site/scripts/check-looks.mjs): the drift check.
