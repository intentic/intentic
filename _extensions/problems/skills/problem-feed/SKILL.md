---
name: problem-feed
description: What is wrong right now with a service the owner runs, as that service reports it. Use when asked whether it is healthy or what is broken, or when a problem in the Inbox came from it.
---

# Problem feed (connected as `${id}`)

The sandbox reads `$PROBLEM_FEED_URL` every minute. Its open problems are in the `problems` source of the `inbox`
tools: `findings` lists them and `brief` gives one in full. Read them there, since the key stays with the sandbox.

A problem leaves the list when the service stops reporting it. Nothing here marks one as fixed.

## What the address answers

```json
{
    "problems": [
        { "id": "capacity", "severity": "danger", "title": "Out of machines", "detail": "50 of 50 are in use.", "since": "2026-12-28T09:00:00Z" }
    ]
}
```

`id` and `title` are required. `severity` is `danger`, `warning`, or `info` for what can wait, which is listed and not counted. A new `since` on the same `id` is a new occurrence.
The key goes as `Authorization: Bearer <key>`.
