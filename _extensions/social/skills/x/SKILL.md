---
name: x
description: Read, reply, post, like, repost, follow, and join Communities on X (Twitter) as the logged-in user, through a real browser. Use whenever the user asks to do something on X/Twitter.
---

# X / Twitter (connected browser)

Home: https://x.com/home  ·  compose: https://x.com/compose/post  ·  profile: https://x.com/<handle>  ·
Communities: https://x.com/i/communities  ·  notifications: https://x.com/notifications

${accounts}

- Read the timeline or a thread: navigate, then `browser_snapshot`.
- Reply: open the post → Reply → `browser_type` → Post.
- New post: go to compose → type → Post.
- A post or reply takes 280 characters, a link counting 23 and an emoji 2; 25,000 only from an account with X Premium,
  whose card has Longer posts on. The approvals queue refuses the owner's yes to one past that.
- Like / repost: click the like or repost control on the post.
- Follow: open the profile and click Follow.
- Join a Community: open Communities, open the one you want, click Join.
- Direct message: https://x.com/i/chat is the inbox; the Message button on a profile opens the chat with that person.

Messages are end-to-end encrypted, and a browser new to them shows "Enter Passcode" (`/i/chat/pin/recovery`) instead
of any chat: the 4 digits the person chose when they set up Chat. Until it is entered no message can be read or
sent from that browser; once it is, X asks again only after a logout. Everything outside Chat works without it.
- Stored, it is the secret `X_CHAT_PASSCODE`: with the first digit's box focused, `mcp__secrets__type_secret` types it
  (`browser`: the account's id).
- After 20 wrong entries X makes the account's encrypted messages unreadable permanently, and waiting gives no entry
  back. A refused passcode is one of the 20.
- "Forgot passcode" can reset it, which loses those messages too, unless it is changed from a phone already in Chat.
${tools}
