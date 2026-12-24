# Go back

As someone who does not write code, I want to undo a change from the panel that lists it, so that a wrong turn costs one press and no vocabulary.

A change I asked for made the homepage worse. In the project's History panel I open its row, which lists the files that changed, and press Undo. The panel says what will happen in plain words and asks once. After I confirm, that change is out of my files, its row says it was undone, and everything done since is still there. When files went missing and no one change is to blame, Restore points at the foot of the panel puts them all back to an earlier moment.

## Acceptance criteria

- [ ] Every History row offers Undo, which asks for confirmation in plain words before doing anything
- [ ] After confirming, that change is out of the project's files, and later changes stay
- [ ] The undone row stays in the panel, struck through and marked, with a row for the undo above it
- [ ] Restore points lists the moments the files were kept at, and putting them back changes no git branch and none of the sandbox's secrets
