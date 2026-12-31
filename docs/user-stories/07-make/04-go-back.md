# Go back

As someone who does not write code, I want to undo a change from the panel that lists it, so that a wrong turn costs one press and no vocabulary.

A change I asked for made the homepage worse. In the project's History panel I open its row, which lists the files that changed, and press Undo. The panel says what will happen in plain words and asks once. After I confirm, that change is out of my files, its row says it was undone, and everything done since is still there. When the change is what one conversation just made, I do not need the panel: its card on the board, and its own page, have Undo changes, which names what goes before it goes, and the same card puts it back if I was wrong. When files went missing and no one change is to blame, Restore points at the foot of the panel puts them all back to an earlier moment.

## Acceptance criteria

- [ ] Every History row offers Undo, which asks for confirmation in plain words before doing anything
- [ ] After confirming, that change is out of the project's files, and later changes stay
- [ ] The undone row stays in the panel, struck through and marked, with a row for the undo above it
- [ ] Restore points lists the moments the files were kept at, and putting them back changes no git branch and none of the sandbox's secrets
- [ ] A conversation whose work is in the project offers Undo changes on its card and its page, for its latest update or for all of them, and says nothing was undone when later work is in the way
- [ ] After that undo the card says who undid it and offers the press that puts the work back, and the conversation's next turn goes on without it
