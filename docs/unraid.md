# Install LAN Marshal on Unraid

The site runs in one container. Everything worth keeping is in one folder on the server, `/mnt/user/appdata/lanmarshal`:

| File or folder | What it is |
|---|---|
| `.env` | Keys and a few settings |
| `database.sqlite` | People, orders, tickets, seats and news |
| `sponsors`, `news`, `gallery` | Pictures |
| `waivers` | Uploaded waivers, and photos of signed ones |
| `backups` | The automatic backups |
| `sessions` | Who is logged in |

Commands go in Unraid's terminal, the `>_` icon at the top. Replace `192.168.1.10` with your server's address.

## 1. Make the folder

```sh
mkdir -p /mnt/user/appdata/lanmarshal
chown 99:100 /mnt/user/appdata/lanmarshal
```

## 2. Create the container

Open **Docker**, click **Add Container** and turn on **Advanced View** at the top right.

| Field | Value |
|---|---|
| Name | `lanmarshal` |
| Repository | `ghcr.io/lanmarshal/lanmarshal:1` |
| WebUI | `http://[IP]:[PORT:8085]/` |
| Extra Parameters | `--init --restart=on-failure` |
| Network Type | `Bridge` |

Then use **Add another Path, Port, Variable, Label or Device** for each of these:

| Config Type | Name | Container, or key | Host, or value |
|---|---|---|---|
| Port | Web | `8085` | `8085` |
| Path | Data | `/data` | `/mnt/user/appdata/lanmarshal` |
| Variable | Address | `SITE_URL` | `http://192.168.1.10:8085`, only until step 4 works |

If something else already uses port 8085, change only the **Host** port, and use that one in the addresses here.

Click **Apply**, then turn on **Autostart** for `lanmarshal` in the Docker list.

## 3. Set it up

1. Get the setup code: `cat /mnt/user/appdata/lanmarshal/setup-code.txt`
2. Open <http://192.168.1.10:8085>. Enter the code, the name of your group, an email address for questions, and a Steam key from
   <https://steamcommunity.com/dev/apikey>.
3. Log in with Steam. You are now the super admin, and have an **Admin** menu.

## 4. Put it on the internet with HTTPS

The site doesn't do HTTPS itself, so it needs something in front of it. Use **one** of these. **Never forward port 8085 on your router**, as that would let
people skip HTTPS.

**Cloudflare Tunnel** opens no ports on your router. Your domain must use Cloudflare. In Cloudflare's Zero Trust dashboard, create a tunnel, run its
connector as a container on Unraid, and add a public hostname for your domain that points to `http://192.168.1.10:8085`.

**Nginx Proxy Manager**, from Unraid's **Apps** tab:

1. Point your domain at your home's public IP address.
2. On your router, forward ports 80 and 443 to the ports that Nginx Proxy Manager uses for HTTP and HTTPS.
3. Add a proxy host for your domain, with scheme `http`, IP `192.168.1.10` and port `8085`.
4. On its **SSL** tab, request a certificate and turn on **Force SSL**.

Then **Edit** the container, change `SITE_URL` to your address, such as `https://lan.example.com`, and click **Apply**. Open your domain and log in.

## 5. What to do next

- [Make the site yours](settings.md), and [set up PayPal and Discord](accounts.md) if you want those.
- [Set up your first event](events.md), and buy a ticket with a PayPal test account.
- When that works, add a **Variable** with the key `PAYPAL_MODE` and the value `live`. Buy something small with real money, then refund it in **Sales**.

## Look after it

**Update.** Make a **Full Backup** in **Backup and Restore** first. Then click **Check for Updates** in the Docker list, and **apply update** for `lanmarshal`.
Your data stays.

**Back up.** Use **Backup and Restore** in the **Admin** menu. A backup of the whole `lanmarshal` folder works too, if the container is stopped while you
make it. It has your keys and signed waivers in it, so don't put it in a public share.

**Add another super admin.** They log in once. Then run this with their Steam ID. Without one, it lists everyone:

```sh
docker exec lanmarshal node /app/scripts/make-admin.js 76561190000000000
```

More is in [Look after the site](maintenance.md).

## Problems

| What happens | What to do |
|---|---|
| `SQLITE_CANTOPEN`, `SQLITE_READONLY` or `EACCES` in the log | `chown -R 99:100 /mnt/user/appdata/lanmarshal` |
| Steam sends you to an address that doesn't work | Check `SITE_URL` in the container's settings |
| The site isn't there | Click the container's icon and choose **Logs** |
