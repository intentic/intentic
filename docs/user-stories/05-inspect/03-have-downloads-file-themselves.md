# Have downloads file themselves

As someone who downloads bills, results, pictures and manuals all week, I want each file to end up in the folder it belongs in, so that my folders stay in order without my doing, and my agents find things where they should be.

Once a few files lie in **Downloads**, it offers to file them. **Try it** fetches a small model that runs on the sandbox and shows how many of my own files would go where, moving none. If I have a model connected I can try with that one and download nothing. **Turn on** has files that arrive go to their folder from then on. What the model is not sure of stays in Downloads with a "Move to…" on it, and what it cannot place just stays.

Downloads still lists everything that arrived and says where it is. I press the folder to change it, and the next file of that kind from that site follows. Under **Filing** I say in a line what a folder is for, which my agents read too.

## Acceptance criteria

- [ ] Downloads offers filing once five files lie there; "Not now" ends the offer for good
- [ ] The try-out moves nothing, and says how many files go to which folder, how many are suggested and how many stay
- [ ] A file the model is sure of goes to its folder as it arrives, and Downloads says which folder
- [ ] A file I have already seen in Downloads never moves without my press
- [ ] "Move to…" moves a file in one press, and any other folder is two presses away
- [ ] Moving a file, in Downloads or in the file tree, teaches where the next one from that site goes, says so, and can be forgotten
- [ ] An installer, a file a contact sent, and a file for a public folder are never moved by themselves
- [ ] A folder that is backed up to a Git remote only gets suggestions until I say files go in
- [ ] It is a job on the Jobs page: any model there that decides or writes can do it, the sandbox's own is asked first, and the next only where one does not answer
- [ ] **Filing** names the models it runs on, in order, and leads to the job
- [ ] Where I had placed my jobs before this one came, "Try it" and "Turn on" put it on its suggested level, and the Jobs page shows it there
- [ ] With only the sandbox's own model on the job, nothing about a file goes to a provider unless I press "Write the missing ones" or "Suggest folders"
- [ ] While the sandbox's own model is being downloaded, files stay in Downloads and no other model is asked
- [ ] When the model cannot answer in time, the download is in Downloads as before
- [ ] On Intentic OS, files downloaded in Intentic Browser are filed too, and its list shows where they went and opens them there
