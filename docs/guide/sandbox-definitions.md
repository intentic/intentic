# Copy a sandbox's setup with sandbox.toml

A sandbox.toml file lists a sandbox's repos, connections, tools and settings, so you can review it, commit it and set up another.

## Save one

1. Open **Sandbox ▸ Environment** and switch the page to **Advanced**.
2. Under **Export**, press **Download sandbox.toml**.

Once your workspace is on git, the sandbox also keeps its own there, as `.intentic/config/sandbox.toml`. It is written again when something changes, so don't edit it.

## Bring one in

1. In the other sandbox, open the same page. Under **Import**, press **Choose a file**.
2. Check the list. Things already there are marked **already here** and are left alone.
3. Press **Bring it in**, then read what is left to do by hand.

To see how a sandbox differs from a file without changing anything, press **Compare sandbox.toml**.

An agent can also create a new sandbox from a file. It asks you first:

```bash
sandboxes create <name> --on <computer> --definition ./team.sandbox.toml
```

## What is in the file

| Included | Never included |
| --- | --- |
| Repositories, by address | Passwords, keys and sign-ins |
| Connections, without credentials | Conversations and restore points |
| Names of secrets | Secret values |
| Extra tools you approved, Nix packages | Work you have not pushed |
| Settings you changed | |
| Hardware it needs: a GPU, memory, processor type | |

## Good to know

- A password or key inside a repository's or server's address is left out, and so are extra headers of a model endpoint that may hold one. The end of the file lists each, so you can sign in or enter it again.
- Nothing that acts on its own arrives switched on. Tool changes wait for your yes, automations and workspace extensions arrive off. Nix packages are listed for you to install.
- To carry your notes, skills and automations too, press **Publish** on the **Not published** row. It pushes your workspace to a private repository, and arrives only in an empty workspace.
- Hardware needs are set on the same page, under **Hardware it needs**. A new sandbox from the file is refused on a computer known to lack them, and a runner without them gets no work.
- An unknown line in the file is an error, so a typo can't pass unnoticed.
- To carry apps, files and sign-ins too, [copy from the other sandbox](copy-sandbox.md) or [move it](move-sandbox.md).
