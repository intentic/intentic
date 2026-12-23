# Publish an extension

List your extension so others can install it from their sandbox in one click.

1. Put it in a public GitHub repository, with `intentic-extension.json` at the root and the built files committed.
2. Add the topic `intentic-extension` to the repository.
3. Wait. A nightly job opens a pull request on the [registry](https://github.com/intentic/registry), fixed to your
   latest commit.
4. A scan and an agent's audit read the code. When both pass, a maintainer merges it.

To release a new version, push it and open a pull request on the registry that changes your entry's `sha`.

For an extension in a subfolder, or on GitLab, Codeberg or Bitbucket, add the entry to
`.claude-plugin/marketplace.json` yourself:

```json
{
  "name": "acme.incidents",
  "kind": "extension",
  "trust": "listed",
  "source": { "source": "git-subdir", "url": "https://gitlab.com/acme/tools.git", "path": "incidents", "sha": "<40 characters>" }
}
```

## Good to know

- Listing is optional. Anyone can install from your repository address with **Extension from git**.
- Any git repository with that `marketplace.json` file can be a registry of your own.
- **Listed** does not mean a person read your code. Ask for **Verified** in your pull request. It covers one commit.
- A new version that asks for more powers, or needs a newer app, waits for each owner's approval.
- A new listing whose `publisher.name` is taken by another repository is skipped.
