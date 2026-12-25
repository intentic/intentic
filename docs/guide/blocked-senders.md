# Stop spam and attacks from starting agents

When an agent meets abuse in work that started by itself, it flags who sent it. From then on, nothing from that sender starts an agent.

It covers everything that starts an agent on somebody else's words: issues, pull requests, failed runs, mail, messages in a chat app, visitor chats, bug reports and webhooks. A webhook is an address another service calls.

## What happens

1. Something arrives and an agent starts on it.
2. The agent sees spam, or an attempt to do damage: malicious code, or words meant to steer it.
3. It flags the sender, by what the service itself says about them: a GitHub account's number, a verified mail address, a member's ID in a chat app. Never by a name anyone can type.
4. Agents already working for that sender stop. The next input is stopped before any model reads it.

## See and change blocks

Open **Automations ▸ Blocked**. Each row says who, why, and what was stopped.

- **Lift** ends the block. **Lift and start on them** also hands over the newest messages it stopped.
- **Keep** makes it stay until you lift it.

In **Issues & PRs**, blocked items sink to the bottom of the list, marked blocked. You can still press an agent onto one yourself.

Or ask an agent to. It has a command:

```bash
blocks                                      # who is blocked, and why
blocks input --all                          # what arrived, and from whom
blocks add github.account=12345 --spam --why "Only links"
blocks lift b7f21c
```

## How long a block lasts

| Blocked | Ends after |
| --- | --- |
| One sender | 30 days, or never on their second offence |
| Something many share, such as a mail domain | 24 hours |
| Everybody new on a service, when many new senders are flagged within an hour | 24 hours |
| Anything a person blocked or kept | Only when lifted |

## Good to know

- An agent cannot block you, a member, anybody who can write to the repository, or anybody an automation's rules name.
- An agent cannot block a whole repository or channel.
- When you lift a block, agents cannot block that sender again for 30 days.
- A webhook signed by GitHub names its sender. For another service, say where in the call to look: `automations propose … --sender ticket.requester.id`.
- Plain IMAP servers cannot prove who sent a mail, so a block there covers only unproven mail in that name.
