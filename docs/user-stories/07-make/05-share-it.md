# Share it

As someone who does not write code, I want "shared" and "published" to mean the same thing everywhere I see them, so that I never mistake copying my work to GitHub for putting it on the internet.

There is one Share, and it works the same on everything I can hand over: a file chip under an agent's answer, a file or folder in the file tree's right-click menu, an open file's toolbar, a page an agent drew in the chat (its caption's Share…), a running app, and, for a conversation, Share chat in the chat bar's menu (and the command palette), Share in a chat row's menu, on an agent's card on the board, or in its page's menu. Pressed on a chip, a caption or a toolbar, the dialog opens hanging off that button; from a menu, in the middle of the screen. It is headed with what I am sharing, under the name its readers will see, which I can rename in place.

Then I choose how. **Live** shares it from my sandbox: a file or folder is copied into the `public/` folder, a conversation gets a link my sandbox keeps itself, an app's port gets an outside address. It opens only while my sandbox runs. **Snapshot** keeps an encrypted copy that Intentic cannot read, and it opens while my sandbox and my laptop are off. Snapshot is picked for me where it can be made. An app is shared Live only, and the dialog says why Snapshot is not offered for it. When my sandbox is not connected to Intentic's platform, or the platform keeps no copies, the Snapshot choice says so and Live is picked instead. Something already in `public/` is live as it is.

For a conversation, either way, the dialog asks what to include (the messages alone, or the agent's work too) and lists its turns by their prompts, every one ticked; I untick the ones to leave out, Shift-pressing to untick a run of them, and the chat itself never shows a box. For a Snapshot, and for a conversation shared Live, I also choose who can open it: anyone with the link, anyone with the link and a password, or only the people I invite, who sign in with Google or with a code mailed to them. I choose when it stops working, in 7, 30 or 90 days or never, and 30 is picked for me. If I ask to be emailed when someone opens it, the dialog tells me Intentic then learns the title. Inviting people and the email take a Snapshot, and on a Live conversation both say so instead of being offered. A sandbox with no public address cannot share a conversation Live, and says that too.

I get a link, already copied for me to paste, and the dialog says whether it opens while my sandbox is off. A share is what I shared as it was then: after I change the file, I press Update, and the same link shows the new version. Opening Share again on the same thing lists what it is shared as already, Live and Snapshot alike, each with its address to copy again, Update, and Stop sharing, which asks once in place before the link stops opening. After a share, "Everything shared" takes me to the whole list.

That list is the Shared tab on the Sandbox page (`/sandbox/public`, listed under "Added by extensions", from the built-in Preview extension). It is one list of everything shared, newest first: shared links, what sits in `public/` (an agent's site, a file I put there by hand) and apps with an outside address. Each row says what it is and whether it is Live or a Snapshot; a shared link also says who can open it, when it expires, how many times it was opened and when last, for an invite link who opened it, and whether it is being made, expired, held after a report, or failed, with why. A file in `public/` the sandbox refuses to serve is marked blocked, with the reason. Each row has its link to copy, Update where there is something to take again, Change access for a shared link, and Stop sharing. The list ends with the address `public/` is served at, or says the sandbox has none. In the file tree that folder wears a chip that says "shared" rather than "public". The git act of copying my work to GitHub is called Back up, never Publish.

## Acceptance criteria

- [ ] One Share dialog opens from a file chip under an agent's answer, the file tree's right-click menu for a file or a folder, an open file's toolbar, a chat page's caption, a running app, and for a conversation the chat bar's menu, the command palette, a chat row's menu, an agent's card menu and its page's menu
- [ ] The dialog asks how: Live from this sandbox (works only while it runs) or Snapshot (works while it is off), with Snapshot picked where it can be made
- [ ] An app is shared Live only, and the dialog says why there is no Snapshot
- [ ] When the sandbox cannot make a snapshot, the Snapshot choice says why and Live is picked; nothing pressed for a snapshot turns into a Live share by itself
- [ ] Sharing a file or folder Live copies it into `public/`; a conversation shared Live is a link this sandbox keeps and serves itself; an app shared Live gets its port's outside address
- [ ] Sharing a conversation lists its turns with every one ticked; the link holds only the turns left ticked, and the chat shows no boxes outside the dialog
- [ ] A Snapshot lets me choose who can open it: anyone with the link, anyone with it and a password, or only invited people, who sign in with Google or a code mailed to them; a conversation shared Live offers the first two, and says inviting people takes a Snapshot
- [ ] A Snapshot and a conversation shared Live let me choose when the link stops working, 7, 30 or 90 days or never, with 30 days chosen to begin with
- [ ] Being emailed when a snapshot is opened is optional, and the dialog says choosing it tells Intentic the title
- [ ] A conversation shared Live as a page before 1.470.0 still opens at the address I sent, is listed with the other links, and stops when I stop it
- [ ] The dialog ends with a link already on the clipboard and a field to copy it again, and says whether it opens while the sandbox is off
- [ ] Intentic keeps a snapshot's copy encrypted and cannot read it
- [ ] A share shows what I shared as it was then, and Update brings in my later changes under the same link
- [ ] Share on something already shared lists its Live and Snapshot shares, each with its address, Update where it has one, and a Stop sharing that asks once before it takes the link down
- [ ] The Shared tab is one list of everything shared: shared links, what is in `public/` and apps with an outside address, each saying whether it is Live or a Snapshot
- [ ] A shared link in the list says who can open it, when it expires, how often and when it was last opened, for an invite link who opened it, and whether it is being made, live, expired, held or failed, with why
- [ ] A file in `public/` the sandbox refuses to serve is listed as blocked, with why, rather than looking shared
- [ ] Each row of the list offers its link to copy and Stop sharing; Update where there is something to take again; Change access for a shared link
- [ ] The Shared tab shows the address `public/` is served at with a way to copy it, or says there is none
- [ ] The workspace tree marks that folder "shared" for the maker audience and "public" for the developer's, with the same warning tone either way
- [ ] Where the developer's Changes panel says Publish or Push, the maker's words say Back up
- [ ] Shares are named Share, Live, Snapshot and Shared, never publish or upload
