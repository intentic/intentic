# Find a file, and send it where it is needed

As someone with a few sandboxes, a PC and people I work with, I want to find a file wherever it is and send it on in one step, so that I never save it, change windows and upload it again.

Everything that arrives in my sandbox is behind one **Downloads** button, in Files and in the browser's toolbar: what the browser downloaded, what I sent from elsewhere, and what a contact sent me. A press opens it. The files themselves are in the `downloads/` folder and stay there until I delete them, or [go to the folder they belong in](03-have-downloads-file-themselves.md).

**Send to…** is on every file: in the file tree, an open file, a file chip under an agent's answer, Downloads, a message, and the files of a connected computer. It lists my sandboxes, then my contacts, then "Make a link". It says how far along a file is, then links to where it went.

On a connected computer's page in Devices, **Files** shows its folders, finds a file by name and shows it to me before I send it. The paperclip in a chat and in a message offers the same files, and so does quick open after `%`.

## Acceptance criteria

- [ ] A file downloaded in the sandbox's browser is in Downloads by itself, with where it came from, and a press opens it
- [ ] Downloads also lists files sent here from another sandbox or from a connected computer, and files a contact sent in a message
- [ ] Nothing in Downloads is deleted unless I delete it, and a second file of the same name keeps both
- [ ] Send to… lists my sandboxes, then my contacts, then Make a link, and finds one by its name
- [ ] A file of up to 10 GB reaches another of my sandboxes, or a contact as a message, and goes on if I close the page
- [ ] While it goes I see how much is there and can stop it; once there, "Open there" leads to it; when it fails, it says why
- [ ] A sandbox too old to take files says it needs an update instead of failing half way
- [ ] A connected computer's page has Files: its folders, a search by name over the whole computer, and a preview
- [ ] The paperclip in a chat and in a message can attach a file from a connected computer
- [ ] Only a person with Full access sees a connected computer's files; an agent never gets them this way
- [ ] Files has an Upload button on a desktop as well as on a phone
