# How a conversation works

The sandbox decides what each conversation is doing and which buttons work, so every screen shows the same.

A conversation is one agent on one task. A message to one at rest starts a **turn**: all the work the agent does before it stops.

![The sandbox knows what you asked, the AI accounts and the machines. It decides the state and the buttons, and every screen shows them.](chat/loop.svg)

The turn runs in the sandbox, or on [another computer](remote-runners.md) you picked. Closing your screen does not stop it.

## The eight states

![Working is in the middle. Idle, Asking you, Stopped and Blocked go back to Working when you act. Waiting and Returning go back by themselves. Ending follows a press of Stop.](chat/states.svg)

| State | What is going on | What you can do |
| --- | --- | --- |
| Idle | Nothing runs | Send a message |
| Working | A turn runs | Press Stop, or send more: it joins the turn or waits for its end |
| Asking you | The turn needs an answer or a yes | Answer, or press Stop |
| Ending | You pressed Stop and the turn winds down to Stopped | Wait a moment |
| Stopped | The turn ended early, as when a limit is reached | Press Continue, or send something else |
| Waiting | It goes by itself later, as when memory is short | Wait, or start it now |
| Returning | The sandbox brings the turn back, as after a restart | Wait |
| Blocked | Something must be fixed first, such as a sign-in | Fix it, or pick another account or model |

The screen often names the cause instead, such as **Limit reached · work kept**. On the **Agents** board, a conversation that is Asking you, Stopped or Blocked stands under **Attention**.

[What a conversation depends on](chat-resources.md) lists what can stop a turn.

## Good to know

- Stopping loses no work. What the agent changed stays until you [put it into your files or discard it](review.md).
- Stop and Continue never show together.
- A Continue belongs to its turn. If the conversation has moved on since, pressing it starts nothing.
- To answer with a password, press the key beside the field. The agent gets only its name.
- To go on with another account or model, pick it in the message box, then send or press Continue. The pick counts from the next turn.
- One of the same provider usually keeps the agent's memory of the conversation. Another provider starts fresh and reads up on it first.
