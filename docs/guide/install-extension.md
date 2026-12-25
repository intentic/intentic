# Install an extension

Add screens, connection cards, agent tools or background jobs to a sandbox, as one package with one switch.

1. Open **Sandbox**, **Extensions**.
2. On **Browse**, pick one. For a repository that is not listed, press **Add**, then **Extension from git**, and paste
   its address.
3. Read what it asks for. There is one line for each power.
4. Install it. It is fixed to one commit.

It now shows under **Installed**. Its switch turns off everything it added. **Remove…** also deletes its settings and
stored keys.

| A listing says | It means |
| --- | --- |
| Listed | It passed an automated scan and an agent's audit. No person read it |
| Verified | A person read the code at that exact commit |
| Blocked | Known to be harmful or broken |

## Good to know

- An extension is not isolated. Its screens run inside the app and its backend runs beside your sandbox. Install it
  only if you trust its author.
- With **Update automatically** on, a new version that asks for nothing new installs by itself. One that asks for more
  waits for you.
- **Revert to** brings back the previous version.
- A blocked extension is switched off unless you turned **Switch off if flagged** off.
- Only an owner or a maintainer can install. Full access makes someone a maintainer.
