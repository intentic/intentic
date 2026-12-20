# Arrive without code

As someone who does not write code, I want a sandbox that handles the code to talk to me in plain words, so that I am never asked to understand a branch, a commit or a diff to get something made.

My sandbox runs hands-off (Sandbox ▸ Overview, **How it runs**: Intentic does). The words on every button are plain ones (Accept, Throw away, Go back, History), and the file tree, when I open it, leaves lockfiles, configuration and dot files out with a line saying how many it left out. Nothing about my files changed. Nobody on the sandbox picks their own words: switching it to hands-on gives everyone git's words again.

## Acceptance criteria

- [ ] On a hands-off sandbox an agent card offers Accept and Throw away where a hands-on one offers Land now and Discard
- [ ] On a hands-off sandbox the file tree hides technical files and says how many it hid, and pressing that line shows them
- [ ] Switching the sandbox to hands-on restores git's words for everyone on it, without a reload
- [ ] Settings ▸ Appearance offers no choice of words
