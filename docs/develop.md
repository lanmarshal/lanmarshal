# Work on the code

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22.23.5 or newer.
Check your version with `node -v`.

```sh
git clone https://github.com/lanmarshal/lanmarshal.git
cd lanmarshal
npm ci
npm run dev
```

Open <http://localhost:8085>. A new site asks for a setup code, which is in the terminal, your group's name and email address, and a [Steam API key](accounts.md#steam-required).
It saves the key in `.env`. Then log in with Steam, and you are the super admin. The first start also creates `database.sqlite`
with one event, called "First Gathering".

You can also copy `.env.example` to `.env` and fill it in yourself.

`npm run dev` is for development only. It always uses PayPal's sandbox, and it restarts when the
code changes. After changing `.env`, stop it with Ctrl+C and start it again.

## Make yourself an admin

You only need this if the setup page didn't do it.

1. Log in to the site with Steam, so it knows who you are.
2. Run `npm run make-admin`. It lists everyone who has logged in.
3. Run it again with your Steam ID: `npm run make-admin -- 76561190000000000`
4. Refresh the site. There is now an **Admin** menu at the top, and the menu under your name has the pages for staff.

## Tests and folders

```sh
npm run dev    # run locally, restarting on changes
npm test       # uses a temporary database, and never reads .env
```

| Path | Contents |
|---|---|
| `server.js` | Starts the site and loads the routes |
| `webapp/routes/` | Pages and their logic. `database.js` defines the tables |
| `webapp/lib/` | Pricing, PayPal, Discord announcements and other shared code |
| `webapp/views/` | Handlebars page templates |
| `webapp/static/` | Styles, browser scripts and images |
| `scripts/` | Command line tools |
| `test/` | Tests |

Missing tables are created at startup, but a new column is **not** added to a table that already
exists. Put new information in a new table instead.
