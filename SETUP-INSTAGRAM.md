# Connect an Instagram account

About 20 minutes for the first account, a few for each one after. Do it on a computer.

The token you make here is as powerful as a password. Copy it from Meta straight into DM Desk. Do not send it to anybody, and do not keep it in a note or a chat.

Steps marked **(not confirmed)** are not in Meta's own instructions, or Meta's pages disagree. Meta also renames its buttons often. If a name differs, look for the nearest match.

## 1. Prepare the Instagram account

1. In the Instagram app: Settings, Account type and tools, Switch to professional account. Business or Creator both work. (The menu names are from memory.)
2. The account must be public.
3. In Settings, Messages and story replies, look for "Allow access to messages" under Connected tools and switch it on. **(not confirmed)** If it is missing, carry on.

## 2. The Meta app

One app serves all your accounts. Go to https://developers.facebook.com/apps, press **Create App**, choose the use case **Manage messaging & content on Instagram**, and pick your business portfolio. Then open **Use cases**, that use case, **API setup with Unified login**, section 1, and create a configuration with:

- Access token: system-user access token, which never expires
- Business assets: Instagram account
- Exactly these permissions: `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`

No redirect address and no webhooks. DM Desk does not use them.

Meta no longer offers "API setup with Instagram login" to new apps. Older guides that mention it, or names starting `instagram_business_`, do not apply.

## 3. Add the account

1. On that same page open section **2. Generate access tokens** and press **Add account**, then **Continue**.
2. Sign in to Instagram as the account DM Desk should answer for. This gives it the Instagram Tester role.
3. If you cannot sign in there, open **App roles**, **Roles**, and add the username as **Instagram Tester**. Then, on instagram.com as that account: Settings, **Website permissions**, **Apps and websites**, **Tester invites**, **Accept**.

## 4. Make the token

1. Press **Generate token** next to the account and sign in.
2. If asked, choose the business portfolio, then the Instagram account. Leave all three permissions on.
3. Copy the token. Meta shows it once.

## 5. Paste it into DM Desk

1. Open DM Desk, then **Settings**.
2. Paste the token and press **Connect**. The account's name appears, in test mode. If something is wrong, it says what.

If you shared several accounts with one token, they all appear, each in test mode.

The token does not run out. It stops working if the app is removed from the business portfolio, or the account moves to another one. DM Desk then says so on the Home page. Repeat step 4 and use **Paste a new token** in Settings. Automations and people stay as they are.

## 6. Check it with a stranger's account

This is the most important check. Meta's pages do not agree on whether an app without a review can answer people who have no role on it.

1. Make an automation on one post with an unusual word, such as TESTDESK. Switch it on, in test mode.
2. From a second Instagram account **with no role on the app**, comment that word.
3. Within a few seconds DM Desk should show what it would have sent.
4. Press **Go live**, then comment again from **another** account with no role. The first one has already been counted.
5. The message should arrive, perhaps under Requests. Tap the button and check that the next message follows.

| What you see | What to try |
|---|---|
| No comment ever appears | Publish the app: **Publish** in the menu on the left. Meta asks for a verified business and a privacy policy address, which can be the one on your website. **(not confirmed as the cause)** |
| "Unsupported request" or a missing role | Step 3 |
| A permission is missing | Step 4 again, with all three permissions on |
| Comments from people with a role work, others do not | The app needs Meta's Advanced Access, which means App Review and a verified business |
