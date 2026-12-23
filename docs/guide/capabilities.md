# Connect a service or account

Give your agents something to reach: GitHub, a database, a mail account, a server, an MCP server or your own computer.

1. Open **Connections** and choose **Add a connection**. Pick a category, or **All** and search.
2. Pick a card and follow its steps to get the key or sign in.
3. Fill in the form and give the connection a name. **This will add to your sandbox** shows what saving changes.
4. Press **Test** if the card has it, then **Add**.

Agents can use it from their next turn.

An agent that needs something you have not connected asks on a card in its chat. The card also waits on **Asks**.
Answer it and the conversation carries on.

For your own MCP server, switch the page to **Advanced** and pick **Custom MCP server**. Keys of your own go under
**Sandbox**, **Secrets**.

## Good to know

- Agents mostly work with a stand-in. The sandbox adds the real key as the request goes out, and hides stored values
  in output.
- Some real values are still within an agent's reach: a database connection string, and the access token of your AI
  account. A turn running as you or a full access member can usually read the secret store.
- Short values, under 12 characters, are only hidden where they clearly look like a secret.
- A connection that changes the sandbox image is not ready until you approve the rebuild.
- **Remove** deletes the stored key along with the connection.
- [Roles](roles.md) decide which connections a conversation may use.
