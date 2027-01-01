// Legal docs for /privacy, /terms, /acceptable-use, /dpa and /subprocessors. LEGAL_VERSION is the clickwrap version
// accepted at sign-in; bump it on any material change. Every specific below is read from the implementation, so a code
// change can make a sentence here false; not yet lawyer-reviewed for the hosted lane.

import {
    LEGAL_CONTACT_EMAIL,
    LEGAL_ENTITY_ADDRESS,
    LEGAL_ENTITY_COUNTRY,
    LEGAL_ENTITY_NAME,
    LEGAL_ENTITY_TAX_ID,
    LEGAL_VERSION,
    PLATFORM_HOSTING_LOCATION,
} from "@intentic/constants";
export { LEGAL_CONTACT_EMAIL, LEGAL_VERSION };

export interface LegalTable {
    columns: string[];
    rows: string[][];
}

export interface LegalSection {
    heading: string;
    paragraphs: string[];
    list?: string[];
    table?: LegalTable;
}

export interface LegalDoc {
    title: string;
    intro: string;
    sections: LegalSection[];
}

// Assembles the operator's identity from whatever is filled in. EU e-commerce law wants name, address and registration
// number; a blank one is dropped, not shown empty.
const operatorIdentity = (): string => {
    const parts = [`${LEGAL_ENTITY_NAME}, a sole trader established in ${LEGAL_ENTITY_COUNTRY}`];
    if (LEGAL_ENTITY_ADDRESS !== ``) {
        parts.push(`registered at ${LEGAL_ENTITY_ADDRESS}`);
    }
    if (LEGAL_ENTITY_TAX_ID !== ``) {
        parts.push(`tax identification number ${LEGAL_ENTITY_TAX_ID}`);
    }
    return `${parts.join(`, `)} ("we", "us"). Contact: ${LEGAL_CONTACT_EMAIL}.`;
};

export const privacyDoc: LegalDoc = {
    title: "Privacy Policy",
    intro: `Effective ${LEGAL_VERSION}. This policy explains what personal data the intentic platform processes, why, where it goes, and what rights you have.`,
    sections: [
        {
            heading: "Who we are",
            paragraphs: [
                `The intentic platform (intentic.dev and the workspace app at app.intentic.dev) is operated by ${operatorIdentity()}`,
                "We act in two different roles, and the difference matters. For your account, your billing and the records of which sandboxes exist, we are the data controller and this policy governs. For the contents of a sandbox we host for you, we are a processor acting on your instructions: that relationship is governed by our Data Processing Agreement, which forms part of these documents.",
            ],
        },
        {
            heading: "What we collect about you",
            paragraphs: ["The platform itself stores your identity, where your sandboxes are, and what you have paid for:"],
            list: [
                "Account data: your name, email address and avatar, received from Google when you sign in with Google, or the email address you give us when you sign in with a code we email you, plus the version of these documents you accepted and when.",
                "Sign-in codes: when you sign in by email, the six-digit code we send you, stored only as a hash and valid for 10 minutes, and counts of recent code requests for each address (kept under a hash of the address) and each IP address, which limit how many codes anyone can request or try.",
                "Session data: a session token, and the IP address and browser user agent of each sign-in, kept to keep accounts secure. Expired sessions are deleted automatically.",
                "Sandbox records: sandbox names, their public addresses, any domain of your own you add to one, with the TLS certificate we obtain for it and its private key, and the connection tokens used to reach them. Tokens and private keys are stored encrypted.",
                "Where your sandboxes run: a sandbox registered with the platform checks in about once an hour so that its address keeps working, saying which copy of it is running, which version of our software it runs, the name of the computer it runs on, and that computer's operating system and container engine. We keep the latest check-in with the sandbox record and use its time to show whether the sandbox is online and to count how many sandboxes are in use. We use the version to count how many sandboxes still run each release, kept as daily totals that name no sandbox, so we know when support for an old release can end and whose sandbox to remind to update first.",
                "Setup and maintenance reports: when setting up a sandbox on your own computer fails, the ic program sends us the step that failed and its error text, which we keep with the sandbox record so we can see what broke and fix it. Computers set up with ic also report the outcome of their maintenance checks, with the computer's name, its operating system and the version of our software running there. Before any of this leaves your computer, your home folder, your user name, the computer's name inside the text, email addresses, network addresses and anything that looks like a credential are replaced.",
                "Problem reports: when something goes wrong in a sandbox connected to the platform (an agent's turn fails, finished work cannot be landed, or the sandbox itself goes down), the sandbox tells us within a minute, so that we can fix it without you having to write in. A report holds the failure's code, when it happened and how often, whether a later turn of yours went well, the sandbox's version, and the model provider and agent program it ran on, by our own names for them. A failure that has no code is sent with its error message in which every word outside a fixed list of common technical words is replaced with an asterisk. A report never holds your prompts, an agent's answers, file names, paths, addresses or any other content of your workspace. We keep it with your account. The owner can switch these reports off for a sandbox under Sandbox, Privacy shield, which also discards any not yet sent.",
                "Your first steps: when a model was first connected to a sandbox, when a person first sent a message in it and when an agent's turn for a person first finished, as three times the sandbox adds to its hourly check-in. We use them, with the times your account and your sandbox were created, to see at which step new people get stuck.",
                "Run-out signals: a keyed fingerprint of an AI subscription your sandboxes share and when it reached its limit, as described under Sandboxes you run yourself.",
                "Hosted sandbox requests: the network address and the domain of your email address each time you create a hosted sandbox, kept 30 days, to limit how many free machines one source can create.",
                "Hosted machine records: for a sandbox we host, the machine and volume identifiers at our infrastructure provider and the region it runs in.",
                "Teammate emails: addresses you enter when sharing a sandbox, stored so the invitee's account can find it. Invitations never accepted are deleted after 90 days.",
                "Hosted plan records: your subscription status and billing period from Stripe. Hosted usage: the awake minutes of your hosted sandbox each calendar month, so the free plan's limit can be enforced; kept 13 months so you can query a limit you were told you hit.",
                "Past free-trial usage: until 21 December 2026 we offered a free model trial, and counted the model messages you used on it each day. Those counts are deleted 13 months after the day they are for.",
            ],
        },
        {
            heading: "What we do not collect",
            paragraphs: [
                "We run no advertising and no ad or cross-site tracking, on the website or in the app, and we sell no data to anyone. The only cookie is the strictly necessary session cookie that keeps you signed in. We count visits to the website without storing anything in your browser, and we run product analytics in the workspace app and the desktop app, and count which parts of the product each sandbox uses: the next section says exactly what each captures, and who is asked first.",
                "A sandbox reports very little to us, and never your code, your files or your prompts. One you run on your own machine sends the hourly check-in and the reports listed above and, if several of your sandboxes use the same AI subscription, a note when that subscription reaches its limit. It reports how Windows programs did only if you switch that on (see Reports of what works). Any sandbox connected to the platform, hosted or your own, also sends a daily usage summary unless its owner has switched product analytics off for it: counts of which parts of the product it used, keyed only by names we define, as the next section sets out. And it sends the problem reports described above unless its owner has switched those off. Nothing the platform sells is priced on anything a sandbox reports. Beyond those counts and reports, what the analytics below sees is the workspace interface in your browser, and the next section is explicit about that.",
                "We never receive your payment card details. Stripe collects them directly and we see only a customer reference, the subscription status and the billing period.",
            ],
        },
        {
            heading: "Product analytics",
            paragraphs: [
                "The workspace app at app.intentic.dev and the desktop app carry product analytics, run for us by PostHog. We use it to see how the product is used and where people get stuck; it is not used for advertising, not shared, and not sold.",
                "Whether it starts depends on where your browser is. If its time zone is in the European Economic Area, the United Kingdom or Switzerland, or cannot be read, the workspace app asks you first and records nothing until you allow it. Anywhere else it is on unless you switch it off, except in a browser that sends Global Privacy Control or Do Not Track, which counts as switched off until you switch it on yourself. Either way the switch is under Settings, Data, and turning it off there stops the analytics code and sends nothing further from that browser. The setting is kept per browser, so each browser you use it in is switched off separately, and you can turn it back on in the same place. The desktop app follows the same rule by your computer's time zone: where the workspace app would ask first, the desktop app sends nothing of its own until you have answered in its workspace window, and anywhere it sends nothing once you have switched it off there.",
                "The owner of a sandbox can also switch product analytics off for that sandbox. While such a sandbox is open, nothing is recorded or sent about anyone's visit to it, whatever each person's own setting says, and nothing is sent while the app is still finding out whether a sandbox has switched it off.",
                "While it is on, in the browser workspace it records the pages you open, clicks and other interactions with the interface, a handful of milestone events our own code sends (an account created, a sandbox connected, a hosted sandbox created, an installer downloaded, a message sent, the first agent turn that finished, a setup that failed, a command run from the command palette, a keyboard shortcut or a menu), the campaign tags in the address you arrived at (the utm_ parameters, such as the site or campaign that sent you), errors in the app's own code, and a session replay: a reconstruction of the interface as you used it, with your workspace left out. Every piece of text on the screen is replaced with asterisks unless it is wording written into the app itself, such as a button label, a menu or a heading, or a number standing on its own, such as a count, a percentage, a size or a duration. Where the app's wording is a sentence around a value, the sentence is kept and the value is judged by the same rule, so “3 files changed” is kept whole and “Delete report.pdf?” keeps only “Delete”. One thing keeps more: when setting up a sandbox on your own machine fails, the error your machine reports is kept as written, in the replay and in the failed-setup event, with every email address, path, web address, host name and identifier in it replaced with asterisks. File names, code, diffs, conversation, terminal output, commands and the names and addresses the interface shows for your sandbox are therefore not in the replay. The code editor and its diff view, terminals, images and embedded pages are blanked out completely, everything you type into a field is masked, and the address of the page is reduced to the name of its route, so a file's path is not recorded there. The replay does not record network requests, console output or canvas drawing. What it keeps is the layout, where you click and scroll, the app's own wording and those numbers. Once you are signed in, these events carry your account identifier, so what happened can be tied back to the account it happened in. They do not carry your email address or your name.",
                "The click and page events are filtered the same way. The address of a page is reduced to the name of its route, so a file view is recorded as /workspace/:path* and never with the path, and the same goes for the page you came from. Where that part of the address is a name the app itself gives a page, a built-in settings section or the page of one of our own extensions such as Approvals, the name is kept, so we can tell which parts of the product are used; a page of an extension you wrote or installed yourself is recorded only as an extension page. Of an element you click, the text and labels are kept by the same rule as the replay's text, so a button label is kept and a file name is replaced with asterisks. Page titles are masked in the same way. An error report says what kind of error it was, where in the app's own code it happened, which version of the app that was and the route you were on. Its message often quotes what failed, so everything in it is replaced with asterisks except the app's own wording and a fixed list of words browsers build such messages from; of code that is not the app's, such as an extension you wrote or installed, a report says only that it was involved. A click also records which part of the screen it was in, by the app's own name for that part (the sidebar, the page, the chat, the side panel, a dialog, a menu and the like), and a click on a sidebar tile records which page the tile opens, by the app's own name for it; a tile for a page of an extension you wrote or installed yourself is recorded only as an extension's. A command you run records the app's own name for the command and whether it came from the command palette, a keyboard shortcut or a menu: a command an extension you wrote or installed adds is recorded only as an extension's, and one that opens a project or a page of yours records only what kind of command it is, not the project's or the page's name.",
                "It keeps an identifier for the browser tab you are working in, in that tab's session storage rather than in a cookie: closing the tab ends it, and on its own it does not identify you when you come back (once you sign in, the account identifier above does). Requests reach PostHog through app.intentic.dev's own address, which removes our cookies from them; PostHog receives your network address with each one and may derive an approximate location from it. Because the address is ours, a content blocker that only knows PostHog's own address does not stop them: the switch under Settings, Data does, and so does Global Privacy Control.",
                "The desktop app reports far less, and by design: named events about launching, installing, updating and setting up a sandbox, and about the app or its engine crashing, stalling or restarting, each carrying which step, the outcome, how long it took, the app version, the operating system and the container engine, under an identifier that is random per installation and is never linked to your account. A crash or a failed step also carries its error message, with your home folder (and, for a failed step, account names, web addresses and setup codes) taken out first. These events go to PostHog directly rather than through app.intentic.dev, so PostHog receives your computer's network address with them. They carry no folder path, no sandbox name, no setup code, no credential and no line of the output on the app's screen.",
                `Where the app asks you first, our legal basis is your consent (Art. 6(1)(a)), which you can withdraw at any time under Settings, Data. Everywhere else it is our legitimate interest in improving the product and seeing where people get stuck (Art. 6(1)(f)), which also covers keeping the identifiers described above in your browser and app, and you can object at any time in the same place. Either way, switching it off stops further recording but does not undo what was recorded before. To have that deleted too, write to ${LEGAL_CONTACT_EMAIL}.`,
                "The website intentic.dev counts the pages it shows and the presses on its links into the app, through the same PostHog project. It stores nothing in your browser: no cookie, no local or session storage, and it loads no PostHog code. Our own server at intentic.dev turns each visit into an identifier that changes every day, a hash of a secret, the date, your network address and your browser's name, so that one browser's visits in a day count once; neither your address nor that hash can be turned back into you without the secret, the address is not sent on, and PostHog receives only the country Cloudflare reports for it. Where you came from (campaign tags in the address, or the site that linked to us) is added to the site's links so that the app can record it with a sign-up. A browser that sends Global Privacy Control or Do Not Track is not counted at all. Our legal basis is our legitimate interest in knowing which pages and channels bring people to the product (Art. 6(1)(f)).",
                "A sandbox connected to the platform, hosted or your own, sends us one usage summary a day, so we can see which parts of the product are used, including what agents and the sandbox itself use, which no browser shows. It is a set of counts for one calendar day (UTC), keyed only by names we define: agent turns, by the agent program and the model provider that ran them, how they ended, whether a person, a program, an agent or the sandbox itself started them, and which of our own extensions ran them, if one did; calls to each of our own extensions, per kind of request it declares, and which of them are switched on; loads of each skill that ships with intentic or with our own extensions; automation runs, by kind of trigger and how they ended, and how many automations are switched on; items in the Approvals queue that were filed, approved, rejected, carried out or failed, or are still waiting, by kind (a post or an action); decisions on hook sets and on automation runs held for approval; and how many connections of each kind the sandbox has. An extension, skill or automation that you or anyone else wrote, installed or named is counted only in one total for its kind, never by its name, and the summary holds no text, file, path, address or account. The platform forwards it to PostHog as one event per sandbox and day, under an identifier it derives from the sandbox's record with a secret key, which is not your account identifier; it adds whether we host the sandbox, its version and whether its owner is one of our own team's accounts, and asks PostHog to create no person profile and derive no location from it. Switching product analytics off for the sandbox, as described above, stops it: nothing is sent for a day on which it was switched off, even for part of that day, and a sandbox that is not connected to the platform sends nothing. Because the summary is tied to a sandbox, and on our side a sandbox to its owner, we treat it as personal data. Our legal basis is our legitimate interest in knowing which parts of the product are used, so we know what to improve and what to drop (Art. 6(1)(f)), and the owner objects to it with that switch. We also send PostHog one set of totals a day about the platform as a whole: how many accounts were active, were created and exist, and how many sandboxes checked in, with no account or sandbox in it.",
            ],
        },
        {
            heading: "Sandboxes you run yourself",
            paragraphs: [
                "When your sandbox runs on your own machine or your own server, your code, files, credentials and everything your agent produces are stored there and nowhere else. The platform stores the address and the token needed to reach it, the check-in and reports described under What we collect about you, and nothing of what is inside.",
                "Reaching it from a browser is a different matter, and we want to be precise about it. When you open a sandbox at its intentic address (sandbox-….sbx.intentic.dev), or at a domain of your own you added to it, the traffic between your browser and the sandbox passes through our ingress: a relay we run at Fly.io, currently on one machine in the United States (Ashburn, Virginia) and one in the European Union (Frankfurt, Germany). Your browser reaches whichever of the two the network finds nearest, and so does your sandbox's tunnel; when they differ, the first forwards the request to the second, so a request can pass through both. Each leg is encrypted, from your browser to the ingress and from the ingress down the tunnel your sandbox opened to it, but the ingress decrypts the traffic in order to route it. So what you view and type in the workspace, including files, prompts and the agent's replies, passes through a server we operate in readable form while it is in transit. The ingress stores none of it: its only disk holds TLS certificates and their private keys, its own and those of the domains people add to their sandboxes, and it logs only tunnel events (which sandbox, the name and network address of the machine it runs on, and when a tunnel opened or closed), never the address or content of a request. For this traffic we act as your processor, under the Data Processing Agreement.",
                "Sharing run-outs between your own sandboxes. When an AI subscription one of your sandboxes uses reaches its limit, the sandbox tells the platform, so that your other sandboxes signed in to the same subscription stop sending work to it until it resets. The subscription is named only by a fingerprint: a keyed hash of the provider's own identifiers for the account (for Google's Gemini, the account's email address and project), under a key that is unique to your intentic account. The same subscription used by two different people therefore gets two unrelated fingerprints, and the platform answers each of your sandboxes only with your own sandboxes' signals. We store the fingerprint, which limit ran out, when, and when it resets, for at most eight days. No credential, usage reading or prompt is sent.",
                "Google Workspace. If you connect Google Workspace in a sandbox, the sandbox keeps the refresh token Google issued. Whenever the sandbox needs a fresh access token (each lasts about an hour), it passes that refresh token through the platform, which holds the app credentials Google requires for the exchange. The platform does not store the token.",
                "You can avoid the relay entirely. A sandbox opened on the machine it runs on, through its local address, is reached directly. And the platform, ingress included, is open source and can be run on your own servers, in which case none of this traffic reaches us.",
            ],
        },
        {
            heading: "The desktop app and computers you link",
            paragraphs: [
                "To suggest folders to open and to tell which AI subscriptions you are already signed in to, the desktop app reads, on your own computer, the settings and recent-session files of the AI coding tools it knows (such as Claude Code, Codex, Gemini and opencode) and the recent-projects lists of your code editors. It does this locally and keeps no copy of any token. Nothing it reads leaves your computer, except the names of the tools it found (for example \"claude, codex\"), which it passes to the workspace app when it opens it.",
                "A computer you link to a sandbox lets that sandbox's agent work on it within the switches you set on its card. File access is confined to the folders you allow, and even inside them some places are refused unless you name them there yourself: SSH and GnuPG keys, cloud and container credentials, saved logins, browser profiles, the system keychain, and intentic's own folder, which holds the link's tokens. Reading the clipboard tells the agent only how much text it holds, never the text. Anything your agent reads on the computer travels to your sandbox, through our ingress if you reach the sandbox at its intentic address, which stores none of it.",
                "When you ask your sandbox to look for API keys on your linked computers (under Sandbox, Models), it reads a fixed list of AI tools' credential files on each of them (Codex, opencode, Gemini, Hermes and OpenClaw) and offers the plain API keys it finds; it shows you only the last few characters of each. It never copies a subscription sign-in from them, since those are bound to the computer that holds them.",
            ],
        },
        {
            heading: "Reports of what works",
            paragraphs: [
                "Intentic OS can check a PC's hardware with you, in System settings or with ic os check. Your answers stay on the PC unless you choose to share them. It then shows you the whole report, and sends exactly that once you confirm. A report holds the PC's maker and model, the version of Intentic OS, the numbers that say what kind of device each part is, the driver each one uses, and your yes, no or skip for what you tried, such as the sound or the camera. It holds no account, no name and no serial number: a PC that finds one of its own serial numbers in its model name offers no report.",
                "We store a report with the time it arrived, and nothing that says which PC or person it came from. To limit how many one source can send, we count reports per network address for an hour, under a hash of that address which is not stored with any report. Our website shows counts for each PC model: how many reports there are, when the last one came, and how many said yes or no to each question. Because a report says nothing about whose it is, we cannot find yours afterwards to correct or delete it.",
                "The Windows apps extension can report how the programs in its catalog did. This is off unless it is switched on in the extension's settings. The sandbox then sends, for each catalog program it installs or runs, which program it is, how it was run and on what kind of graphics, the version of Wine, whether it worked, and your thumbs up or down. A program you added yourself is never in it. The sandbox signs these reports so that it counts once; we keep a hash of its signing key with them, and not the key, its name or its address. Every sandbox with the extension can see how many sandboxes a program works on.",
            ],
        },
        {
            heading: "The browser extension",
            paragraphs: [
                "The intentic browser extension lets a sandbox you have paired work in your own browser. It talks to that sandbox and to nothing else, and it contains no analytics, no telemetry and no third-party code. When the sandbox is reached at its intentic address, that traffic passes through our ingress like any other traffic to the sandbox (see Sandboxes you run yourself), which stores none of it; otherwise we receive nothing from it. It can be paired only from the workspace app at app.intentic.dev, or by pasting a pairing code into it.",
                "It keeps these in your browser, and they never leave it except as described below: the address of the sandbox you paired and the token that reaches it, which of your sites you allowed it on and whether each is read-only, whether you have paused it, which of its optional features you switched on, and a local log of the last 200 actions it took so you can see what it did.",
            ],
            list: [
                "What it reads: the URL, title and content of pages on the sites you explicitly allow, one site at a time, granted in the extension and revocable in your browser's own settings. Depending on the page, that content can include names and other identifiers, messages, health or financial information, or location. It cannot see the URL or title of any tab on a site you did not allow. Allowed page content is sent to your sandbox, where your agent works on it, and onward to whichever AI model you configured under your agreement with that provider.",
                "What it records: a local rolling log of the last 200 actions the agent took, including the site element it acted on. Text typed into a page is represented by its length rather than its contents. The log stays in your browser and is shown in the popup.",
                "What it never reports to your agent: the contents of password fields (even after a site's show-password button turns one into plain text), one-time codes, and card numbers and their security codes.",
                "Sign-ins you hand over: the extension can copy one site's session cookies to your own sandbox, so a job can continue after you close the browser. It copies exactly the cookies your browser sends to that site, never those of other sites that share the end of its address. It happens only when you confirm it on the page, only while that switch is on, and the cookies go to your sandbox over an encrypted connection (through our ingress if you reach the sandbox at its intentic address, which stores none of them). In the sandbox they are kept in the profile of its own browser, which the agent's browser tools use to stay signed in; they are not put into the agent's conversation.",
                "Passwords, if you switch them on: the extension offers to save the passwords you type into sites to the password store on your computer, through the intentic keyring program, and fills them back in. For this it asks your browser for access to every site, separately from the sites your agent may use. Passwords go to that program only; a sandbox gets one only when you approve its release on your computer.",
                "Scripts, if you switch them on: your agent can write a small script for a site you allowed, and the extension shows you its code, its sites and the hosts it may reach; only your click installs it. Your browser then runs it on those sites, and it can reach only the hosts it named.",
                "How to stop it: pause it in the extension, revoke a site there or in your browser, revoke the whole pairing from the sandbox's card, or uninstall the extension. Uninstalling removes everything above from your browser.",
            ],
        },
        {
            heading: "The Android app",
            paragraphs: [
                "The intentic app for Android shows your sandboxes on your phone. It talks to them the way your browser does: at a sandbox's intentic address the traffic passes through our ingress, which stores none of it (see Sandboxes you run yourself). Some of its screens are pages of app.intentic.dev, and what Product analytics says about the workspace app applies to them. The rest of the app carries no analytics and sends no crash reports.",
                "On your phone the app keeps your sign-ins, encrypted under a key that Android's keystore holds, and a copy of your board, the conversations you opened and your drafts, so that it opens without waiting for the network. Signing out deletes them. If your phone backs up its apps, that copy is part of the backup, and the sign-ins in it cannot be opened on another phone.",
                "Notifications from your sandboxes reach the phone through Google's Firebase Cloud Messaging. For that we store the token Google gives the app and which sandbox it is for. The message Google carries holds no notification text: it tells the app which sandbox to ask and which page to open, and the app fetches the words from your sandbox itself.",
                "When you report a message from its menu, the message, the reason you picked and your account's email address are sent to us by email, so that we can look into it. This is the one case in which the app sends us part of a conversation, and it happens only when you press Report.",
                "Connecting the phone to a sandbox, so that its agent can use the phone, is a separate step. Until you take it, an agent can read nothing on your phone. After it:",
            ],
            list: [
                "Screen: the agent sees it only while you share it. Android asks you each time, and sharing ends when you stop it, when you pause the agent, when the connection closes, or after 15 minutes in which the agent looked at nothing. What is on the screen then can include other apps' content.",
                "Files: only the folders you pick, in Android's own folder picker.",
                "Notifications: only if you give the app Android's notification access. The agent can then read recent notifications from all your apps, which can include messages and one-time codes.",
                "Apps: the list of apps that can be opened, so that the agent can open one.",
                "Clipboard: the agent can put text on it and cannot read it.",
                "Passwords, if you choose the app as your phone's autofill service: a sign-in you save is encrypted on the phone for the computer of yours that keeps your passwords, and one you fill is encrypted there for the phone. We cannot read either, and they are not given to the agent.",
                "Where it goes: what the agent reads on the phone travels to your sandbox and from there to the AI model you configured, under your agreement with that provider.",
                "What it records: a log on the phone of what the agent did, which the app shows you.",
                "How to stop it: pause the agent from the notification or the Quick Settings tile, take an access back in Android's settings, disconnect the phone, or uninstall the app.",
            ],
        },
        {
            heading: "Sandboxes we host for you",
            paragraphs: [
                "If you take the free hosted sandbox, we create a virtual machine and a disk for it at Fly.io and we pay for them. Everything you then put in that workspace: repositories, files, environment variables, credentials you choose to store there, and everything the agent writes, sits on that disk, which is infrastructure we arranged rather than infrastructure you own. This is the one part of the service where your working content is in our sphere, and it is why the Data Processing Agreement exists.",
                "We do not read it. The command path runs from your browser to the sandbox's own daemon, and the platform holds power over the machine (create it, stop it, start it, update it, destroy it). It also has two narrow ways in, which we state because they exist. To update a hosted sandbox safely, the platform runs a fixed set of checks inside the machine through our infrastructure provider's API: it asks the sandbox's own health service whether it is ready, and runs the update planner that ships with the new version over the sandbox's state records to confirm the update can apply. And when you open a hosted sandbox while signed in to the platform (with a code we emailed you, or with Google), the platform can vouch for your email address to that sandbox with a short-lived signed statement, which the sandbox accepts as your sign-in. Neither reads your workspace content back to us. The infrastructure credentials behind the first could run other commands, and the key behind the second could vouch for anyone; only the operator holds them, and we do not use them to look inside. We will not use either to satisfy an abuse complaint: a complaint is answered by stopping or destroying the machine. The product analytics described under Product analytics see the interface in your own browser, and from the machine only its daily usage counts, which name nothing of yours. They mask your workspace's text out of the session replay and out of the click and page events, and blank the editor and terminals in the replay, so a file's name or path does not reach us through them.",
                "Two honest limits on that. Fly.io, as the operator of the physical infrastructure, necessarily has the access any infrastructure provider has to the memory and disks of the machines it runs; our agreement with them restricts what they may do with it. And a sandbox reachable from the internet is reachable by whatever you expose from it: what you publish from your workspace is published by you.",
            ],
        },
        {
            heading: "Where a hosted sandbox lives",
            paragraphs: [
                "If you provision a hosted sandbox from the European Economic Area, the United Kingdom or Switzerland, the machine and its disk are created in the European Union (Stockholm) and your workspace content stays there. Everyone else's is created in the United States (Ashburn, Virginia). The region is decided when the machine is created, from the country of that request, and it is recorded on the machine; the country itself is not stored.",
                ...(PLATFORM_HOSTING_LOCATION === ``
                    ? []
                    : [`The rest of the platform, the account database and the API, runs on servers in ${PLATFORM_HOSTING_LOCATION}.`]),
            ],
        },
        {
            heading: "AI models and your prompts",
            paragraphs: [
                "With your own subscription or API key, your prompts, workspace files and command output go from your sandbox directly to your model provider (Anthropic, or whichever you configure) under your agreement with them. That traffic does not pass through the platform, and we neither see nor store it.",
                "The desktop app's Repair assistant is the exception. When you ask it for help, your messages and the diagnostics it gathers on your computer to answer them (which sandboxes exist and their state, recent lines of a sandbox's log, setup transcripts and the output of ic doctor, with your home folder and anything shaped like an API key or bearer token taken out) pass through the platform to Google's Gemini models. We store a daily count of Repair turns, not their content.",
            ],
        },
        {
            heading: "Who else processes your data",
            paragraphs: [
                "We use a small number of providers to run the service, listed with what each one does, where it processes data and under what safeguard, on our sub-processors page. We keep that page current and announce changes there before they apply.",
                "Your own model provider is not among them: you contract with them directly, and they process your data under your agreement, not ours.",
            ],
        },
        {
            heading: "Legal bases",
            paragraphs: ["Under the GDPR we rely on:"],
            list: [
                "Performance of our contract with you (Art. 6(1)(b)) for account data, sandbox records, hosted machines, hosted usage and the hosted plan.",
                "Your consent (Art. 6(1)(a)) for the reports of what works that you choose to share.",
                "Our legitimate interest (Art. 6(1)(f)) in keeping accounts and infrastructure secure, for session and sign-in security data, for acting on abuse reports, and for the hosted standing we keep after an account is deleted.",
                "Our legitimate interest (Art. 6(1)(f)) in improving the product for the product analytics above and each sandbox's daily usage summary, which you can object to at any time by switching them off under Settings, Data, or, for a sandbox's summary, with that sandbox's product analytics switch.",
                "Our legitimate interest (Art. 6(1)(f)) in running and fixing the service, for sandbox check-ins, the times of your first steps, setup and maintenance reports, problem reports, run-out signals and hosted sandbox requests. You can object to problem reports at any time by switching them off for the sandbox.",
                "Compliance with a legal obligation (Art. 6(1)(c)) for tax and accounting records of payments.",
            ],
        },
        {
            heading: "International transfers",
            paragraphs: [
                "Some of our providers are established in the United States. Where personal data reaches them, transfers are covered by the EU–US Data Privacy Framework where the provider is certified, and otherwise by the European Commission's Standard Contractual Clauses under that provider's data processing agreement. The sub-processors page states which applies to each.",
                "For hosted sandbox content stored on disk, the region rule above is what limits the transfer: European users' stored workspace content is not transferred out of the EU by us. Traffic between a browser and any sandbox, hosted or your own, passes through our ingress, as described under Sandboxes you run yourself. A European browser and sandbox are normally served by its Frankfurt machine, but the network, not we, picks the nearest machine, and a request is forwarded to the Ashburn machine whenever that is the one holding the sandbox's tunnel, so that traffic can leave the EU while in transit. That transfer is covered by the Standard Contractual Clauses in our agreement with Fly.io.",
            ],
        },
        {
            heading: "How long we keep things",
            paragraphs: ["A daily sweep enforces these windows automatically:"],
            list: [
                "Sessions and sign-in verifications, sign-in codes included: deleted when they expire.",
                "Counts of sign-in codes sent to an address: deleted once the hour they count has passed.",
                "Unaccepted sandbox invitations: deleted after 90 days.",
                "Hosted usage records: 13 months.",
                "Run-out signals: eight days.",
                "Problem reports: 13 months after the problem was last seen, or until you delete your account.",
                "Reports of what works, from Intentic OS and the Windows apps extension: 12 months. Counts of them per network address: deleted once the hour they count has passed.",
                "Hosted sandbox requests (network address and email domain): 30 days.",
                "A sandbox's latest check-in, the times of your first steps in it and its setup report: with the sandbox record, until you delete the sandbox or your account.",
                "Analytics events and session replays: held by PostHog under the retention of our plan with them, and nowhere else. Ask and we delete yours before that.",
                "Account, sandbox and hosted plan records: until you delete your account. When you do, we also delete your customer record at Stripe, with the payment method saved there; the invoices already issued stay with Stripe for the payment records below.",
                "Hosted standing after you delete your account: a one-way keyed hash of your Google account identifier and one of a canonical form of your email address (lowercased, without a +tag, and for Gmail without dots), kept with your hosted standing (whether hosted sandboxes were suspended for you, the abuse watch's strike count, and the free hosted hours you used this calendar month) so that deleting an account and signing in again does not reset them. We keep it under our legitimate interest in preventing abuse of the free hosted plan (Art. 6(1)(f)): the suspension and strike count for 12 months after the latest of them, the used hours until the end of that month.",
                "Messages you report to us from the Android app: in our mailbox until we have dealt with the report, at most 12 months.",
                "Payment records: as long as tax law requires us to keep them, currently five years from the end of the accounting year in Poland.",
                "A hosted sandbox's disk: destroyed with the machine, immediately, when you delete the sandbox or your account (if our infrastructure provider does not answer at that moment, we retry every minute until it does), and, for a machine whose owner is not on the hosted plan, when it has gone unopened for the period published in the app, which we warn you about by email first. Our infrastructure provider's automatic daily snapshots of that disk are not destroyed with it, they expire on their own retention schedule, currently five days, so erasure completes within that window rather than instantly. We hold no other copy.",
            ],
        },
        {
            heading: "Your rights",
            paragraphs: [
                "You can access, correct, export and erase your data at any time: Settings offers self-service export and account deletion, and deletion applies immediately. Two things hold it back until someone else acts, so that deleting your account cannot strand other people: while an organisation holds a sandbox your account owns, an admin of that organisation must release it first, and while you are the only admin of an organisation other people still belong to, you must make one of them an admin first. What outlives it is listed under How long we keep things: the payment records tax law requires, analytics PostHog holds until its retention ends, and the hosted standing. You also have the rights to restriction, objection and portability under the GDPR.",
                `You can complain to the Polish supervisory authority (UODO, uodo.gov.pl) or to the authority where you live. For anything else, write to ${LEGAL_CONTACT_EMAIL} and we will answer within 30 days.`,
            ],
        },
        {
            heading: "Security incidents",
            paragraphs: [
                "If a breach affects your personal data, we will notify the supervisory authority within 72 hours where the GDPR requires it, and tell you directly and without undue delay where the breach is likely to result in a high risk to you.",
            ],
        },
        {
            heading: "Changes",
            paragraphs: [
                "We will update this policy as the service changes and move the effective date above. Material changes are announced in the app before they apply.",
            ],
        },
    ],
};

export const termsDoc: LegalDoc = {
    title: "Terms of Service",
    intro: `Effective ${LEGAL_VERSION}. These terms govern your use of the intentic platform. By signing in you agree to them.`,
    sections: [
        {
            heading: "Who you are contracting with",
            paragraphs: [
                `The intentic platform is operated by ${operatorIdentity()}`,
                "The intentic software is open source under the MIT license in its entirety, the platform included. These terms cover the hosted service we operate. What you run yourself is yours, under that license, and nothing here restricts it.",
            ],
        },
        {
            heading: "What the service is",
            paragraphs: ["Three things, with different rules attached to each:"],
            list: [
                "The connection layer: accounts, and the link between your browser and sandboxes you run on your own infrastructure. Free.",
                "Hosted sandboxes: one virtual machine per account that we create and pay for at our infrastructure provider. Free, and subject to the section below.",
                "The hosted plan: a paid monthly subscription that makes your hosted sandbox always on and never removed for going unused.",
            ],
        },
        {
            heading: "Your account",
            paragraphs: [
                "You sign in with Google or with a code we email to your address, and must be legally able to enter this agreement. A free hosted sandbox needs a Google account linked to yours, or a Gmail address you confirmed with a code. If you are using the service for an organisation, you confirm you are authorised to bind it. You are responsible for everything done under your account and for keeping access to it secure. One person per account.",
            ],
        },
        {
            heading: "Sandboxes we host",
            paragraphs: [
                "You may have one hosted sandbox per account. We create it at Fly.io on a machine of the size published in the app, with a disk of the published size, and we pay the bill. It stops on its own after a period of inactivity and starts again when you return.",
                "Without the hosted plan it also has a limit of running time each calendar month, of the number of hours published in the app. Only time the machine is actually running counts against it; while it is asleep, nothing does. When the limit is used up we will not start the machine again until the next month begins, and we will say so rather than failing quietly. We never stop a machine that is already running to enforce this. The hosted plan removes the limit entirely.",
                "Four things about it you should plan around, because they are not incidental limitations but the terms on which it is free:",
            ],
            list: [
                "There is no availability commitment. It is provided on a best-effort basis, it will sometimes be unavailable, and we owe you no service level, credit or refund for that.",
                "We run no backup service. Our infrastructure provider takes automatic daily snapshots of the disk and keeps them for a few days, but that is their disaster-recovery mechanism rather than a feature of ours: we offer no way to browse or restore one, and we will not restore one on request. Do not plan around it.",
                "Your own copy is the one that counts. Turn on desktop sync and the workspace mirrors continuously to a folder on your own computer, or keep your work in a git remote: the workspace is where work happens, not where it is kept.",
                "It does not wait for you indefinitely. Without the hosted plan, a machine you have not opened for the period published in the app is destroyed along with its disk, after we email you a warning first. Opening it stops that. A machine on the hosted plan is not destroyed for going unused.",
                "It is not for production. Do not run anything on it that other people depend on, and do not store the only copy of anything on it.",
            ],
        },
        {
            heading: "What we may do to a hosted sandbox",
            paragraphs: [
                "We can create, stop, start and destroy the machine. We cannot read what is on it, and we will not build ourselves a way to.",
                "We may stop or destroy a hosted machine: at your request; when you delete the sandbox or your account; immediately and without notice if it breaches our Acceptable Use Policy or if leaving it running would expose us or others to harm or legal liability; after telling you first, if we discontinue the hosted offering or if a machine whose owner is not on the hosted plan has gone unopened for the period published in the app. We may also decline to start a machine whose free monthly running-time limit is used up, until that limit resets.",
                "Because we cannot inspect the machine, stopping or destroying it is the whole of our response to an abuse report: we cannot investigate what is inside, and we will not pretend to. Where we destroy a machine and the circumstances allow it, we will give you a chance to retrieve your data first; where they do not, we will not.",
            ],
        },
        {
            heading: "Your content and your responsibility",
            paragraphs: [
                "Everything you build stays yours. We claim no rights over your code, your data or what your agent produces, beyond the permission we need to operate the machine that holds it: storing it, moving it between our provider's systems, and restoring it after a restart.",
                "You are responsible for what is in your workspace and what leaves it: that you have the right to it, that it is lawful, and that publishing it or connecting it to third-party services complies with those services' terms. You are equally responsible for costs your work incurs in your own accounts, which we neither control nor cover.",
            ],
        },
        {
            heading: "Agents act with your authority",
            paragraphs: [
                "The product runs an autonomous AI agent that writes files, executes commands and reaches the network on your instruction. Treat everything it does as done by you, because as between us that is exactly what it is.",
                "AI output can be wrong, insecure or destructive, and an agent given credentials can act on real systems and spend real money. Review what it does before letting it touch anything you care about. We are not responsible for its output, for the actions you allow it to take, for what it deletes, or for what it costs you at your own providers.",
                "If your agent causes harm to someone else: traffic from a machine we host, a service it disrupts, data it exposes, that is your responsibility, and the indemnity below applies to it.",
            ],
        },
        {
            heading: "Acceptable use",
            paragraphs: [
                "Our Acceptable Use Policy forms part of these terms, and it is the document that matters most for hosted sandboxes: a machine we pay for, reachable from the internet, running code we cannot see. Breaching it is grounds for immediate suspension or destruction of the machine and termination of your account.",
            ],
        },
        {
            heading: "The hosted plan and payment",
            paragraphs: [
                "The hosted plan is billed monthly in advance through Stripe, renews automatically until cancelled, and is stated exclusive of any VAT that applies to you. You can cancel at any time in Settings; cancellation applies at the end of the period you have paid for, and the plan continues until then. If a payment fails, the plan pauses while Stripe retries: the free plan's limit and removal rules apply to your hosted sandbox until it resumes.",
                                "If you are a consumer in the EU, you have 14 days to withdraw from the subscription. By starting to use the plan within that period you ask us to begin immediately and accept that you will owe a proportionate amount for what you used before withdrawing.",
            ],
        },
        {
            heading: "Extensions and the registry",
            paragraphs: [
                "The registry lists extensions published by third parties. We curate what is admitted and delist what does not belong, but we do not write, audit or warrant other people's code, and installing it runs it with your agent's authority. Judge it as you would any dependency. Extensions are licensed by their publishers, not by us.",
                `If something on the platform is unlawful, tell us at ${LEGAL_CONTACT_EMAIL} with enough detail to find it and to understand why. We will act on it, tell you what we did, and tell the affected user unless the law forbids it.`,
            ],
        },
        {
            heading: "Suspension and termination",
            paragraphs: [
                "You can stop using the service and delete your account at any time in Settings, which deletes your data immediately and destroys any hosted machine with it, once no organisation still depends on the account (the Privacy Policy says when one does). A suspension of hosted sandboxes, and the free hosted hours used this month, stay with your Google account and your email address for the period the Privacy Policy states, so deleting the account and signing in again does not lift or reset them.",
                "We may suspend or terminate an account that breaches these terms or the Acceptable Use Policy: with notice where it is reasonable to give it, and without where the breach is serious or ongoing. We may also discontinue the free parts of the service, giving reasonable notice first. If we terminate for reasons other than your breach and you had paid for a membership, we refund the unused portion.",
            ],
        },
        {
            heading: "No warranties",
            paragraphs: [
                'The service is provided "as is" and "as available", without warranties of any kind, express or implied, including fitness for a particular purpose and non-infringement. It is under active development: features change and break. We do not warrant that it will be uninterrupted, secure or error-free, nor that the agent will produce correct or safe results.',
            ],
        },
        {
            heading: "Liability",
            paragraphs: [
                "For the parts of the service provided free of charge: the connection layer and hosted sandboxes, our liability is excluded to the maximum extent the law permits.",
                "For the paid hosted plan, our total liability for all claims in any 12-month period is limited to what you paid us in that period. We are not liable in any case for indirect or consequential loss, lost profits, lost or corrupted data on infrastructure we do not control, or costs you incur at your own providers.",
                "Nothing here excludes liability that cannot be excluded by law: intentional harm, personal injury, and, if you are a consumer, your statutory rights.",
            ],
        },
        {
            heading: "Indemnity",
            paragraphs: [
                "If someone brings a claim against us because of what you did with the service: your content, your agent's actions, traffic from a machine we host for you, or your breach of these terms or the Acceptable Use Policy, you will defend us against it and cover the resulting costs, damages and legal fees. We will tell you promptly about any such claim and let you control the defence of it.",
                "This clause does not apply to consumers to the extent Polish law does not permit it.",
            ],
        },
        {
            heading: "Changes, law and disputes",
            paragraphs: [
                "We may update these terms. Material changes are announced in the app, apply from the stated effective date, and are re-accepted at sign-in; continued use after that date means acceptance. If you do not accept a change, stop using the service and delete your account.",
                "These terms are governed by Polish law, and the courts of Poland have jurisdiction: except that if you are a consumer, you keep the protection of the mandatory law of your country of residence and may bring proceedings where you live. EU consumers may also use the European Commission's online dispute resolution platform (ec.europa.eu/consumers/odr).",
                `Contact: ${LEGAL_CONTACT_EMAIL}.`,
            ],
        },
    ],
};

export const acceptableUseDoc: LegalDoc = {
    title: "Acceptable Use Policy",
    intro: `Effective ${LEGAL_VERSION}. This policy applies to everything you do with the intentic platform, and above all to a sandbox we host for you. It forms part of the Terms of Service.`,
    sections: [
        {
            heading: "Why this exists",
            paragraphs: [
                "A hosted sandbox is a machine we pay for, reachable from the internet, running code we deliberately cannot see, driven by an agent that acts on its own. That arrangement only survives if the rules for using it are clear and the consequences are quick. This document is both.",
                "It applies to you, to anyone you share a sandbox with, and to your agent. An agent acting outside these rules is you acting outside them.",
            ],
        },
        {
            heading: "Do not use the platform to",
            paragraphs: ["The prohibitions, in the order they are most likely to come up:"],
            list: [
                "Mine cryptocurrency, farm tokens or run any workload whose purpose is to convert our compute into value. This is the abuse a free machine attracts most, and it is grounds for immediate destruction with no warning.",
                "Attack, scan, probe, flood or otherwise interfere with any system: ours, another user's, or anyone else's on the internet.",
                "Send spam or bulk unsolicited messages, or run automation that violates another service's terms of use.",
                "Host or distribute malware, ransomware, exploit kits, phishing pages, or infrastructure for fraud.",
                "Store or transmit material that is unlawful where you are or where the machine runs, and in particular child sexual abuse material, which we report to the authorities.",
                "Infringe intellectual property or misappropriate someone else's confidential information.",
                "Circumvent limits: the per-account hosted machine limit or any other quota, whether by extra accounts, automation or otherwise.",
                "Resell the hosted sandbox, or provide it to third parties as your own service.",
                "Deploy production services or anything other people depend on. The hosted box is a workspace, not a hosting product, and it is sized and operated accordingly.",
            ],
        },
        {
            heading: "Fair use of a machine we pay for",
            paragraphs: [
                "The hosted sandbox is sized for one person's development work and priced at nothing. Use it that way: interactive work, builds, tests, agents doing your work. Sustained saturation of CPU, disk or network that is not doing your work is not fair use, whether it is deliberate or a runaway process you have not noticed.",
                "If usage patterns make the free offer unsustainable, we will change the offer publicly rather than quietly throttle individuals.",
            ],
        },
        {
            heading: "Credentials in a hosted workspace",
            paragraphs: [
                "You may put credentials in your workspace, most real work needs them. Understand the trade: they sit on a disk at our infrastructure provider, that provider snapshots the disk daily and keeps those snapshots for a few days, and an agent with access to a credential can use it. So a secret you delete from the workspace today still exists in a snapshot for a short while afterwards. Prefer scoped, short-lived credentials, rotate rather than delete when one leaks, and never put in a hosted workspace a credential whose compromise you could not survive.",
            ],
        },
        {
            heading: "How we enforce this",
            paragraphs: [
                "We cannot look inside your machine, so our response to a credible report or a clear signal from our infrastructure provider is to act on the machine itself: stop it, or destroy it.",
                "For anything that is causing active harm: an attack in progress, mining, illegal content reported to us with evidence, we act immediately and tell you afterwards. For anything else, we tell you first and give you a reasonable chance to fix it. Repeated or deliberate breaches end the account.",
                "We do not consider a stopped or destroyed machine a punishment to be appealed at length, but if we got it wrong, say so and we will look again.",
            ],
        },
        {
            heading: "Reporting abuse",
            paragraphs: [
                `Report anything on the platform that breaks these rules to ${LEGAL_CONTACT_EMAIL}. Include what you saw, where, and why it is a problem, and if you are reporting unlawful content, enough for us to find it and to satisfy ourselves that it is what you say it is.`,
                "We acknowledge reports, act on them, and tell the reporter what we did. Where we act against a user's content or machine, we tell that user what happened and why, unless the law forbids it.",
            ],
        },
    ],
};

export const dpaDoc: LegalDoc = {
    title: "Data Processing Agreement",
    intro: `Effective ${LEGAL_VERSION}. This agreement applies when we process personal data on your behalf: when you use a sandbox we host, and when the traffic to any sandbox, including one you run yourself, passes through our ingress. It is concluded between you (the controller) and us (the processor) as part of the Terms of Service, and satisfies Article 28 of the GDPR. No signature is needed; accepting the Terms concludes it.`,
    sections: [
        {
            heading: "When this applies",
            paragraphs: [
                "It applies to personal data that ends up inside a sandbox we host for you: in repositories, files, databases or logs in that workspace, where you decide what is there and why.",
                "It also applies to the traffic between a browser and any sandbox, hosted or one you run on your own infrastructure, that is opened through its intentic address. That traffic passes through our ingress, which decrypts it in memory to route it to the right sandbox and stores none of it. For a sandbox you run yourself, this transmission is the whole of our processing: its stored contents never reach us.",
                "It does not apply to your account, hosted plan or sandbox records: for those we decide the purposes ourselves and act as controller, governed by the Privacy Policy. It does not apply to a sandbox you run yourself and reach without our ingress (on its own machine, or through a platform and ingress you run yourself), because then nothing of it reaches us.",
            ],
        },
        {
            heading: "The processing, in the terms Article 28 asks for",
            paragraphs: [],
            table: {
                columns: ["Item", "What it is here"],
                rows: [
                    [
                        "Subject matter",
                        "Hosting a development workspace on a virtual machine and disk we provide; relaying browser traffic to any sandbox through our ingress",
                    ],
                    [
                        "Duration",
                        "For as long as the hosted sandbox exists, or for as long as the sandbox is reachable through its intentic address; it ends when you delete the sandbox or your account",
                    ],
                    [
                        "Nature and purpose",
                        "Storage, and the operations needed to run a machine: creating, stopping, starting, updating, restoring and destroying it, including the fixed health and update checks the Privacy Policy describes. For traffic through the ingress: transmission only, decrypted in memory to route it, never stored or logged",
                    ],
                    ["Type of personal data", "Whatever you place in the workspace: we neither select nor inspect it, so you determine it entirely"],
                    ["Categories of data subjects", "Determined by you; typically your own users, customers, employees or test data"],
                    ["Our role", "Processor, acting only on your instructions"],
                ],
            },
        },
        {
            heading: "What we undertake",
            paragraphs: ["As your processor we will:"],
            list: [
                "Process the data only on your documented instructions. Your instructions are: run the machine as the service describes. Creating, starting, stopping, restoring and destroying it are those instructions carried out. We will tell you if we believe an instruction breaches data protection law.",
                "Not access the contents of your workspace. The platform's only ways into a running machine are the fixed health and update checks and the signed sign-in statement the Privacy Policy describes; we will not use them, or build any other way in, to look inside: including to respond to an abuse report, which we answer by stopping or destroying the machine instead.",
                "Bind everyone with any access to our systems to confidentiality.",
                "Keep the security measures described below, and not weaken them for the duration of this agreement.",
                "Use only the sub-processors listed on our sub-processors page, tell you before adding or replacing one, and give you a chance to object: your remedy if you object is to stop using the hosted sandbox and delete it.",
                "Help you respond to data subject requests. Since we cannot read the workspace, that help is practical rather than substantive: we cannot find, export or erase an individual's data inside your machine, and you must do that yourself with the access you have.",
                "Help you with security, breach notification and impact assessments under Articles 32 to 36, so far as our role allows, and tell you without undue delay if we learn of a breach affecting data we process for you.",
                "Delete the data at the end: destroying the sandbox destroys the machine and its disk immediately. Our infrastructure provider's automatic snapshots of that disk then expire on their own schedule, currently five days, which is when erasure is complete. We keep no copy of our own and run no backup service.",
                "Give you the information you need to demonstrate compliance with Article 28, and accept an audit: in practice, answering your questions and passing on what our infrastructure provider publishes, since we cannot audit the inside of your own machine.",
            ],
        },
        {
            heading: "What you undertake",
            paragraphs: [
                "You decide what goes into the workspace, and you are the controller for it. You confirm that you have a lawful basis for the personal data you put there, that you have given the notices your own data subjects are owed, and that your instructions to us comply with data protection law.",
                "Given that we run no backup service and cannot see inside, you are responsible for your own copies: desktop sync mirrors the workspace to your own computer if you want one, for your own retention decisions inside the workspace, and for judging whether a free, best-effort hosted machine is an appropriate place for the data you are considering putting on it. Special category data under Article 9 is your call to make and your risk to carry.",
            ],
        },
        {
            heading: "Security measures",
            paragraphs: ["The technical and organisational measures we maintain (GDPR Art. 32):"],
            list: [
                "Each hosted sandbox is a separate machine, with its own disk, in its own private network at our infrastructure provider. Two users' sandboxes never share a machine, a disk or a network.",
                "The machine is reachable only through a tunnel provisioned for that sandbox; nothing on it is exposed by us to the public internet by default.",
                "Traffic between your browser and your sandbox is encrypted in transit on each leg: browser to ingress, and ingress down the tunnel the sandbox opened. The ingress decrypts it only in memory, to route it; it writes none of it to disk (its only disk holds its own TLS certificate) and logs no request's address or content. It currently runs in the United States (Ashburn) and the European Union (Frankfurt), and a request can pass through both.",
                "Access to a sandbox is bound at first connection to the identity that created it: a Google account, or an email address we confirmed by mailing it a code. Connection tokens are stored encrypted in our database.",
                "The platform has no general path into a running machine: it runs only fixed health and update checks there, through our infrastructure provider's API, and the credentials that allow this are held by the operator alone.",
                "Access to our own production systems is limited to the operator, over authenticated channels.",
                "Deletion is immediate: destroying the sandbox destroys the machine and the disk together. The only residue is our provider's automatic disk snapshots, which we neither read nor restore and which expire on their retention schedule.",
                "Disks at our infrastructure provider are encrypted at rest by that provider.",
            ],
        },
        {
            heading: "Sub-processors and transfers",
            paragraphs: [
                "The current list, with what each does and where, is on our sub-processors page. The one that matters here is Fly.io, which provides the machine and disk of a hosted sandbox and runs our ingress.",
                "Where you provision a hosted sandbox from the EEA, the UK or Switzerland, the machine and disk are created in the European Union and its stored contents are not transferred out of the EU by us. Traffic through the ingress is the exception: the ingress currently runs in the United States, so traffic to any sandbox opened through its intentic address leaves the EU in transit. Where a transfer to a provider outside the EEA occurs, it is covered by the EU–US Data Privacy Framework or by Standard Contractual Clauses under that provider's data processing agreement.",
            ],
        },
        {
            heading: "Liability and precedence",
            paragraphs: [
                "The liability provisions of the Terms of Service apply to this agreement. In case of conflict between this agreement and the Terms on the processing of personal data, this agreement prevails. It is governed by Polish law.",
                `If you need this agreement as a signed document, or your organisation requires its own form, write to ${LEGAL_CONTACT_EMAIL}.`,
            ],
        },
    ],
};

export const subprocessorsDoc: LegalDoc = {
    title: "Sub-processors",
    intro: `Effective ${LEGAL_VERSION}. The providers we use to run the intentic platform, what each one does, and where it processes data. We announce changes here before they apply.`,
    sections: [
        {
            heading: "The list",
            paragraphs: [],
            table: {
                columns: ["Provider", "What it does", "Where", "Transfer safeguard"],
                rows: [
                    [
                        "Fly.io, Inc. (US)",
                        "Runs the virtual machine and disk of a sandbox we host, and our ingress: the relay that carries browser traffic to every sandbox opened through its intentic address, hosted or self-run, and decrypts it in memory to route it",
                        "Hosted sandboxes: European Union (Stockholm) for users in the EEA, UK and Switzerland, United States (Ashburn) for everyone else. Ingress: United States (Ashburn) and European Union (Frankfurt)",
                        "Standard Contractual Clauses",
                    ],
                    [
                        "Cloudflare, Inc. (US)",
                        "Website delivery and DNS, including the names sandboxes are reached at. Sandbox traffic goes through our own ingress instead, except for a sandbox still connected through an older Cloudflare tunnel",
                        "Global edge network",
                        "Data Privacy Framework and Standard Contractual Clauses",
                    ],
                    [
                        "Google Ireland Ltd / Google LLC",
                        "Sign-in with Google, the fonts the website loads, the Gemini models that serve the desktop app's Repair assistant, and Firebase Cloud Messaging, which wakes the intentic apps on Android with a message that carries no notification text",
                        "European Union and United States",
                        "Data Privacy Framework",
                    ],
                    [
                        "Resend (Plus Five Five, Inc., US)",
                        "Sends the platform's email: sign-in codes, sandbox invitations, messages you report to us and notices about a hosted sandbox. It receives the recipient's address and the message",
                        "United States",
                        "Standard Contractual Clauses",
                    ],
                    [
                        "PostHog, Inc. (US)",
                        "Visit counts for the website, with no identifier stored in the browser, and product analytics for the workspace app and the desktop app: usage events under your account identifier (never your email address or name) with page addresses reduced to routes and your workspace's text masked, errors in the app's own code with their messages masked, session replay of the interface with the editor, terminals and images blanked and everything you type masked out, the desktop app's own events under a random install identifier, each sandbox's daily usage counts, which our platform forwards under an identifier keyed to the sandbox, and the platform's own daily totals of accounts and sandboxes. It receives the network address of the browser or computer that sends them",
                        "United States (PostHog Cloud US)",
                        "Standard Contractual Clauses",
                    ],
                    [
                        "Apple Inc. (US)",
                        "Delivers notifications to the intentic app on an iPhone or iPad: it receives the notification's title and text and the device's push token",
                        "United States",
                        "Data Privacy Framework",
                    ],
                    [
                        "Stripe Payments Europe Ltd (IE)",
                        "Hosted plan payments and invoicing",
                        "European Union and United States",
                        "Data Privacy Framework and Standard Contractual Clauses",
                    ],
                ],
            },
        },
        {
            heading: "Not on this list, deliberately",
            paragraphs: [
                "Your own model provider, Anthropic, or whoever you configure with your own key, is not our sub-processor. Your sandbox talks to them directly under your own agreement, and that traffic never passes through us. The exception is the desktop app's Repair assistant, where the model calls are ours: that is why Google appears above.",
                "We use no advertising or customer-messaging providers, so none appear here. Resend, above, sends only the mail the service needs, never marketing. Our one analytics provider, PostHog, which also receives the app's error reports, is in the table above.",
            ],
        },
        {
            heading: "Changes",
            paragraphs: [
                "If we add or replace a sub-processor, we update this page and announce it in the app before the change applies, so customers relying on our Data Processing Agreement can object. Objecting means you can stop using the hosted sandbox and delete it.",
            ],
        },
    ],
};
