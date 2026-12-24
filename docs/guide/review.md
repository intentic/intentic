# Review and land an agent's work

Read what an agent changed, then bring it into your files or throw it away.

1. Press **Review** on the **Ready to land** bar, or **View changes** on the agent's card.
2. Read the diff. Move with `j` and `k`. Press `v` to mark a file viewed.
3. For a second opinion, open the card's menu, pick **Fresh session on this work**, then **Code review** or **Test**. The new session sees the work, not the conversation.
4. Press **Land now**. The work arrives as uncommitted changes under **Workspace ▸ Changes**.
5. Press **Commit**, then push.

To land without pressing, switch **Sandbox ▸ Agent** to **Advanced** and turn on **Finishing ▸ Land finished work automatically**. One chat can override it with **Holds on branch** or **Lands when done**.

## When it cannot land

If one file cannot apply, nothing lands. The card moves to **Attention** with **Couldn't land**.

- **Have the agent resolve it** redoes the merge on the agent's side.
- If you have uncommitted edits in the file, commit or discard them and land again.
- **Land with conflict markers** lands everything and leaves the clashes for you to fix.
- **Already merged** marks work you brought in yourself as landed.

## Good to know

- Landing does not move your branch. Your commit is what puts the work in history.
- Checks and reviews report on the work. They never block a land.
- A hands-off sandbox (**Intentic does**) accepts, saves and backs up clean work by itself. It says **Accept** for land, and **What changed** appears in the workspace only when something did not save by itself.
- To keep one chat out of that, turn on **Keep separate** under **More options** beside the message box. Its card says **Kept separate**, and **Accept** still brings the work in.
- Someone below maintainer sees **Request land** and waits for a maintainer.
- Finished agents are archived after 3 days. Nothing is deleted, and a new message brings one back. Change the time under **Sandbox ▸ Privacy & safety ▸ Keeping**.
- **Discard** removes the agent's branch and work for good.
