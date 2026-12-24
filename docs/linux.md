# Install LAN Marshal without Docker

[Docker](install.md) is easier. This is for running the site directly on a server.

These steps are for Linux with systemd. You need a domain that points to the server, and
[Node.js](https://nodejs.org) 22.23.5 or newer.

## 1. Install

This runs the site as its own user, `lanmarshal`, from `/opt/lanmarshal`:

```sh
sudo useradd --system --create-home --home-dir /opt/lanmarshal --shell /usr/sbin/nologin lanmarshal
sudo -u lanmarshal git clone https://github.com/lanmarshal/lanmarshal.git /opt/lanmarshal/site
cd /opt/lanmarshal/site
sudo -u lanmarshal npm ci --omit=dev
sudo -u lanmarshal cp .env.example .env
sudo chmod 600 .env
sudo -u lanmarshal nano .env
```

In `.env`, set at least `WEBSERVER_PORT`, `HTTPS_DOMAIN`, `SESSION_SECRET` and `AUTH_STEAM_API_KEY`.
Keep `PAYPAL_MODE=sandbox` until you have tested a purchase.

## 2. Keep it running

Create `/etc/systemd/system/lanmarshal.service`. If `which node` isn't `/usr/bin/node`, change that line.

```ini
[Unit]
Description=LAN Marshal
Wants=network-online.target
After=network-online.target

[Service]
User=lanmarshal
WorkingDirectory=/opt/lanmarshal/site
ExecStart=/usr/bin/node server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` matters: the site looks for `.env` and `database.sqlite` there.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now lanmarshal
sudo journalctl -u lanmarshal -f    # shows the log. Ctrl+C to stop watching
```

## 3. Add HTTPS

The site doesn't do HTTPS itself. Put one reverse proxy in front of it.
[Caddy](https://caddyserver.com) is the simplest, because it gets the certificate for you. This is the
whole `/etc/caddy/Caddyfile`:

```
lan.example.com {
    reverse_proxy localhost:8085
}
```

With nginx, set up a certificate and use this inside its `server` block:

```nginx
client_max_body_size 50m;
location / {
    proxy_pass http://localhost:8085;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Open ports 80 and 443 in the firewall, but keep 8085 closed. The site listens on every network
address, so an open 8085 would let people skip HTTPS.

## 4. Go live

1. Log in on the live site, then make yourself an admin:
   `cd /opt/lanmarshal/site && sudo -u lanmarshal npm run make-admin -- <your Steam ID>`
2. Set up the event, and test a sandbox purchase.
3. Set `PAYPAL_MODE=live`, and run `sudo systemctl restart lanmarshal`.
4. Buy something small with real money to check the live PayPal keys, then refund it from **Sales**.

Test purchases create real tickets in the database. To launch without them, stop the site, move
`database.sqlite` away and set the event up again.
