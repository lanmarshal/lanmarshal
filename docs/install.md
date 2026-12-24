# Install LAN Marshal with Docker

This puts the site on a server, with HTTPS, in about half an hour. For Unraid, there is [a guide of its own](unraid.md).

## What you need

- **A server** with Linux that is always on: a small rented one, or a computer at home. 1 GB of memory is enough. A Raspberry Pi 4 or newer with a
  64-bit system works too.
- **A domain name,** such as `lan.example.com`.
- **A Steam account,** to log in with. You are going to be the first super admin.

## 1. Point your domain at the server

Where you bought the domain, add an **A** record with the public IP address of the server. At home, also forward ports 80 and 443 on your router
to that computer. On a rented server, open ports 80 and 443 if it has a firewall.

## 2. Install Docker

If `docker compose version` shows a version, you have it already. Otherwise, follow
[Docker's instructions](https://docs.docker.com/engine/install/) for your system. If a command below says "permission denied", put `sudo` in front of it.

## 3. Start the site

On the server, with your own domain in the third line:

```sh
mkdir lanmarshal && cd lanmarshal
curl -fO https://raw.githubusercontent.com/lanmarshal/lanmarshal/main/compose.yaml
echo "DOMAIN=lan.example.com" > .env
docker compose up -d
```

The first time, this downloads the site, and it can take a minute until the certificate is there.

## 4. Set it up

1. Get the setup code. It is there so that nobody else can claim your site:

   ```sh
   docker compose logs site | grep code
   ```

2. Open your domain in a browser. Enter the code, the name of your group and an email address for questions.
3. Get a Steam key at <https://steamcommunity.com/dev/apikey>, for your domain, and enter it. The site restarts.
4. Log in with Steam. You are now the super admin, and have an **Admin** menu.

## 5. What to do next

- Choose your color and logo, how people pay, and which parts you want in **Settings**.
- [Set up PayPal and Discord](accounts.md), if you want those. You can add their keys in **Settings**.
- [Set up your first event](events.md).

**Before you sell tickets,** buy one with a PayPal test account. Payments are only tests until you add this line to `.env`, next to
`compose.yaml`, and run `docker compose up -d` again:

```
PAYPAL_MODE=live
```

Then buy something small with real money, and refund it in **Sales**.

The site shows Eastern time at the bottom of its pages, and makes its backup at night in that time zone. For another one, add a line such as
`TZ=America/Chicago`.

## Change a setting or key

Most of them are in **Settings**. A key that is already set can't be changed there. Put the new one in the file `.env` next to `compose.yaml`, on a line of its
own, and run `docker compose up -d` again. A key in this file goes before one that you entered on the site. [.env.example](../.env.example) explains every setting.

This file isn't in the backups of the site, so keep a copy of it.

## Update

Make a **Full Backup** in **Backup and Restore** first. Then, in the same folder:

```sh
docker compose pull && docker compose up -d
```

This stays within version 1. A version 2 would say what to do before you go there.

## Back up

Use **Backup and Restore** in the **Admin** menu, and [keep the full backup on another computer](maintenance.md#back-up). You can restore it on a new server
that you installed in the same way.

`docker compose down` stops the site and keeps your data. **Never add `-v` to it:** that deletes everything.

## Add another super admin

They log in once. Then run this with their Steam ID. Without one, it lists everyone:

```sh
docker compose exec site node /app/scripts/make-admin.js 76561190000000000
```

## Problems

| What happens | What to do |
|---|---|
| The browser can't find the site | The domain doesn't point to the server yet, which can take an hour, or ports 80 and 443 are closed |
| The browser warns about the certificate | `docker compose logs https` says why. Usually the domain doesn't point to the server yet |
| `address already in use` | Another web server uses port 80 or 443. Stop that, or [use it instead](#if-you-already-have-a-web-server) |
| The setup code isn't in the log | `docker compose exec site cat setup-code.txt` |
| The site isn't there | `docker compose logs site` says why |

More is in [Look after the site](maintenance.md).

## If you already have a web server

If Caddy, nginx or something else already uses ports 80 and 443, delete the whole `https` part from `compose.yaml`, and put this in the `site` part:

```yaml
    ports:
      - "127.0.0.1:8085:8085"
```

Then [send your domain to port 8085](linux.md#3-add-https). Never open port 8085 to the internet, as that would let people skip HTTPS.

## Just look around

On your own computer, without a domain:

```sh
docker run --rm --init -p 8085:8085 ghcr.io/lanmarshal/lanmarshal
```

Open <http://localhost:8085>. The setup code is in the terminal. Ctrl+C stops it, and everything you did is gone.
