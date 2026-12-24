# Look after the site

## Back up

Super admins have **Backup and Restore** in the **Admin** menu:

- **Full Backup** makes one file with everything below, also `.env`. You choose a password for it, and nobody can open the file without
  that. Download it within an hour, and keep it on another computer.
- **Automatic backups** are made every night, after 4 in the morning in the server's time zone. The last 5 are kept in `backups/` on the server. They don't have
  `.env` in them, and can't be downloaded. Pictures that didn't change are only stored once.
- **Restore** either kind. The site checks the backup and shows what would change. After you confirm it, the site closes for a moment, backs up how
  it is now, puts everything in place and restarts by itself. If that fails, it puts everything back.

After restoring, everyone has to log in again, and scheduled announcements are paused until someone chooses a new time. Orders from after the
backup are gone from the site, but not from PayPal. An older `.env` is kept as `.env.before-restore`. Delete that when you no longer need it, because it has keys in it.

**To move to another server,** install the site there with the same version, and set it up until you are the super admin. Then restore the full backup. Stop the old
site, because two sites with the same Discord bot get in each other's way. For a test copy, turn off **Also restore the settings and keys**, so it
doesn't use the real PayPal and Discord.

**If the site doesn't start any more,** `node scripts/open-backup.js <file>` asks for the password and turns a full backup into a normal `.tar.gz`. If
a restored `.env` is the problem, put `.env.before-restore` back.

Without Docker, you can also do it by hand. These are the only things that can't be downloaded again:

- `database.sqlite`: people, orders, tickets, seats and news
- `.env`: your keys. Store this copy somewhere private
- `webapp/static/images/sponsors/`: uploaded sponsor images
- `webapp/static/images/news/`: images in news articles. It appears with the first upload
- `gallery/`: pictures people added to the photo gallery, screenshots of high scores, and pictures of people's computers
- `waivers/`: waivers that super admins uploaded, and photos of signed ones. Private

Stop the site while you copy the database, so the copy isn't caught halfway through a change:

```sh
sudo mkdir -p /var/backups/lanmarshal && sudo chmod 700 /var/backups/lanmarshal
cd /opt/lanmarshal/site
sudo systemctl stop lanmarshal
sudo tar czf /var/backups/lanmarshal/$(date +%F).tar.gz database.sqlite .env webapp/static/images gallery waivers
sudo systemctl start lanmarshal
```

Keep a copy on another computer too. To restore, stop the site, unpack the file in the site's folder,
make sure `lanmarshal` owns the files, and start it again.

The `sessions` file only remembers who is logged in, and doesn't need a backup.

## Users and bans

Admins have a **User Manager** in the **Admin** menu. It shows everyone who ever logged in, with their Discord account, role,
tickets, seats, orders and tournaments. You can also ban someone there, or any Steam ID, even one that was never here.

Click **Give Ticket** to give someone a ticket for the event, for example when they paid at the door. The site takes no payment for it. While the
store is on, it is one less to sell. **Take Back** removes a ticket that was given, with its seat. A ticket that was bought needs a refund instead.

A banned account is logged out right away and can't log in again. It can't use the tournament buttons in Discord either.
Its tickets, seats and teams stay, so change or refund those yourself. Super admins can't be banned, and only they can ban an
admin of the event.

## Blocked visitors

The site slows down anyone who sends more than 300 requests in a minute. An address that gets errors, such as "not
found", on 30 different pages within 10 minutes is blocked for an hour. People who are logged in are never blocked,
so everyone sharing the internet at the event can still log in and carry on. Files such as styles and logos aren't limited.

The log shows a line starting with "Blocked" or "Slowing down". Restart the site to unblock everyone. The limits are at the
top of `webapp/lib/guard.js`.

This needs the visitor's real address from your proxy. Addresses on your own network are never limited. If you use
Cloudflare in front of another proxy, set `TRUSTED_PROXIES=2` in `.env`.

## Update

With Docker, see [the install guide](install.md#update), or the one for [Unraid](unraid.md#look-after-it). Without Docker, back up first, then:

```sh
cd /opt/lanmarshal/site
sudo -u lanmarshal git pull
sudo -u lanmarshal npm ci --omit=dev
sudo systemctl restart lanmarshal
```

## Troubleshooting

| Problem | Likely cause |
|---|---|
| Logging in shows an error page | `AUTH_STEAM_API_KEY` is empty |
| Logging in or paying sends you to the wrong address | `HTTPS_DOMAIN` is wrong, or `SITE_URL` is set and shouldn't be |
| Everyone is logged out after a restart | `SESSION_SECRET` is empty |
| The admin menu is missing | The role was given for a different event, or to a different Steam account |
| Visitors see "No event right now" | Every event has **Visible** set to No |
| Checkout says it couldn't start PayPal | The PayPal keys are missing, or don't match `PAYPAL_MODE` |
| Nothing is posted in Discord | **Settings** has no webhook for the kind of sale that is in use, or the log has a "Could not post" line |
| A ticket isn't in the store | It isn't visible, isn't sold at this event, or is outside its sale dates |
| The site ignores a change to `.env` | It is only read at startup, so restart the site |
| Visitors see "Too many errors came from your internet address" | See [Blocked visitors](#blocked-visitors) |
| The site starts on a strange port | `WEBSERVER_PORT` isn't set |
