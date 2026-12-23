# Alerts

An alert is something worth a person's hand for the next few minutes and nothing after that: a post that is gaining an audience now, a customer typing in a chat. The sandbox interrupts for it, offers the finished action to send with one press, and says what happens if nobody comes.

```mermaid
flowchart LR
    agent["Agent or job<br/>alerts raise"] --> store(["alerts store<br/>in memory, with a clock"])
    store --> card["Card on every page<br/>+ its own sound"]
    store --> push["Push<br/>at once when nobody is at a screen,<br/>after a third of its time otherwise"]
    card -->|"send · skip"| store
    store -->|"answer, or time ran out"| wait["alerts wait"]
    wait --> act["The agent acts"]
    act -->|"alerts done"| card
```

## Why it is not a need, an approval or a finding

Everything else the sandbox asks a person waits as long as it takes. A need outlives its turn, a proposed post stays on Asks until its hour, and a finding sits in the Inbox. That calm is the point of those pages, so an alert is a separate thing and does not make any of them louder.

An alert always has two things the others lack. It has a deadline of one minute to one hour, and it has an `otherwise`: what happens when the time runs out, in words on the card. A person deep in other work can read that line and decide to let it happen. Whatever would still be worth doing after an hour is an ask, and the schema refuses a longer deadline.

Alerts are not listed on the Asks page. The card is on every page of the editor already, and an alert is over before anybody opens a list.

## The card

One card, at the foot of the notification lane, on whatever page the person is on ([`AlertCard.vue`](../../_editor/web/src/shell/alerts/AlertCard.vue)). It reads as the thread it is about to become: what somebody wrote, a line down to the reply ready to send under it, the other replies to pick from, then one sentence with the time left and what happens after it.

- **The source is drawn as what it is** ([`AlertSource.vue`](../../_editor/web/src/shell/alerts/AlertSource.vue)). With an `author` it is that person's post or message: their face with the platform's mark on it, name and handle, age, words with their links, `media`, the post they `quoted`, and `counts`. Without one it is a thing that happened, under its title. Every one of these is optional, and a card with only a `quote` still reads.
- **Nobody answers half a post unknowingly.** Long words fold with "Show more", and a picture or a quoted post is on the card.
- **The replies keep their places.** The picked one opens as the text box where it stands, with the face it goes out as beside it (`as`, or the reader's own). The order never changes, so an `otherwise` that names "the first reply" stays true.
- **Sent, it is the same thread.** The person's words stand under their own face, never under the author's.

- **It never takes the keyboard.** Somebody is mid-sentence when it arrives, so it appears without focus. The shortcut on the card (Alt+Shift+A, Ctrl+Alt+A on a Mac) goes to it from anywhere, Enter sends, and Escape folds it to one line.
- **What the person reads is what goes out.** A choice is the whole text, and an edit survives another pick, a fold and a page change.
- **One at a time.** The alert that runs out first is in front, and the card counts the rest. The daemon refuses a fourth open alert: a stack of interruptions is a list.
- **Two more minutes, once, for somebody writing.** When a person types with less than 90 seconds left, the card sends `hold`, and the store gives the alert two more minutes from then, once. Without it the raiser would act under the hands of the person answering.
- **It says how it ended.** After a press the card stands as "Sending…" until the raiser runs `alerts done`, then a receipt in its place says the result with its link. A failure offers the words to copy and the page to paste them on. If the time ran out first, a receipt says so.

## How loud, and when

| When | What happens |
| - | - |
| raised | the card, and the alert sound (a phrase of its own, the loudest of the three, on by default, under Settings ▸ Notifications & voice); a push at once when nobody is at a screen |
| a third of its time gone, untouched | a push although somebody is at a screen, and the sound once more |
| answered, skipped, withdrawn or out of time | the push is taken back from every device |

The browser tab's title carries the alert's own title while it is open, for a person who is in another window.

## The raiser's side

Three calls of the `alerts` command ([`bin/alerts`](../../_sandbox/sandbox/bin/alerts)): `raise` answers at once with an id, `wait` holds until it is over, for 90 seconds at most a call, and `done` says what came of it. `wait` exits 0 for an answer, 1 for a skip, 3 while the alert still stands, 4 when the time ran out, and 2 when there is no verdict. On 2 the raiser does nothing: the store is in memory, so a restart forgets an alert along with the turn that raised it, and acting on a guess cannot be taken back.

The daemon's clock decides between an answer and the deadline ([`alerts-store.ts`](../../_sandbox/sandbox/src/alerts/alerts-store.ts)). The first to reach the store wins and the other is told. Only the conversation that raised an alert may wait on it or close it. Reading and answering take the tier that may operate the sandbox.

A raiser that knows who wrote the thing should say so: `alerts --help` lists the fields, and a source sent as one flat `quote` is drawn as one.

Whether an alert may act without its person is the raiser's rule, not the store's. The store only makes it say so in `otherwise`.
