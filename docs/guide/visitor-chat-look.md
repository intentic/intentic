# Match the chat to your site

The chat on your site is dark or light as your page is, and uses your page's font. Set the rest in your site's stylesheet.

```css
intentic-visitor-chat {
    --visitor-chat-accent: #b4532a;
    --visitor-chat-card: #fffaf3;
    --visitor-chat-ink: #2b211c;
    --visitor-chat-scene: url("/evening.jpg");
    --visitor-chat-mark: url("/logo.svg");
}
```

Set only what you want to change. Each name starts with `--visitor-chat-`:

| Name | What it colours |
| --- | --- |
| `accent`, `on-accent` | Visitors' messages, links and marks, and the words on them |
| `action`, `action-shadow` | The bubble and the send button, a gradient too |
| `card`, `raised`, `well` | The panel, what stands on it, and the field |
| `line`, `line-strong` | Borders |
| `ink`, `muted`, `subtle` | Text, from strongest to faintest |
| `danger` | What went wrong |
| `shadow` | The shadow under the panel |
| `scene` | A picture behind the header, or `none` |
| `mark` | Your logo in the header |
| `ridges` | A picture along the bottom of the field |
| `font`, `mono` | The typefaces |

A page that changes between dark and light can give each its own values.
