# DM Desk

DM Desk answers comments and messages on your own Instagram accounts. Somebody comments GUIDE, they get a private message, tap a button, follow if you ask them to, leave an email if you want one, and receive the link.

It is one program on one Mac. Nothing about it is public, and the only place it talks to is graph.facebook.com, Meta's address for Instagram. It needs Node 24 and nothing else: no packages to install, no build.

![Home](screenshots/1-home.jpg)

## Start it

    cd dm-desk
    npm start

Open http://127.0.0.1:8791. It asks for an access key, which was made the first time it started:

    cat "$HOME/Library/Application Support/DMDesk/secrets/access-key.txt"

Each browser stays signed in for 30 days. To change the key, stop DM Desk, delete that file and start again. Everybody is then signed out.

Then follow [SETUP-INSTAGRAM.md](SETUP-INSTAGRAM.md) to connect an account.

## Test mode comes first

Every account starts in test mode. DM Desk reads real comments and messages and shows what it would have sent, but sends nothing. "Go live" is one switch for each account and lists what will start before you confirm. "Stop", at the top of every page, halts everything automatic at once.

Real people cannot tap or answer a message they never received, so test mode shows the first message and the public reply only. Use "Try it out" to walk through the whole conversation as a pretend follower.

## Stop it

- Started by hand: Control-C.
- Running as a service: `launchctl bootout gui/$(id -u)/com.dmdesk.server`

If it dies in the middle of sending something, that message is marked "not sure it arrived" and is never sent again by itself. You decide.

## Where things are kept

`~/Library/Application Support/DMDesk` (only your Mac user can open it):

| | |
|---|---|
| `dmdesk.sqlite` | automations, people, conversations, results |
| `secrets/tokens.json` | Instagram tokens, only ever in this file |
| `secrets/access-key.txt` | the key for signing in |
| `backups/` | one copy a day, the last 14 kept. Tokens are not in them |

To restore a backup: stop DM Desk, delete `dmdesk.sqlite`, `dmdesk.sqlite-wal` and `dmdesk.sqlite-shm`, copy a backup in as `dmdesk.sqlite`, start again. Restoring an old copy also forgets what was answered since, so check the automations before going live again.

Deleting a person removes them straight away. The daily copies still hold them for up to 14 days.

## Settings, all optional

| Variable | Default | |
|---|---|---|
| `DMDESK_BIND` | `127.0.0.1:8791` | Address to listen on. Several can be given with commas. "Every network" is refused |
| `DMDESK_ORIGIN` | none | The private https address people use, for example the one from `tailscale serve` |
| `DMDESK_HOME` | the folder above | Where data is kept |
| `DMDESK_GRAPH_VERSION` | `v27.0` | Instagram API version |
| `DMDESK_GRAPH_BASE` | `https://graph.facebook.com` | For tests. Only that address or this Mac is accepted |

## On another Mac that stays on

    cp deploy/local.env.example deploy/local.env

Fill in `deploy/local.env` with where that Mac is. Git ignores the file, so your addresses stay with you. Then `deploy/deploy.sh` runs the tests, copies the code and restarts only `com.dmdesk.server`. It never touches the data folder.

To open it from your other devices, Tailscale on that Mac has to pass the private address on, once:

    tailscale serve --bg --https=8444 http://127.0.0.1:8791

Your Tailscale access rules list the ports each device may use. Port 8444 on that Mac has to be allowed for every device that should open DM Desk, or the page never loads.

Use `serve`, never `funnel`. If the address changes, change `DMDESK_ORIGIN` in `deploy/local.env` and deploy again, or every page answers "This address is not set up for DM Desk".

## How it behaves

- It looks for comments every 5 seconds on posts you chose, and every 10 seconds for messages, or every 3 while somebody is in the middle of a conversation. With "Any post", new comments show up a little later, and old posts are looked at less often. If Instagram says a quarter or more of the allowance is used, it slows down by itself.
- Only comments made after an automation was switched on count. You can also include the last 1 to 7 days, and you see how many first.
- One private message for each comment, within 7 days. Later messages only within 24 hours of the person's last one. Both are Instagram's rules.
- One conversation for each person in each automation, unless you allow more. Your own comments are ignored.
- The public reply goes out only after the private message was really sent.
- Limits for each account: 200 first messages, 300 messages and 60 public replies an hour, 1,500 of everything a day. Instagram allows 750 first messages an hour.
- Anybody who writes "stop" or "unsubscribe" gets no more automatic messages.
- While everything is stopped, new comments and messages are not saved up for later.
- "Any post" watches your 50 most recent posts.

## What it cannot do

- Count link clicks. That needs a public address, so the app says so instead of showing a number.
- Show tap buttons on Instagram in a desktop browser. Instagram does not draw them there. A typed "yes", or the words on the button, count as a tap. A longer answer goes to "Needs you".
- Show pictures of posts. That would mean fetching from a second address, so posts are shown by caption and date.
- See replies underneath other comments, only comments on the post itself.

## Tests

    npm test

No network and no real waiting. To click around with a pretend Instagram, use two terminals:

    npm run fake
    DMDESK_HOME=/tmp/dmdesk-try DMDESK_GRAPH_BASE=http://127.0.0.1:8799 npm start

The first prints two pretend tokens to paste. Then act as the public:

    curl 'http://127.0.0.1:8798/comment?who=jamie&name=Jamie%20Lee&text=guide'
    curl 'http://127.0.0.1:8798/say?who=jamie&text=Yes%20please'

## Not confirmed in Meta's documents

Checked against Meta's Instagram Platform pages in December 2026. DM Desk uses "Instagram API with Unified Login", the only setup Meta offers to new apps. The older "Instagram login" setup and its 60 day tokens do not work with it.

**Seen on the real Instagram, December 2026, with the app unpublished and not reviewed:** comments and conversations can be read, a private reply with a tap button arrived, the public reply was posted, and the final message followed the tap. Captions come through. Reading a person's profile was refused for everybody tried ("User consent is required", error 230), even somebody who had just written and tapped. So first names stay empty and the follow check cannot tell who follows: everybody is let through. The likely cause is that the app has no Advanced Access, but Meta does not say so.

**The one that matters most.** Meta's Instagram pages say Standard Access is enough for accounts you own, without App Review. Meta's messaging page adds that "some features may not work properly until your app has been granted Advanced Access", and an older page says Standard Access only reaches people with a role on the app. So it is not certain that ordinary followers can be answered. Test with a second account that has no role on the app before relying on it.

Also not confirmed:

- Tap buttons and link buttons inside the first private message. Only plain text is documented. If Instagram refuses, DM Desk sends plain text instead and remembers that for the account.
- That the app must be published, or lists come back empty without an error. This comes from ChatMany's notes. Meta says publishing needs a verified business.
- Whether story replies show up among the conversations.
- Whether the person's ID on a comment is the same as their ID in messages. DM Desk uses the ID Instagram returns when it sends.
- Whether the ID returned on sending is the ID later seen in the conversation. This is used to clear up "not sure it arrived".
- The order of conversations, and asking for messages inside the conversation list in one call.
- Several error numbers (551, 10900, 10903, 2534022, 2534025, 2534041), found only on other sites. Unknown ones are shown as Instagram's refusal and not retried blindly.
- The form of the "how much have you used" headers, the longest title for a link button, and how quickly the comment count on a post updates.
- The wording above a private reply in Instagram's app. The preview is drawn from knowledge of the app, not measured from it.

## Credit

The approach of checking for comments instead of waiting to be told comes from [ChatMany](https://github.com/ryanlaiyanip-ctrl/chatmany) (MIT). No code was copied.
