# Phone rules

A paired Android phone can be held to rules: apps closed at night, so many minutes a day, a break after twenty minutes of scrolling. The phone keeps them by itself and tells the sandbox when one is met, and an agent takes it from there: talks to the person who carries the phone, or changes the rules as far as it is allowed to.

```mermaid
flowchart LR
    manager["Manager<br/>sandbox owner or Full access"] -->|"writes the rules"| rules(["Rules<br/>daemon, auth root"])
    org["Organisation"] -->|"adds its own"| rules
    rules -->|"the whole policy, numbered"| phone["The Intentic app on the phone<br/>holds them offline"]
    phone -->|"signals"| daemon["Signals<br/>daemon"]
    daemon --> automation["Automation<br/>source: Phones"]
    automation --> assistant["The user's assistant"]
    assistant -->|"what it says"| push["Notification in the<br/>Intentic app"]
    assistant -->|"closes apps for a while"| rules
    assistant -.->|"asks for a change"| manager
```

"The Intentic app" here is either of two that hold rules: the chat app downloaded from intentic.dev, which carries both the conversation and the phone's half of this, or Intentic Device beside the chat app from Google Play ([which is which](../../_devices/android/README.md)).

Two people are named here, and they may be one. The **user** carries the phone. The **manager** writes its rules: the sandbox's owner, or a member with Full access. Each phone belongs to one sandbox, so different people's phones go in different sandboxes, and an organisation is what those share.

## Three layers

- **A rule** acts in the moment, on the phone, with no network and no model. It has a kind (`block`, `hours`, `limit`, `streak`), the apps it is about, and what it does when it is met: close the app, say so on the phone, or only report.
- **A closure** is the same thing once: these apps, from this minute until that one. It is for what no standing rule says, such as "that is enough for today, social media closes in five minutes".
- **A signal** is one short fact the phone sends about it: which rule, which app, how many minutes.
- **Judgement** is an agent's, over the signals. It is slow and costs model use, so nothing that must happen now waits for it.

A `streak` is minutes of scrolling with no pause longer than a breath and next to no typing. The phone counts it from the rhythm of scroll events alone and never from what is on the screen. That is what separates a feed from reading a long thread.

The shapes are in [`phone-rules.ts`](../../_shared/sandbox-contract/src/schemas/phone-rules.ts), shared by the daemon, the editor and the golden file the Android tests read.

## What the phone is sent

The daemon keeps each phone's rules and builds one policy from them ([`phone-policy.ts`](../../_sandbox/sandbox/src/phones/rules/phone-policy.ts)): the organisation's rules first, then the phone's own, with the exceptions that still stand. The phone always gets the whole of it under a number that only grows, so one that missed three edits needs only the last. A phone that is asleep is woken through the push relay, and every phone is sent its policy again when it connects.

A closure is sent the same way, with both of its times in it, so the phone needs no connection to close the apps, nor to open them again. It says beforehand what will close and when. Where a closed app would have opened it shows why, and what was offered instead: a link or another app. The phone measures the time it lasts by how long it has been running, so moving the clock neither ends nor stretches one that has begun.

Signals go the other way. The phone numbers them and keeps them until the daemon says it has them, so nothing is lost while it is offline. A signal older than a day is kept on the phone's page but wakes no automation.

## Managed and unmanaged

An unmanaged phone's rules are its user's own. They can switch them off on the phone, and an app is closed by sending the person back to the home screen.

A managed phone holds its rules until the manager lets go. How well it can depends on whether the Intentic app is the phone's *device owner*, which Android only allows on a phone set up for it from the start ([the phones extension](../../_extensions/phones/README.md) has the steps):

- **With device ownership**, Android itself closes the apps, and refuses to remove either Intentic app, silence it, change the clock or reset the phone from its settings.
- **Without it**, the user can still accept being managed and the manager's rules apply, but an app is closed as on an unmanaged phone, and the user can switch off the access that takes. The phone's page says which of the two holds.

- **The user is asked first.** Management starts only when they accept it on the phone, which names who will manage it.
- **Nothing is hidden.** The phone lists every rule, everything it reports and who manages it. Opening a closed app says so: in Android's own dialog on a device-owner phone, which leads to the rules, and otherwise in a notice from the Intentic app that names the rule and until when it holds.
- **There is a way out with no sandbox.** Switching management on makes a 12-digit recovery code. The phone holds only a hash of it, so typing the code there releases it offline. The manager reads the code on the phone's page. A phone that was away when management was switched off keeps its code until it hears of it, and the card of a managed phone cannot be removed.
- **Silence is reported.** A managed phone nobody has heard from for half a day, or one that can no longer hold its rules, is told to its managers whatever automations there are.

### The agent on a managed phone

On an unmanaged phone the person holding it decides what an agent may touch: which apps, and when it is paused. On a managed phone that is the manager's to decide, because the agent there works for them.

- **It reaches every app.** Accepting management switches everything on the phone's card on, and the phone asks its user nothing. The manager can narrow the card afterwards.
- **Its user cannot stop it.** The pause switch, the Quick Settings tile and the notice's Pause are gone, a pause made before is lifted, the phone stays connected, and neither app can be signed out or unpaired there.
- **The consent screen says all of this first.** What the agent will be able to do stands above the rules in what the user accepts.
- **Some screens stay the user's.** The agent never acts in Intentic's own apps, on the home screen, in Settings or on Android's permission and install screens, since that is where the user consents and where the way out is.

The emergency dialler, the home screen, the keyboard, Android's settings and Intentic's own apps are never closed or counted, whatever a rule says.

## What an agent may change

The person a rule holds is the person talking to the agent, so an agent's instructions cannot be what protects the rule. Three things in code do.

- **Where the rules are kept.** They are in `phone-rules.json` under the auth root, not in `.intentic/config/`, which agents can write.
- **The bounds.** `config.agent` says how many minutes of exceptions an agent may give in a day, over all rules together, and whether it may tighten them. The daemon counts ([`phone-time.ts`](../../_sandbox/sandbox/src/phones/rules/phone-time.ts)); asking twice, or in two conversations at once, gives no more. Anything past the bounds becomes a request to the manager: a time request on the phone's page, or a `phone-rules` [need](needs.md) for a changed rule. Both reach the manager's phone, and a yes changes the rule.
- **No commands.** An agent that can run a shell runs as root and could rewrite anything. So management is refused while the user's own access lets their agents run commands or scripts, and the phone's page warns if that access changes later. A guided assistant (below) is measured by its role's access too, since that is what it works with.

An agent granted a phone gets the `phones` tools ([`phone-rules-tools.ts`](../../_sandbox/sandbox/src/phones/rules/phone-rules-tools.ts)): read the rules and the signals, give time, propose rules, and close apps for a while (`close_apps`, and `open_apps` before their time). Closing is tightening, so on a managed phone it needs the manager's yes to that once, on the phone's page; an agent working for the manager alone needs none. What the manager closed, an agent cannot open. They are separate from the phone's own tools, which work its screen, so an agent can look after a phone's rules without being able to touch it, and the other way round.

## Waking an agent

Phones are a source in [automations](automations.md): pick the signal and the phone, and where the event goes. Two targets matter here.

- **A person's assistant** (`assistant`, by address). The event lands in the conversation that person keeps with the sandbox, opened for them if they never have. The turn is theirs: their access, their areas, private to them. What the assistant answers is sent to their devices as a notification with its own words. An answer of exactly `Nothing to say.` sends nothing.
- **A new agent**, for work nobody needs to be told of.

An assistant can also wake itself. `later` books one wake-up in its own conversation, up to a day ahead, which is how "I will ask you again in twenty minutes" is kept. It is every agent's tool, not the phone's.

## Whose assistant it is

By default an assistant is its person's own. It works by `.intentic/config/home.md`, reaches what they reach, and is private to them. That suits somebody who manages their own phone.

On a phone somebody else manages, the manager can **guide** the assistant instead, by giving it a [role](access.md#guided-assistants) on that person's row (People & access, the person, Their assistant). Then:

- it works by the role's prompt, which is where the manager writes the plan: what is expected, what to encourage, how to speak, when to say nothing;
- it reaches what the role's access holds, which may be more than its person has: the phone's card, for one;
- the sandbox's owner may read it and speak in it, and everybody in it is told apart by their sign-in;
- its person talks with it and stops what they asked for. What the manager asked for, or what the phone or an automation set off, is not theirs to stop, undo or mute.

The agent is told who is speaking from the sign-in, never from what a message says about its author, and that what the owner or a manager asked for stands until one of them changes it ([`speaker-note.ts`](../../_sandbox/sandbox/src/agent/context/speaker-note.ts)). That is guidance to a model. What holds when it is talked round is what the list above says is code.

A notification's text is written by strangers. When the manager turns on watching for phrases, matching happens on the phone; a notification that matches nothing never leaves it, and one that does reaches the agent sealed as outside content. The phone says that it is watching.

## Who sees what

The user sees everything about their own phone except the recovery code. The manager sees the rules and the signals. The conversation between the user and an assistant of their own is private to the user like any other, and a manager answering a rule change asked for in it sees the card and nothing else of it. A guided assistant's conversation is open to the sandbox's owner from the start, and its person is told so in it. One that was private before it was guided stays private until its person shares it.

## An organisation's rules

An organisation can hold rules on every phone of its sandboxes (`phoneRules` in its [policy](organisations.md)). They are listed with the phone's own, nobody in the sandbox can change them, and no exception can lift them. An unmanaged phone holds them only as far as its user leaves its rules switched on.

## Limits

- Android only. iOS lets no app close another or see the rhythm of scrolling without Apple's own family controls.
- The chat app from Google Play cannot hold rules. The one from intentic.dev can, and so can Intentic Device beside the Play one.
- A guided assistant is open to the sandbox's owner only. Someone else with Full access manages the phone and the role, and does not see the conversation.
- The user can mute one kind of the app's notifications under Android's settings, though not all of them. The sandbox hears of it, and a closed app still says why.
- Without device ownership a rule is a nudge: its user can switch off the access it depends on. The sandbox hears of it.
- A user who looks for a way round finds a few: a browser or an app no rule names, or a limited app in one half of a split screen while they touch the other. [The Android side](../../_devices/android/README.md#rules-on-this-phone) lists them all. A rule over every app but a few leaves the least room.
- Some apps draw their own scrolling and tell Android nothing of it. A scrolling rule does nothing for those; a time limit does.
- A factory reset from the phone's recovery menu clears a managed phone. It then goes silent, which the manager is told.
