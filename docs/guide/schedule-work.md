# Schedule work for an agent

Have an agent start by itself at a set time, when something happens, or when a check passes.

1. Open **Automations** and press **New automation**.
2. Give it a name and write its **Instructions** as you would ask in a conversation. Or use **Start from a template**.
3. Set **When**: a schedule, one moment, a webhook (an address another service calls), a live source such as mail or a chat app, or something in the sandbox such as work landing.
4. Set **Runs**: a new agent, a conversation you already have, or only a notification.
5. Optional: under **If**, add a command or web page check. It runs first, with no model, and only a pass goes on.
6. Optional: under **Before it runs**, choose **Asks you first** or **Waits, then runs**. Held runs wait in **Attention** on the Agents board.
7. Optional: under **Finished work**, choose **Kept separate**. What its agents change then waits on each card until you press **Accept**.
8. Press **Create**.

## Watches and loops

A conversation can set these on itself. They show under **Conversations** in Automations.

- A **watch** runs a check and wakes the conversation when it passes. It checks every minute and gives up after two hours unless told otherwise, a day at most.
- A **loop** repeats a task in new runs, each starting fresh, until it is done. Start one from the message box under **Loop or chain of steps**.

An agent can also propose an automation, which you approve:

```bash
automations propose morning-brief --cron '0 9 * * *' --guard 'true' --target new \
  --prompt "Summarise what landed yesterday" --why "a brief ready each morning"
```

## Good to know

- Schedules use the clock under **Sandbox ▸ Agent ▸ Finishing** (switch the page to **Advanced**), unless the automation names its own zone.
- Mail, chat apps and issues can carry spam. An agent that meets it [blocks the sender](blocked-senders.md).
- A failing automation keeps firing and is listed under **Errors**. To have it switched off after repeated failures, use **Stop a failing automation** in the same place.
- A new agent from an automation uses the models listed under **Medium**. Change them under [Choose a model](models.md).
- Your own machine must be awake at the set time. A free machine we run wakes for it while it has awake hours left.
