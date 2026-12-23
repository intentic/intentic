# scaffold

Creates an app monorepo from a template repository, for the `intentic` command and the sandbox daemon.

The template repository describes itself in `templates.json`. A workspace can point at another one in
`.intentic/config/templates.json`. Running git is left to `@intentic/base/git`.

## Key files

- [src/inject-template.ts](src/inject-template.ts): fetching the template and adding apps.
- [src/template-manifest.ts](src/template-manifest.ts): the shape of `templates.json`.
- [src/index.ts](src/index.ts): the exports.
