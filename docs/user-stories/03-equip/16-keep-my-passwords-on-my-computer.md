# Keep my passwords on my own computer

As someone whose agent works on my own computers as well as in the sandbox, I want my personal passwords to stay on my
computer and be saved as I use them, then handed to an agent only for a use I allow. These are the VPN, SSH and sudo, a
router's admin page, the sites I sign in to, and the program that has no browser. Giving the agent hands on my machine
should not mean giving it my passwords, and none of them should sit in a sandbox that runs other people's code all day.

**Passwords** is an app of its own, on my computer: its own tile in the desktop app's rail, under This computer, or on
Intentic OS a tab that a new tab opens. It is the whole password manager. Its list has search, kinds (websites, apps,
terminal, phone, notes), "Agents can use" by sandbox, and Attention (Just saved, Requests, Weak or reused). Each password shows its user, its value behind a Show or Copy that
asks me first, where it works, which agents may use it and how, what it was used for, and its earlier values. A sandbox
has no Passwords of its own: it deals in secrets. Its Secrets view lists what my computers share with it beside every
other secret, with "Open in Passwords", and what its agents asked for and wait on under Needs attention.

Turning it on is one button. Windows asks once for an administrator's approval (Linux asks through pkexec), because the
vault is held by a service under a system account. No program I run, the agent's commands included, can read it. I
unlock with Windows Hello (polkit on Linux), and every yes is checked by the OS, not by a dialog a program could click
through. I get a recovery key once, to keep somewhere safe. There is one way this works, not a normal mode and a
hardened one.

On **Intentic OS** there is nothing to turn on, and nothing to unlock. The system keeps the vault and knows whether the
app on my screen asks or some other program, so what I click there is my yes. What I sign in with is saved, fills itself
the next time I am at the page, and is there for my own sandboxes; another's sandbox still asks. That is **Comfort**. If I
would rather be asked, I pick **Secure** once and choose a passphrase, which I type on a screen no program can read. My
passwords go along in the browser's backup.

Elsewhere it stays out of my way too. Once unlocked, Passwords stays unlocked for 30 days, across restarts, until I press Lock; I
can make that shorter, or "until I lock it". Starting my computer asks me nothing: the first time something needs me
after I sign in, I confirm it is me once, and then see what I asked for. After I say yes to showing, copying or filling
one password, that password does not ask again for 10 minutes.

Then I am asked once to let Intentic remember the passwords I type, source by source:

- **Browsers.** The Intentic extension saves a sign-in when I submit it, and fills it back after my Windows Hello yes.
  Turning this on in a browser is one click on the extension's own page, which shows up by itself while Passwords
  wants it and the browser is not saving yet; the same click can stop the browser's own "Save password?" bubble.
  Passwords says, per browser, whether it saves.
- **Terminals on my computer.** For an ssh, sudo or git prompt nothing answers yet, Passwords' own box asks me once,
  answers the program and keeps it. git's credential helper saves a sign-in that worked.
- **Apps.** Once a program's password is in Passwords, a small "Fill with Intentic" chip on its password field types it
  in after my yes. A program with nothing saved gets no chip, so I am not asked at every sign-in. Nothing reads keys I
  type elsewhere.
- **My phone.** The Intentic Device app is Android's autofill service, paired with my computer once.
- **Sandbox terminals.** A password I type at a hidden prompt in a sandbox terminal is kept on my computer.

Saving is quiet and all or nothing per source: a notice says "Saved github.com · Undo · View", and nothing asks me
to confirm a save. A changed password keeps its old value in its history,
and a failed one is replaced. The passwords my browsers already keep come in with one button per browser: Passwords
finds them ("89 passwords in Brave"), opens the browser's export page, takes in the file it saves and deletes it.
Adding by hand and importing from 1Password, Bitwarden or KeePassXC are there for the rest.

An agent asks by need, not by name: `secrets want --site github.com`, or `type_secret` aimed at a page or window. My
computer finds what fits and asks me, naming the sandbox, the place, the account and what it is for: **Allow once**,
**While I'm here**, **Always** (a copy kept in the sandbox, so it works with my computer off) or **Deny**. If I am not
there, the request waits under Requests. The agent then spends it like any other secret, `{{secret:GITHUB_COM}}` in a
command, without ever seeing it.

## Acceptance criteria

- [ ] Passwords is its own rail app in the desktop app, and only there. This device no longer holds a passwords group. A sandbox's Secrets view lists what a computer shares with it and the requests it waits on, and opens Passwords on the computer
- [ ] Turning it on installs the protected service with one administrator prompt, enrols Windows Hello (polkit on Linux) and shows a recovery key once. There is no per-user or "hardened" mode, and setup on macOS or without administrator rights says why it cannot
- [ ] A value shown, copied, filled or released leaves the vault only after the OS-verified yes of the person at the computer, a sandbox's signed grant under its share's terms, or a paired phone's biometric signature
- [ ] One consent turns on remembering per source (browser, terminal, apps, phone, sandbox), each switchable later. Saving then asks nothing, and shows a notice with Undo
- [ ] An unlock lasts 30 days by default, restarts included, until Lock; Lock forgets it, and keeping it longer asks me. Signing in asks nothing until something needs me, and that request goes on after my one confirmation
- [ ] After a yes to show, copy or fill one password, that password goes again unasked for 10 minutes by default; another password, an earlier value or anything after Lock asks
- [ ] Passwords finds the passwords each browser on the computer keeps, and brings a browser's in with one button through its own export, deleting the exported file
- [ ] A browser whose extension is not saving yet is told so in Passwords, and the extension offers one click that turns saving on
- [ ] A new capture is titled, named (`GITHUB_COM`) and placed (site, program, ssh target) from where it was seen. A changed one keeps its old value in history, a failed one is replaced, a one-time code is never kept, and a never-save place is skipped
- [ ] Captures arriving while locked wait sealed and are taken in at the next unlock
- [ ] An unmatched ssh/sudo/git prompt opens Passwords' type-once box, and git's credential helper stores and answers https sign-ins
- [ ] The browser extension captures sign-ins on submit and fills only entries that serve that site, after a yes
- [ ] A password field in a program on the computer offers "Save/Fill with Intentic", typed through Passwords' own box
- [ ] The Android app saves as the autofill service and fills after the person's biometric, its signature checked against the key pinned at pairing
- [ ] A password typed at a hidden prompt in an editor terminal of the sandbox is kept on the computer that remembers from sandboxes
- [ ] `secrets want` asks the owner's computers by place, and the answer (Allow once / While I'm here / Always / Deny) shares it on those terms. An unanswered request waits under Requests, and nothing about entries that do not match reaches the sandbox
- [ ] Values released into the sandbox are masked in everything the agent reads
- [ ] On Intentic OS it is there from the first start. In Comfort nothing is ever asked: a typed sign-in is saved, a saved one fills itself once somebody is at the page, and the owner's own sandboxes get what they need. A switch per password keeps it from agents. No other program gets a value
- [ ] In Secure the passphrase, typed on the system's own screen, comes before a value is shown, copied or filled, and every sandbox's request waits for the person. The PC's recovery key opens it too
- [ ] The browser's backup on Intentic OS carries the passwords. What comes back is added to what is there, the newer of each kept
- [ ] Two computers' Passwords can be paired with both fingerprints shown on each, and then keep one set of entries through a sandbox that carries only ciphertext
