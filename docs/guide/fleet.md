# Let an agent create sandboxes

Connect one sandbox to your account so its agent can create, move and remove your other sandboxes, asking you each time.

1. In the sandbox that should do this, open **Connections**, find **Sandbox fleet** and press **Allow**. Only the
   sandbox's owner can.
2. Ask the agent for a new sandbox. It runs a command like this:

```sh
sandboxes create reviewer --why "somewhere to run the nightly review"
```

3. Read the card in your conversation. It names the sandbox and the machine it will run on.
4. Say yes. The machine builds it.

| Command | What it does |
| --- | --- |
| `sandboxes ls` | Lists your sandboxes |
| `sandboxes create <name> --on <computer>` | Creates one on a machine you connected |
| `sandboxes move <name> --to <computer>` | Moves one. It is offline while it copies |
| `sandboxes remove <name>` | Removes one |

`create` also takes `--definition <file>`, a [sandbox definition](sandbox-definitions.md) that sets it up on first start.

## Good to know

- New sandboxes only run on [machines you connected](your-machine.md), never on a machine we run.
- A removed sandbox can be restored for a week from **Recently deleted**.
- An agent cannot remove or move the sandbox it runs in.
- To stop this, remove the **Sandbox fleet** card, or revoke its API token under **Settings**, **API tokens**.
- If you only need a different model or set of tools, use a [role](roles.md). If you only need more power, use a
  [remote runner](remote-runners.md).
