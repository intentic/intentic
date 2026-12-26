# Set up your first sandbox

Create a sandbox, connect your AI plan and land an agent's first change.

A sandbox is your agents' own computer. It runs on a machine: one we run, your own computer with the Desktop app or any computer where you run the setup command. You open it at https://app.intentic.dev.

1. Sign in at https://app.intentic.dev and go to **Home ▸ Add sandbox**.
2. Answer the questions and press **Create sandbox**:
   - **Who handles the code?** **I do** means you review and land. **Intentic does** means finished work is accepted, saved and backed up by itself.
   - **How careful should agents be?** **Comfort** lets most steps run. **Secure** makes more of them wait for you.
   - **Where it runs.** To use a computer of your own, open **More ways**, pick **A command for a server**, and run the command there without `sudo`.
3. Open **Sandbox ▸ Models** and sign in to a provider, or add an API key.
4. In **Workspace**, paste a repository address and press **Clone**. You can also press **Upload files** or **Start from scratch**.
5. Press **New agent**, or on a phone the line at the foot of the board. Write the task and how to check it.
6. For a first try, set **More composer settings ▸ Agent mode** to **Plan**, then send. Press **Approve** when the plan looks right.
7. When the bar reads **Ready to land**, press **Review** and read the changes.
8. Press **Land now**. The work arrives as uncommitted changes under **Workspace ▸ Changes**.
9. Press **Commit**.

The setup command looks like this. The app shows yours with its setup code filled in.

```bash
curl -fsSL https://intentic.dev/setup/<SETUP_CODE> | sh
```

The Desktop app for Windows and Linux is at https://intentic.dev/download/.

## Good to know

- Agents run on your own AI plan or key.
- In **Auto** mode an agent runs without asking. A new agent, on its own copy of the files, starts in **Auto**.
- Agents keep working after you close every screen. On your own machine, they stop while it sleeps.
- The free machine we run sleeps when idle, and wakes when you open the sandbox or a schedule is due.
- Next: [run several agents at once](parallel-agents.md) and [review their work](review.md).
