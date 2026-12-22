# Phone rules

A paired Android phone can be held to rules: apps closed at night, so many minutes a day, a break after twenty minutes of scrolling. The phone keeps them by itself and tells the sandbox when one is met, and an agent takes it from there: talks to the person who carries the phone, or changes the rules as far as it is allowed to.

```mermaid
flowchart LR
    manager["Manager<br/>sandbox owner or Full access"] -->|"writes the rules"| rules(["Rules<br/>daemon, auth root"])
    org["Organisation"] -->|"adds its own"| rules
    rules -->|"the whole policy, numbered"| phone["Intentic Device<br/>holds them offline"]
    phone -->|"signals"| daemon["Signals<br/>daemon"]
    daemon --> automation["Automation<br/>source: Phones"]
    automation --> assistant["The user's assistant"]
    assistant -->|"what it says"| push["Notification in the<br/>Intentic app"]
    assistant -.->|"asks for a change"| manager
```

Two people are named here, and they may be one. The **user** carries the phone. The **manager** writes its rules: the sandbox's owner, or a member with Full access. Each phone belongs to one sandbox, so different people's phones go in different sandboxes, and an organisation is what those share.

## Three layers

- **A rule** acts in the moment, on the phone, with no network and no model. It has a kind (`block`, `hours`, `limit`, `streak`), the apps it is about, and what it does when it is met: close the app, say so on the phone, or only report.
- **A signal** is one short fact the phone sends about it: which rule, which app, how many minutes.
- **Judgement** is an agent's, over the signals. It is slow and costs model use, so nothing that must happen now waits for it.

A `streak` is minutes of scrolling with no pause longer than a breath and next to no typing. The phone counts it from the rhythm of scroll events alone and never from what is on the screen. That is what separates a feed from reading a long thread.

The shapes are in [`phone-rules.ts`](../../_shared/sandbox-contract/src/schemas/phone-rules.ts), shared by the daemon, the editor and the golden file the Android tests read.

## What the phone is sent

The daemon keeps each phone's rules and builds one policy from them ([`phone-policy.ts`](../../_sandbox/sandbox/src/phones/rules/phone-policy.ts)): the organisation's rules first, then the phone's own, with the exceptions that still stand. The phone always gets the whole of it under a number that only grows, so one that missed three edits needs only the last. A phone that is asleep is woken through the push relay, and every phone is sent its policy again when it connects.

Signals go the other way. The phone numbers them and keeps them until the daemon says it has them, so nothing is lost while it is offline. A signal older than a day is kept on the phone's page but wakes no automation.

## Managed and unmanaged

An unmanaged phone's rules are its user's own. They can switch them off on the phone, and an app is closed by sending the person back to the home screen.

A managed phone holds its rules until the manager lets go. How well it can depends on whether Intentic Device is the phone's *device owner*, which Android only allows on a phone set up for it from the start ([the phones extension](../../_extensions/phones/README.md) has the steps):

- **With device ownership**, Android itself closes the apps, and refuses to remove the app, change the clock or reset the phone from its settings.
- **Without it**, the user can still accept being managed and the manager's rules apply, but an app is closed as on an unmanaged phone, and the user can switch off the access that takes. The phone's page says which of the two holds.

- **The user is asked first.** Management starts only when they accept it on the phone, which names who will manage it.
- **Nothing is hidden.** The phone lists every rule, everything it reports and who manages it. Opening a closed app says so: in Android's own dialog on a device-owner phone, which leads to the rules, and otherwise in a notice from Intentic Device that names the rule and until when it holds.
- **There is a way out with no sandbox.** Switching management on makes a 12-digit recovery code. The phone holds only a hash of it, so typing the code there releases it offline. The manager reads the code on the phone's page. A phone that was away when management was switched off keeps its code until it hears of it, and the card of a managed phone cannot be removed.
- **Silence is reported.** A managed phone nobody has heard from for half a day, or one that can no longer hold its rules, is told to its managers whatever automations there are.

The emergency dialler, the home screen, the keyboard, Android's settings and Intentic's own apps are never closed or counted, whatever a rule says.

## What an agent may change

The person a rule holds is the person talking to the agent, so an agent's instructions cannot be what protects the rule. Three things in code do.

- **Where the rules are kept.** They are in `phone-rules.json` under the auth root, not in `.intentic/config/`, which agents can write.
- **The bounds.** `config.agent` says how many minutes of exceptions an agent may give in a day, over all rules together, and whether it may tighten them. The daemon counts ([`phone-time.ts`](../../_sandbox/sandbox/src/phones/rules/phone-time.ts)); asking twice, or in two conversations at once, gives no more. Anything past the bounds becomes a request to the manager: a time request on the phone's page, or a `phone-rules` [need](needs.md) for a changed rule. Both reach the manager's phone, and a yes changes the rule.
- **No commands.** An agent that can run a shell runs as root and could rewrite anything. So management is refused while the user's own access lets their agents run commands or scripts, and the phone's page warns if that access changes later.

An agent granted a phone gets the `phones` tools ([`phone-rules-tools.ts`](../../_sandbox/sandbox/src/phones/rules/phone-rules-tools.ts)): read the rules and the signals, give time, propose rules. They are separate from the phone's own tools, which work its screen, so an agent can look after a phone's rules without being able to touch it, and the other way round.

## Waking an agent

Phones are a source in [automations](automations.md): pick the signal and the phone, and where the event goes. Two targets matter here.

- **A person's assistant** (`assistant`, by address). The event lands in the conversation that person keeps with the sandbox, opened for them if they never have. The turn is theirs: their access, their areas, private to them. What the assistant answers is sent to their devices as a notification with its own words. An answer of exactly `Nothing to say.` sends nothing.
- **A new agent**, for work nobody needs to be told of.

What an assistant works by is `.intentic/config/home.md`. The default is written for somebody directing work on code, so a sandbox kept for one person's phone should have its own: who they are, what they want help with, how to speak to them, and when to say nothing.

A notification's text is written by strangers. When the manager turns on watching for phrases, matching happens on the phone; a notification that matches nothing never leaves it, and one that does reaches the agent sealed as outside content. The phone says that it is watching.

## Who sees what

The user sees everything about their own phone except the recovery code. The manager sees the rules and the signals. The conversation between the user and their assistant is private to the user like any other, and a manager answering a rule change asked for in it sees the card and nothing else of it.

## An organisation's rules

An organisation can hold rules on every phone of its sandboxes (`phoneRules` in its [policy](organisations.md)). They are listed with the phone's own, nobody in the sandbox can change them, and no exception can lift them. An unmanaged phone holds them only as far as its user leaves its rules switched on.

## Limits

- Android only. iOS lets no app close another or see the rhythm of scrolling without Apple's own family controls.
- The app from Google Play cannot hold rules; Intentic Device from intentic.dev can.
- Without device ownership a rule is a nudge: its user can switch off the access it depends on. The sandbox hears of it.
- A user who looks for a way round finds a few: a browser or an app no rule names, or a limited app in one half of a split screen while they touch the other. [Intentic Device](../../_devices/android/README.md) lists them all. A rule over every app but a few leaves the least room.
- Some apps draw their own scrolling and tell Android nothing of it. A scrolling rule does nothing for those; a time limit does.
- A factory reset from the phone's recovery menu clears a managed phone. It then goes silent, which the manager is told.
