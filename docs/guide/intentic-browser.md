# Use Intentic Browser

Use the browser built into the desktop app and Intentic OS to keep websites, workspaces and apps together, with local history and site-by-site agent access.

![One address bar opens websites, sandboxes and apps into the same strip of tabs.](intentic-browser/tabs.svg)

On Intentic OS it is the whole screen.

Press **+** to open a website, sandbox or app. Drag a tab out to make a window, or onto another tab to put two or three pages side by side. See [two accounts on one site](browser-accounts.md).

Tabs and history (**Ctrl+H**) stay on this computer. **Ctrl+D** pins a tab. Private windows keep no history or sign-ins and allow no agents.

An unseen website tab sleeps after an hour, or sooner when memory runs short, only if it can return as it was. Pinned, private and agent tabs stay awake, as does anything unsaved or playing.

## Read, download and control a site

**Reading view** draws an article as a document without the site's code. Links followed from it send no cookies. The document and your place in it survive a restart.

The **translate** sign puts a page into your language without sending its text anywhere. Mozilla's files, about 25 MB a language, are fetched once.

Use a download's **Send to…** button to copy it into a connected sandbox. Sites receive only files you choose for them.

Ads, trackers and cookie notices are blocked by default. The shield changes this for one site or everywhere. The padlock holds the site's camera, microphone, location, notification and clipboard permissions.

## Let an agent use a site

![A sandbox agent reaches a website only through your site permission. Pause stops all agents and Activity records their actions.](intentic-browser/agents.svg)

Connect a sandbox with the address bar's robot. Choose **Off**, **Read**, or **Read and act** for each site. Agents work in tabs of their own without taking your keyboard or changing the page in front of you. Private windows and Intentic's own pages are closed to them.

Payments, passwords, deletion and moving a sign-in still ask for your yes. **Pause** stops every agent; **Activity** lists what they did. Disconnecting the sandbox closes this route.

For your existing Chrome or Edge instead, use [Your browser](your-browser.md).

## Good to know

- On Linux and Intentic OS, Chromium fetches Cisco's H.264 decoder and Google's Widevine. Protected video plays on restart after Widevine arrives, sometimes at lower resolution. H.265 and interlaced or 10-bit H.264 do not play.
