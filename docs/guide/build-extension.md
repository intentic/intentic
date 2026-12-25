# Build an extension

Add your own screen, tool or connection to intentic, written by your agent or by you.

The quickest way is to ask your agent:

1. Open **Sandbox**, **Extensions**, press **Add**, then **New extension**.
2. Give it a name. Under **What should it do?**, say what you want.
3. Press **Create and start**. An agent writes it in a conversation you can watch.
4. Press **Land** on the work, or **Approve** under **Needs you**.

It lives in your workspace, with no build and no publishing:

```text
.intentic/config/workspace-extensions/<name>/
  intentic-extension.json
  extension.js
```

To write one by hand, copy the [example extension](https://github.com/intentic/extension-example). The
`intentic-extension.json` file lists everything it adds and every sandbox route it calls
([manifest reference](https://intentic.dev/docs/build/manifest/)). The code gets its API from `activate(api, context)`
([host API](https://intentic.dev/docs/build/host/)).

## Good to know

- Anything not declared in the manifest is refused.
- After editing the files, press **Reload extensions**.
- Without a build step, keep `extension.js` to one file, with no relative imports, and write views with `h()`.
- Style with the app's own classes, such as `text-muted`. One-off values like `w-[37px]` do nothing.
- A bundle you build must leave `vue`, `@tanstack/vue-query`, `@intentic/extension-api` and `@intentic/extension-ui`
  to the app.
- Commit the built files. Nothing is built at install.
