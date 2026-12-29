# Reaching the workspace from a phone or another computer, and letting others in

## The link

The app is **https://app.intentic.dev**, in any browser on any device, signed in with the account the sandbox was set
up with (Google, or a six-digit code mailed to any address). It talks to each sandbox directly, and no port has to be
opened: every sandbox, hosted or on the owner's machine, dials out to intentic's ingress and is reached at
`sandbox-<id>.sbx.intentic.dev` (**Sandbox URL**, Overview's Advanced side). A sandbox on the owner's own computer
answers only while that computer and its container run.

## On a phone

- Below 768 px wide the app has a phone layout: the **Agents** board with a rail of icons down its left (the sandbox's
  logo opens the **Menu**: switch sandbox, what it needs, who is here, then each section, **Terminal**, **Sandbox**,
  **+** to add a connection, and the avatar for Settings). A chat opens full screen from its card. Geek metrics and the
  composer's usage readouts are desktop-only.
- The browser's own Add to Home Screen / Install app installs it (a web manifest with **Chat** and **Agents**
  shortcuts). There is no install button in the app. Push on iPhone needs that install first.
- Setting up a new sandbox needs a terminal and Docker on the target machine. On a phone, setup offers to email the
  link to that screen.
- Android and iOS shells of the same app exist in the repository. Do not promise a store listing.
- Letting the agent WORK on a phone (its screen, apps, files) takes the Android app from intentic.dev/phone, which chats
  too: signed in, **Agent on this phone** in its menu connects it, or scan the QR code on an Android phone card in
  Connections. The app on Google Play may not tap or type; Intentic Device, from the same page, adds that beside it.
  Android only.
- A person can see and use a paired Android phone's screen in the editor, as a computer's: two switches on the phone's
  card in Connections (**Let people see the screen**, **Let people tap and type**), both off to start and apart from the
  agent's, then **Screen** on the phone's page. Tapping and typing need the app from intentic.dev/phone.
- A paired phone can be held to rules, which it keeps by itself with no network: apps closed at some hours, minutes a
  day, a break after so many minutes of scrolling. They are on the phone's page under Phones. `mcp__phones__*` (only
  with a phone granted) reads them and what the phone reported, gives more time and proposes changes, as far as whoever
  manages the phone allows; past that it asks them. `close_apps` closes apps once, now or in some minutes, for a while. `automations propose <id> --on phone --event rule_met --target
  assistant:<address>` tells the person's own assistant when a rule is met.
- A **managed** phone answers to whoever manages it: its user cannot switch off its rules or its agent, or remove the app.
  Setting one up needs a reset phone and a computer once (the phones extension's README has the commands).
- Somebody whose access is their assistant only can have that assistant guided by whoever manages the sandbox: **Access**,
  the person, **Their assistant**, **New guide**. It then works by that role and reaches what the role may.

## The desktop app

**Intentic** for Windows and Linux (no macOS build yet), from intentic.dev, sets up and runs a sandbox on that computer
and opens app.intentic.dev in its window. Its tray opens the sandbox, stops and starts it, and offers what waits: an
update, a repair. Everything else is under **This computer**. Any browser reaches the same sandbox without it. It shows
the system's notifications itself (an agent needs the owner, a turn they started finished) and badges its tray and
taskbar icon (Settings ▸ Notifications).

## Other people

**Sandbox ▸ Access** (`/sandbox/access`) has four tabs (`?section=`): **People** (`people`), **Shared access**
(`shared`), **Ways in** (`ways-in`), **Allowed** (`allowed`). A member below maintainer sees People and Ways in only.

**People** shows everyone as tiles, the owner first, each with what they can do (Can see, Runs agents, Edits, Chats,
Manages). **Add person** asks for an email address. The person starts read-only (sees the workspace, runs no agents,
uses no connection or secret) and the invite goes out at once, lasting 7 days, for that address only. Their panel saves
each change as it is made, with **Resend** and **Remove** in its header. It asks **Access**, **Shared access** and
**Agents**, then what they reach, a row per kind of thing that opens on its picker. Advanced shows every row:

- **Agents**: Off (they watch), Chat with roles (only the roles that start in their folders, named as folders are
  picked), or Run agents (their work lands only when someone who manages the sandbox lands it).
- **Folders**: the whole workspace, or only the folders picked off the tree. Their agents work inside the same ones.
- **Can edit by hand**: nothing, everything they see, or some folders, apart from agents.
- **Connections and secrets**: all, or only the ones ticked. Enforced: what is left out is never loaded into their
  conversations and every use is refused with no card that could release it. A conversation can use only what every
  person who wrote in it may use. Docker, a VPN, a network disk and a local model hold no credential, so they are
  always available.
- **AI accounts**: all, or only the ones ticked: which model accounts pay for their turns.
- **Tools** and **Extensions**: the most their conversations' tools may be.
- **Full access** (managing the sandbox): land work, publish, settings, providers and connections. AI accounts and
  connections stay as pickers under it. It includes a terminal, which can get around every limit, so it is for people
  the owner trusts.
- **Sign in with an emailed code**: on by default outside Gmail. Google and passkeys always work.

An answer the sandbox would refuse waits in the panel as **Not saved** with the reason. Only the owner adds people or
changes their access.

Under the people, **Bots** are who unattended work runs as (automations, sender rules, contacts and tokens name one in
`runAs`), each acting for a person and holding a shared access or none. An API token that names a bot sees and changes
what that bot may, on every request; one that names none acts for the owner.

**Shared access** is reusable access (say, Interns) that people, bots and roles hold, asked in the same rows. Whoever
holds one has what it says now: changing it changes them all, and one that is gone leaves them nothing. A role's limits
can also be edited on the role (`roles-and-models.md`). **Ways in** holds passkeys (they belong to the sandbox and work
while app.intentic.dev is down), **Require a passkey to open this sandbox** with its recovery codes, **Previews**
(whether a process preview is open to anyone with its address), the signed-in browsers with **Sign out everywhere**, API
tokens (**New token**) and a count of the other ways in (webhooks, gated chains of steps, CI, paired machines).
**Allowed** lists what conversations were allowed past their role or folders and the sandbox-wide
yeses, each with Revoke.

Other sandboxes reach this one as contacts, on **Messages ▸ Contacts**, never on Access (the `contacts` skill).

## Private conversations

The house rule is on Access ▸ People, **Who reads whose conversations**: **Everyone** (the default), **The author
chooses**, or **Private by default**. An organisation can fix it. Under the last two, each person's assistant (**Your
assistant**) is private to them, and their own default for new chats is in their Settings.

- A private conversation's words (title, transcript, prompts, its subagents' reports) are read only by its author and
  the people they add from the chat header's **Private** pill. Its work is not private: the diff stays on the board,
  and what lands is the team's.
- Everyone else sees a sealed card, **Private conversation**, with whose it is, its lane and its diff, and can **Ask**
  its author (**Show for a day**, **Add**, **Decline**).
- Nobody reads past a seal by role, the owner and Full access included, and no agent does: a turn reads other
  conversations only as the people it acts for. The owner alone can **Open without asking**, with a reason and their
  passkey, read-only for a day. The author is told, and the reason stays. An organisation can require a second person
  with Full access to agree.
- Changing the house rule never opens a conversation that is already private.
- While anything may be private, every turn runs jailed, away from the history volume. On the owner's own computer a
  shell on that machine can still read the disk, and People says so. The editor's terminal is jailed the same way for
  everyone: it runs as `node` with `/history` hidden. A root shell is the host's (`docker exec -u 0 -it <container>
  bash` on that machine, or its orchestrator's terminal). In a jailed turn `/work` is the conversation's own checkout.
  Git's worktree links are the sandbox's to keep (`git worktree prune` and `repair` are refused), and a shared checkout
  linked into a conversation's is put back by itself, at the latest at a land or **Back to main** in Changes.

## Not a way into the workspace

Whatever Share hands out is read-only: a file or folder shared Live is served from `/work/public/` at the sandbox's
public address, and a conversation as an encrypted copy beside it. A Snapshot is an encrypted copy the platform keeps. None lets anyone drive the sandbox.
