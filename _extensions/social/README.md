# social

A data-only extension that adds connection cards for Reddit, X, YouTube, Facebook, Instagram and TikTok, so agents act there as you.

```mermaid
flowchart LR
    ext(["social<br/>six browser cards"]) -->|"Log in"| profile["Browser profile<br/>owner signs in"]
    ext -->|"SKILL.md"| agent["Agent turn"]
    agent -->|"drives"| profile
    profile --> sites["Reddit · X · YouTube<br/>Facebook · Instagram · TikTok"]
```

- Holds no code. The manifest declares six `kind: browser` capabilities, each with a login URL, a home URL and a
  skill, and the facts about its site below. The directory is copied into the sandbox image whole; the browser machinery that acts on the cards is core.
- The signed-in browser profile is the credential, so the cards have no fields. One site can be connected more than
  once, and each skill is rendered with every connected account on one roster (`${accounts}`).
- YouTube signs in at Google, which refuses automated logins, and TikTok puts a puzzle in front of them, so on those
  two the owner signs in by hand in the live window.
- X's messages are end-to-end encrypted: a browser new to them asks for the account's 4-digit chat passcode before any
  message opens. Its skill says so, and that a stored passcode is the secret `X_CHAT_PASSCODE`.
- Automating an account may break the site's terms; each card's hint says so.
- A card with a message limit states it (`channel.messageLimit`), and the approvals inbox counts drafts against it. X's also
  says how X counts, so a post past 280 cannot be approved unless the account's Longer posts switch is on (X Premium).
  Approved posts are published by an agent driving the browser.

## Key files

- [intentic-extension.json](intentic-extension.json) — the six cards: names, hints, login and home URLs.
- [skills/reddit/SKILL.md](skills/reddit/SKILL.md) — reading, posting, commenting and voting on Reddit.
- [skills/x/SKILL.md](skills/x/SKILL.md) — posting, replying and following on X.
- [skills/youtube/SKILL.md](skills/youtube/SKILL.md) — watching, commenting and subscribing on YouTube.
- [skills/facebook/SKILL.md](skills/facebook/SKILL.md) — posting, commenting, reacting and joining groups on Facebook.
- [skills/instagram/SKILL.md](skills/instagram/SKILL.md) — commenting, following and publishing posts on Instagram.
- [skills/tiktok/SKILL.md](skills/tiktok/SKILL.md) — commenting, following and uploading videos on TikTok.
