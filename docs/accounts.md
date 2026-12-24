# Accounts and keys

Keys go in `.env`. [.env.example](../.env.example) explains every setting. Super admins can also add a missing one in **Settings**,
in the **Admin** menu. The page shows which ones are set, but never what they are, and it can't change them: for that, edit `.env` and restart the site.
Where that file is depends on how you installed the site: [Docker](install.md#change-a-setting-or-key), [Unraid](unraid.md) or [without Docker](linux.md).
The Discord server and the channel for pictures can be changed there too. What is saved there goes before `.env`.

## Steam (required)

Register a key at <https://steamcommunity.com/dev/apikey>. Without one, nobody can log in.

## PayPal (needed to sell tickets)

1. Log in to <https://developer.paypal.com> and open **Apps & Credentials**.
2. In **Sandbox**, create an app. Copy its client ID and secret into the two `PAYPAL_SANDBOX_`
   settings.
3. When you are ready for real payments, do the same in **Live**, which needs a PayPal business
   account. Use the `PAYPAL_LIVE_` settings.

To test a purchase, pay with one of the sandbox buyer accounts PayPal gives you. No real money
moves.

## Paying at the door

Under **Ways to Pay** in **Settings** you can also let people reserve and pay at the door: from the start of the event, or always. With the first one,
everyone who paid online has picked a seat before anyone else can. You can also switch PayPal off, and then no PayPal keys are needed.

- People get their tickets when they reserve. The price stays as it was then, and there is a limit to how many unpaid tickets one person can have.
- Staff see in the **Check-In Manager** who still has to pay, and note it when they do: cash or another way.
- Admins see everything in **Sales**: what still has to be paid, and how much cash should be in the box. They can cancel a reservation, or undo a payment
  that was noted by mistake. The site can't give back cash, so a refund there only writes down that you did.
- People can cancel their own unpaid order in their profile. A ticket can't vote in contests until it is paid.
- Tickets have to be on sale during the event. Check the end of the sale in the **Store Manager**.

## The "Our Discord" page

This page has a button to join your Discord server, and shows who is online or in a voice channel. In **Settings**, in the **Admin** menu,
paste an invite that never expires, or the ID of the server. It doesn't need the bot. If you use the bot and leave this empty, it is the
bot's server. Without any of these, the page and its links are gone. To show who is online, turn on the server's widget in Discord, in its
settings under **Engagement**. With only an ID, also choose a channel there to invite people to.

## Discord sale announcements (optional)

Each paid order can be posted in a Discord channel with the buyer's Steam name, what they bought and
the total. Real names are never posted.

In Discord, open **Server Settings > Integrations > Webhooks**, create a webhook for the channel and
copy its URL. Add it in **Settings**, in the **Admin** menu. You can add up to 10, and each sale is posted to all of them. You can also send a test. With `PAYPAL_MODE=live` the page has the ones for real
sales, and otherwise the ones for test sales, which are kept apart. This doesn't need the bot. Anyone who has a webhook URL can post to that channel, so keep it secret.

Older versions had these in `.env`, as `LIVE_SALES_ANNOUNCEMENT_WEBHOOK_URL` and `SANDBOX_SALES_ANNOUNCEMENT_WEBHOOK_URL`. The site copies
them to Settings once, when it starts. After that you can remove them from `.env`.

## Discord pictures in the gallery (optional)

A Discord bot can copy pictures from one channel to the photo gallery, where staff approve them.

1. At <https://discord.com/developers/applications>, create an application. On its **Bot** page, turn on
   **Message Content Intent**, and copy the token to `AUTH_DISCORD_TOKEN`. Anyone with the token can use the bot,
   so keep it secret.
2. Open **Settings**, in the **Admin** menu, and click **Add the Bot to a Server**. Discord asks which server, and shows what the bot may do
   there. You need the Manage Server permission. This one invitation covers everything the bot does on this site.
3. Click **Refresh the Lists**, and choose the server and the channel. If the channel is private, give the bot access to it first. Then save.

The page also says which permissions the bot is missing, with a link to add them.

A development copy (`npm run dev`) has its own server and channel, so it leaves your real ones alone. In `.env` these settings are `LIVE_DISCORD_SERVER_ID` and
`LIVE_DISCORD_GALLERY_CHANNEL_ID`, or with `TEST_` for a development copy. What is saved on the page goes first.

New pictures appear within a minute or so. They go to the last event that had started when they were posted. For
pictures from before you set this up, also set `LIVE_DISCORD_GALLERY_SINCE` to a date. Deleting a message in Discord
doesn't delete the picture from the gallery. Tell people in the channel's topic that pictures may be shown on the site.

## Linking Discord accounts (optional)

This is optional for everyone. People can link their Discord account on their profile page, which lists what it adds, and
choose whether the bot may move them to another voice channel. They still log in with Steam.

1. At <https://discord.com/developers/applications>, open the same application as for the gallery bot, or create one.
2. On its **OAuth2** page, copy the **Client ID** to `AUTH_DISCORD_KEY` and the **Client Secret** to `AUTH_DISCORD_SECRET`.
3. Under **Redirects**, add your site's address followed by `/auth/discord/authenticate`, such as
   `https://lan.example.com/auth/discord/authenticate`. Add one for each address you use, also for development.
4. Restart the site.

## Discord channels for tournaments (optional)

Whoever runs a tournament can click **Create Channels** on its management page. That makes a section in Discord with a text
channel. While a match is being played, each team has a voice channel there that anyone can join. They close 30 seconds
after the match. Solo matches get one channel for both players. Visitors who run a tournament they suggested have to link their own
Discord account first. Staff don't.

Staff can choose where the section goes: at the top, at the bottom, or below another section. The site remembers that, and
uses it for the next tournament too, below the ones that are already there. Sections can be dragged somewhere else
in Discord at any time, and the bot leaves them there.

When a match's channels open, the bot moves players there if they allow it on their profile page and are in a voice
channel. When the channels close, it moves them back to where they were. When the tournament starts, the other players
with a linked account get a private message. At the end, the bot announces the winner in the text channel, and
nobody can write there anymore. Administrators still can, because Discord never stops them.

Stopping a tournament also closes the voice channels. The bot then removes its messages about the matches, and
apologizes for the false start.

In the 30 seconds before a voice channel closes, people get a message in its chat and hear a spoken one. For that, the
bot adds `webapp/sounds/closing.mp3` to the server's soundboard, in place of the one from an earlier version. It can be in one channel at a time, so with more than
four of them, the last ones may hear only part.

The text channel starts with the tournament's rules, pinned and kept up to date. Anyone can type `/rules` to see them again.
Rules too long for a Discord message end with a link to the site. `/info` shows everyone in the channel a card with the start
time, format, sign-ups and rules, how much caffeine the players logged, and a random prediction of who wins.
In other channels, `/info` privately explains what the bot can do and lists the tournament channels.

It also has a list of the teams, with buttons to create, join or leave one and to invite people. **Looking for a Team** puts
someone on a list, and captains pick from it with **Add Players**. This needs a
linked account and follows the same rules as the site: creating a team takes a ticket, joining doesn't. People the captain
invites don't need the team's password. Captains can also type `/invite` and a name. Only people who have linked
their account can be invited. Everyone invited gets a private message with what to do, and people who aren't linked yet get the
steps for that. The buttons go away when sign-ups close.

Everyone on a team who linked their account gets a role with the tournament's name, for as long as they are on it. Staff can
mention it, such as `@Rocket League`, to notify all players. Only administrators and roles with the Discord permission
**Mention @everyone, @here, and All Roles** can do that. Removing the channels also removes the role.

The bot shows as online while the site is running. Leave the **Interactions Endpoint URL** of the application empty, or the
buttons stop working.

1. Set up [linking Discord accounts](#linking-discord-accounts-optional) and `AUTH_DISCORD_TOKEN`.
2. Use **Add the Bot to a Server** in **Settings**, which asks for all of this. Or give the bot's role in Discord **View Channels**, **Send Messages**, **Manage Channels**, **Manage Roles**, **Connect** and **Move Members**.
   It needs **Manage Roles** to lock a text channel and for the roles of the players.
   For the spoken warning, also give it **Speak**, **Use Soundboard** and **Create Expressions**.
   With **Pin Messages** it also pins the rules and the list of teams.
   If the log says the commands could not be added, invite the bot again with the `applications.commands` scope.
3. Choose the server in **Settings**, and save.

To try it first, choose a server of your own in a development copy (`npm run dev`).

## Discord announcements (optional)

Admins have an **Announcements** page in the **Admin** menu, where they write a card and the bot posts it in a channel they choose.
It suggests cards about what is on the site, such as ticket sales, sign-ups, winners and the schedule, and has templates for the rest.

1. Set up `AUTH_DISCORD_TOKEN` and add the bot to your server in **Settings**, as described above.
2. In Discord, give the bot's role **View Channels**, **Send Messages**, **Embed Links** and **Attach Files**. A private channel needs them too.
3. To notify everyone or a role, it also needs **Mention @everyone, @here, and All Roles**. Without that, it can only notify roles that
   anyone may mention.

A channel where the bot can't post is in the list with what is missing. Nothing in a card notifies anyone, only what you choose under **Notify**.

Under **When**, choose **Later** to have the site send it at a time you pick. Scheduled cards can be changed or deleted until then. The site has to
be running at that time. If it or Discord is down for up to half an hour, the card is sent as soon as both work again. After that it isn't sent, and the page
shows why, so you can choose a new time. A card also isn't sent when whoever saved it last no longer has access.

At the bottom of the page, admins can give others access, such as someone who makes your announcements. They can use the page at every event until
you remove them, and get no other rights. They can only change or delete their own cards, while admins can do that with all of them.

Uploaded pictures are kept in `gallery/announcements/`, so a card can be changed or used again.

A development copy posts in its own test server.
