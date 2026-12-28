# What a conversation depends on

A conversation needs an AI account and a machine, and when one falls short it goes on by itself or waits for you.

![Waits for you: a spent allowance, a provider that is down, a plan that lacks the model, a refused sign-in, a nearly full disk, a runner that is off when you send. The rest goes on by itself.](chat-resources/reactions.svg)

## AI accounts

The sandbox reads what each account has left, where the provider tells, and remembers each refusal until it ends. Readings can lag.

| What happens | What the conversation does |
| --- | --- |
| The allowance is spent | Stops and keeps the work. Continue uses another account of that provider if one has room |
| The provider is down | Stops and keeps the work. Continue tries again |
| The sign-in is refused | Tries to renew a Claude sign-in. Any other waits until you reconnect it |
| The plan lacks the model | Keeps your message until you pick another model |

The first two wait for you, even overnight. To have the sandbox carry on after the reset or the outage, answer **Next** in the conversation. For every conversation, switch **Sandbox ▸ Agent** to **Advanced** and set **Finishing ▸ When a turn breaks**. A hands-off sandbox already does it.

## The sandbox's machine

| What happens | What the conversation does |
| --- | --- |
| Memory is short | Holds your message until there is room. Send again to start anyway |
| Many tests or builds start at once | Runs two at a time and queues the rest |
| The disk is nearly full | Warns you, and may hold a new conversation until you send again |
| The internet drops | Stops and keeps the work. Set to carry on, it does when the internet returns |
| The sandbox restarts | Picks the turn up again. Its background jobs are lost |

A sandbox we run stays awake while an agent works, until the plan's hours run out.

## Other computers

The sandbox checks every half minute that each one answers.

| What happens | What the conversation does |
| --- | --- |
| The [runner](remote-runners.md) it runs on is off when you send | Says so and runs nothing |
| That runner loses its connection mid-turn | The agent works on there and the conversation catches up. After an hour at most the turn stops, and its work comes with your next message |
| The computer for tests and builds is off | Runs them in the sandbox |
| A [connected computer](your-machine.md) is off | Tells the agent, which carries on |
