# Share it

As someone who does not write code, I want "shared" and "published" to mean the same thing everywhere I see them, so that I never mistake copying my work to GitHub for putting it on the internet.

The Public tab on the Sandbox page (`/sandbox/public`, listed under "Added by extensions", from the built-in Preview extension) shows the address anyone with the link opens, with a button to copy it, or says the sandbox has no public address. It lists what is published from the `public/` folder, a refused file with the reason it is not served, and the conversations I shared as pages from the chat's Share dialog, which I can update or take down there. With nothing published it names the folder: create a `public/` folder and put a file in it. In the file tree that folder wears a chip that says "shared" rather than "public". The git act of copying my work to GitHub is called Back up, never Publish.

I also want to send one file, folder or conversation to someone without making the rest public or keeping my laptop on. I press Share on it: on a file chip under an agent's answer, on a file or folder in the file tree's right-click menu, in an open file's toolbar, or, for a conversation, Share chat in the chat bar's menu (and the command palette), Share in a chat row's menu, on an agent's card on the board, or in its page's menu. For a conversation the dialog lists its turns by their prompts, every one ticked, and I untick the ones to leave out, Shift-pressing to untick a run of them; the chat itself never shows a box. Pressed on a chip or in the toolbar, it opens hanging off that button, beside the file; from a menu, in the middle of the screen. I choose who can open it: anyone with the link, anyone with the link and a password, or only the people I invite, who sign in with Google or with a code mailed to them. I choose when it stops working, in 7, 30 or 90 days or never, and 30 is picked for me. If I ask to be emailed when someone opens it, the dialog tells me Intentic then learns the title. I get a link, already copied for me to paste, and it keeps opening while my sandbox and my laptop are off, because Intentic keeps an encrypted copy it cannot read. The copy stays as it was when I shared it: after I change the file, I press Update, and the same link shows the new version. Stop sharing deletes the copy. I find it where I share: opening Share again on the same file, folder or conversation lists what it is shared as already, links and pages in `public/` alike, each with its address to copy again and Stop sharing, which asks once in place before the link stops opening. After a link or a page, "All shared links" takes me to the whole list on the Public tab.

The Public tab lists these first, under "Shared links": who can open each one, when it expires, how many times it was opened and when last, and for an invite link who opened it. Each one says whether it is still being made, live, expired, held after a report, or failed, and a failed one says why. When my sandbox is not connected to Intentic's platform, Share says so, and the chat's Share puts the conversation on a page in `public/` instead. Their names are Share and Shared links, never publish or upload.

## Acceptance criteria

- [ ] The Public tab shows the sandbox's public address with a way to copy it, or says there is none
- [ ] With nothing published, the Public tab names the `public/` folder as the place to put what should be shared
- [ ] A file in `public/` the sandbox refuses to serve is listed as blocked, with why, rather than looking published
- [ ] A conversation shared from the chat is listed on the Public tab, where it can be updated or taken down
- [ ] The workspace tree marks that folder "shared" for the maker audience and "public" for the developer's, with the same warning tone either way
- [ ] Where the developer's Changes panel says Publish or Push, the maker's words say Back up
- [ ] Share is offered on a file chip under an agent's answer, in the file tree's right-click menu for a file or a folder, in an open file's toolbar, and for a conversation in the chat bar's menu, the command palette, a chat row's menu, an agent's card menu and its page's menu
- [ ] Sharing a conversation lists its turns with every one ticked; the link or page holds only the turns left ticked, and the chat shows no boxes outside the dialog
- [ ] The Share dialog lets me choose who can open the link: anyone with it, anyone with it and a password, or only invited people, who sign in with Google or a code mailed to them
- [ ] The dialog lets me choose when the link stops working, 7, 30 or 90 days or never, with 30 days chosen to begin with
- [ ] Being emailed when the link is opened is optional, and the dialog says choosing it tells Intentic the title
- [ ] The dialog ends with a link already on the clipboard and a field to copy it again, which opens while the sandbox and my computer are off
- [ ] Intentic keeps the shared copy encrypted and cannot read it
- [ ] A link shows what I shared as it was then, and Update brings in my later changes under the same link
- [ ] Stop sharing deletes the copy, and the link stops opening for everyone
- [ ] Share on something already shared lists its links and pages, each with its address and a Stop sharing that asks once before it takes the link down
- [ ] The Public tab lists "Shared links" first, each with who can open it, when it expires, how often and when it was last opened, and for an invite link who opened it
- [ ] Each shared link says whether it is being made, live, expired, held or failed, and a failed one says why
- [ ] When the sandbox is not connected to Intentic's platform, Share says so, and the chat's Share for a conversation makes a page in `public/` instead
- [ ] Shared links are named Share and Shared links, never publish or upload
