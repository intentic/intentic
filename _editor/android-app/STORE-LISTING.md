# The Google Play listing, field by field

What Play Console asks for about `dev.intentic.app`, written out so submitting is copying. It describes the `play`
flavor only: the `direct` one is not on Google Play. Keep this file and the console in step.

The account is "intentic" (personal, id 7048067852242117419). `mobile-release.yml` uploads bundles; everything below is
entered by hand. All of it was entered and saved on 2026-12-23. Nothing has been sent for review yet: saved changes wait in
the console under Publishing overview.

## Create app

| Field | Value |
| --- | --- |
| App name | `intentic` |
| Package name | `dev.intentic.app` (permanent) |
| Default language | English (United States) |
| App or game | App |
| Free or paid | Free (a free app can never become a paid one) |

## Store settings

- **App or game**: App
- **Category**: Productivity
- **Email address**: contact@intentic.dev (shown on the listing)
- **Website**: <https://intentic.dev>
- **Privacy policy**: <https://intentic.dev/privacy/>

## Main store listing

### Short description (80 characters max)

```
Shared AI agents. Give them work, answer their questions, approve the result.
```

### Full description (4,000 characters max)

```
Shared AI agents. Your team can automate routine work, organize files and build apps with your Claude, Codex, Gemini or Grok plan.

intentic for Android is where you follow that work from your phone. Your agents run in a sandbox, on your computer or in the cloud. They keep running when you put the phone away.

SEE WHO NEEDS YOU
• One board shows every agent: waiting for you, working or finished
• Answer a question, approve a plan or allow a command right on its card
• Notifications carry the same buttons, so a short answer takes one press

START WORK FROM ANYWHERE
• Write or dictate a task and send it to a new agent
• Share a link, a photo or a file from another app into a task
• Pick the model and how hard it thinks

REVIEW BEFORE IT LANDS
• Read the whole conversation, with code, tables and tool output
• See what an agent changed, then land it or send it back
• Open your files, changes and running apps from the same app

SHARE IT WITH YOUR TEAM
• Several people can work with the same agents in one sandbox
• Each conversation is shared or private

LET AN AGENT SEE YOUR PHONE, IF YOU WANT
This is off until you connect the phone. After that, you choose what an agent may use: a screen you agree to share, a folder you pick, your notifications. It cannot tap or type in other apps. A notification shows while it is connected, a Quick Settings tile pauses it, and a log on the phone lists every action.

WHAT YOU NEED
• An intentic account
• A sandbox, on your own computer or hosted by us
• Your own AI plan or API key. intentic does not include one

AI agents make mistakes. Check their work before you rely on it.

intentic is open source: https://github.com/intentic/intentic
```

### Graphics

| Asset | File |
| --- | --- |
| App icon, 512 × 512 | [store-icon-512.png](store-icon-512.png) |
| Feature graphic, 1024 × 500 | made 2026-12-23, not kept in the repository |
| Phone screenshots, 2 to 8 | made 2026-12-23 from the `bench` build's preview screens (README, Commands), at 1080 × 2160 and density 490 |

The console asks which images were made or edited with AI and labels those in the store. The feature graphic is labelled:
the temple artwork behind it (`_site/site/src/assets/plate/sanctum.png`) came from an image model, which its
embedded content credentials say. The icon and the screenshots are not. A graphic without that artwork needs no label.

## App content

### Sign-in details for reviewers

Every feature sits behind a sign-in, and the ways in are Google and an emailed code. Reviewers cannot read an inbox, so
one address has a code that never changes and is never mailed (`_platform/api/src/sign-in/review-code.ts`, 2026-12-23).

| Field | Value |
| --- | --- |
| Name | Review account |
| Username | `play-review@intentic.dev` |
| Password | the six digits in the secret `INTENTIC_PLATFORM__SIGN_IN_REVIEW_CODE` |

```
There is no password. On the sign-in screen enter the email address, tap "Email me a sign-in code", then type the six digits given as the password. The code is always the same and no email is sent. It can be asked for ten times an hour.
```

Since 2026-12-23 the account has Full access to a free cloud sandbox, Demo, and signing in to the app lands in it. The
sandbox belongs to a spare Google account of ours, since a free one needs a Google sign-in and the review address has
none; mail to the review address is forwarded to that account. Its agents run on a free Gemini API key, which Google's
terms allow for nobody in the EEA, so it is for the reviewers only. **Open Demo at least every 14 days until the review
ends**: a free sandbox's disk is deleted after 14 days unopened (`HOSTED_IDLE_DAYS`).

Checked on 2026-12-24: an agent wrote a file, read it back and answered, and the Apps tab stays open. Demo runs v1.474.0
since 2026-12-25; never take it back: v1.471.0 sends every follow-up from the phone to Claude, which Demo does not have, and
v1.469.0 fails a Gemini key at an agent's second step ("missing a thought_signature").
A new chat opens on Gemini 3.5 Flash Lite, which the free key serves 500 times a day. Its stronger models (Helium, Hydrogen,
3.8 Flash) stop at 20, about four agent turns, so a reviewer who picks one can run out (AI Studio, Rate Limit, read
2026-12-24). The form has a required box saying these details open every feature, so try a task there again before sending
the app for review. The switch that lets Google and its partners use the account for other testing is off.
After the review, empty `SIGN_IN_REVIEW_EMAIL` and `SIGN_IN_REVIEW_CODE` to end it.

### Ads, news, health, government, finance

No ads. Not a news, health or government app.

**Finance**: "My app doesn't provide any financial features", as long as the hosted platform has no wallet. It has none:
`WALLET_CUSTODY_*` is unset in production (checked 2026-12-23). With one, the app approves an agent's USDC payments
natively (`mobile-core/src/client/paying.blood`) and opens the wallet's page in its web view. That has to be declared as a
cryptocurrency wallet, and Play then asks for a licence per region (FinCEN in the US, MiCA authorisation in the EU, and
more: <https://support.google.com/googleplay/android-developer/answer/16329703>). So hide the wallet in the app, as
`sellsPlans` hides the plans, before turning it on in production.

**Health**: no health features. **Advertising ID**: No. No build declares the `AD_ID` permission.

### Trader status and terms

Trader, taken over from the developer account (a Polish sole proprietorship, JDG). A trader's name, address, phone number
and email address are shown on the listing in the European Union. Terms of service: <https://intentic.dev/terms/>.

### Target audience

18 and over. The app is not made for children. The optional block on people Google takes for minors is off.

### Content rating

Category "All other app types". The result is Teen in the US, Parental guidance (PEGI) in Europe and 12 in Germany, the same
as ChatGPT, Claude and GitHub. The app itself holds none of what the questions name, but a model can write about it when
asked, so mentions in text are declared (the owner's choice, 2026-12-23).

| Question | Answer |
| --- | --- |
| Violence, strong language, drugs | Yes, in text only, never the app's main purpose. Language: mild and moderate. No slurs, no sexual expletives |
| Sexual content, nudity, gambling, age-restricted goods | No |
| People interact or share content | Yes. Only invited people, who can be removed; messages can be reported; chat is not moderated |
| Content from the internet | Yes |
| Exact location shared, digital purchases, cash or crypto rewards, a browser, news | No |

### Data safety

Play counts data as collected once it leaves the phone, so what goes to a person's own sandbox counts too: at its
intentic address the traffic passes through our relay, which decrypts it to route it.

| Question | Answer |
| --- | --- |
| Encrypted in transit | Yes |
| Accounts can be created in the app | Yes: OAuth, and an emailed code |
| Deletion link | <https://intentic.dev/delete-account/>: Google wants the steps and what is kept, readable without signing in |
| Shared with third parties | No. Processors work for us, and a model provider receives data under the person's own agreement |

| Data type | Why it leaves the phone | Optional |
| --- | --- | --- |
| Name, email address, user IDs | the account | No |
| Other in-app messages | conversations with agents and teammates, and a message a person reports to us | No |
| Photos, videos, files and docs | what a person attaches, or a folder they let an agent use | Yes |
| Installed apps | the app list, once the phone is connected to an agent | Yes |
| Other user-generated content | a screen shared with an agent, other apps' notifications | Yes |
| App interactions, crash logs, diagnostics | product analytics and error reports in the web screens (PostHog), off in Settings ▸ Data; the battery level, once the phone is connected to an agent | Yes |
| Approximate location | PostHog may derive it from the network address | Yes |
| Device or other IDs | the Firebase token that delivers notifications, registered whether or not notifications are allowed | No |

Dictation uses Android's own speech recognizer, so the app sends the words and never the sound. The form can be exported
and imported as CSV.

A call between two people (2026-12-27) carries the microphone and the camera over WebRTC straight to the other person's
device, and the app records none of it. Where the two cannot reach each other a relay passes it on, sealed with keys only
the two devices hold, and Play leaves end-to-end encrypted data out of this form. So nothing is added to it for calls.

Passwords filled or saved through autofill are sealed on the phone for the person's own computer. Nobody between them
can read them, and Play leaves end-to-end encrypted data out of this form.

### Foreground services

Play asks for each type's purpose and a link to a video of it in use. Both were recorded on 2026-12-24, the
connection and the screen share, and are unlisted on YouTube. The videos and their links are kept with the listing's images,
not in the repository. Play's form shows no fields while the release is a draft; fill it in when they appear. An emulator needs a current WebView: Android 16's
`google_apis` image has 133, while Android 12's has 91, which cannot run the web app. On a machine that is busy building,
the app stops responding in it.

**Special use** (`ConnectionService`)

```
Keeps the phone connected to the user's own AI agent after the user pairs the two. The user starts it by pairing, or by choosing "Stay connected". A notification with a Pause button shows the whole time, and a Quick Settings tile also pauses it. In the default mode the connection closes after five minutes without a request. If the system deferred or stopped it, a request the user's agent is in the middle of would fail. No other foreground service type covers a connection to a user's own remote agent.
```

**Media projection** (`ProjectionService`)

```
Lets the user's own AI agent look at the screen when the user agrees to it. The agent asks, a notification says so, and Android's own screen sharing dialog asks the user to approve each session. The user can stop sharing at any time. The service must run while the screen is shared, because Android requires it for MediaProjection.
```

**Microphone** (`CallService`, 2026-12-27, not declared yet)

```
Voice and video calls between people who work together in the app. The user starts a call or answers one. The service runs only while the call is on, so the other person still hears the user when the screen turns off or another app is opened. A notification with a Hang up button shows the whole time. If the system deferred or stopped it, the call would go silent in the middle of a conversation.
```

**Camera** (`CallService`, 2026-12-27, not declared yet)

```
The camera in the same video calls. The user turns it on by starting or answering a video call. The service keeps the camera with the call while the user looks at another app for a moment, so the picture goes on when they come back instead of the call losing its video. A notification with a Hang up button shows the whole time, and the camera is let go when the call ends.
```

Each of the two needs a video: a call begun, the screen turned off or another app opened, the sound still going both ways,
and Hang up pressed on the notification.

### Full-screen intent

Android 14 and up gives `USE_FULL_SCREEN_INTENT` at install only to apps Play has accepted as an alarm or for calls, by a
declaration under App content. Not declared yet (2026-12-27).

| Question | Answer |
| --- | --- |
| Core functionality | Receiving calls |
| Given at install | Yes |

```
Someone the user works with calls them in the app. The incoming call shows over the whole screen while the phone is locked or its screen is off, with Answer and Decline, and goes when the call stops ringing. Nothing else in the app uses a full-screen intent.
```

Without it a call still rings, as a notification with the same two buttons, and does not light a dark screen.

### Permissions a call asks for

`RECORD_AUDIO` and `CAMERA` are asked for as the first call wants them, never at launch. Since the app names `CAMERA`, taking
a photo to attach asks for it too.

## Before production review

1. **The bundle.** Done 2026-12-25: 1.0.0, version code 5, built from v1.474.0, is a draft on the internal track. Do not send
   an older one: version code 4 offers Claude to a new agent after the first sign-in, in version code 3 a paired phone stays
   unconnected when the app opens, and version code 2 has no way to report AI output, which Play requires inside the app.
   Checked with Demo on v1.474.0: after a first sign-in a new agent offers Gemini, and a follow-up that names no model, as the
   app sends it, stays on Gemini (sent from a browser; send one from a phone before the review). A fix to the app after
   v1.474.0 needs a new bundle.
2. **The platform and the web editor.** Done 2026-12-24: v1.469.0 is live on `app.intentic.dev`, sells no hosted plan inside
   the app (`nativeApp.ts`, `sellsPlans`; Play requires its own billing for digital services) and has the page that pairs a
   phone. `intentic-platform` and its standby take message reports, mailed to `ADMIN_EMAILS` and refused where there are none.
3. **Privacy policy.** Done: the live page says what an agent can read on the phone, and that a reported message is mailed to
   us and kept at most 12 months.
4. **Certificates.** Done 2026-12-24. Play signs this app with three keys: one for Android 16 and older, and for Android 17 an
   RSA and a post-quantum (ML-DSA) one. All three SHA-256 are in the infra repository's `ANDROID_APP_FINGERPRINTS`, are
   served in `assetlinks.json`, and each key has an Android OAuth client in the Google Cloud project.
5. **An organization account** (the owner's choice, 2026-12-23, over a closed test with 12 testers for 14 days, which Play
   asks of personal accounts: <https://support.google.com/googleplay/android-developer/answer/14151465>). The steps are
   Google's: <https://support.google.com/googleplay/android-developer/answer/16260648>.
   - Done: the website is verified, which unlocks "Change account type" under Account details, About you.
   - Done: the D-U-N-S number (Dun & Bradstreet Poland, free, came the same day).
   - Done: the firm's address and its PKD 2025 codes are in CEIDG since 2026-12-24. Google had refused the number because Dun
     & Bradstreet's record has no street or city. They copy a sole trader's address from CEIDG's permanent place of business,
     which was empty; the address for deliveries does not count.
   - Waiting: Dun & Bradstreet's update form (<https://www.dnb.com/pl-pl/aktualizuj-dane.html>) was sent on 2026-12-25 and
     received. They quote five working days, so by 2027-01-04, and send no notice when it is done. Google sees the change
     up to five working days later. Check the record at <https://www.dnb.com/de-de/upik.html> before trying again: Google
     limits the tries. The automation `check-dnb-address` looks from 2027-01-05.
   - Then: a new payments profile of the organization kind, whose name and address match Dun & Bradstreet's exactly; the
     CEIDG certificate as the company document; the codes sent to two phone numbers and email addresses; and the link of
     that profile to the account. It cannot be undone. Google shows the name, address, phone number and D-U-N-S number on
     the listing, and asks for 72 hours before an app is sent for review.
   - Not known: whether Play drops the closed test for a converted account. Its page names personal accounts only. Look at
     the Dashboard's production section once the account is converted.
6. **Calls** (2026-12-27). Before the first bundle that has them: the microphone and camera service types with their videos,
   and the full-screen intent, all written out under App content.
