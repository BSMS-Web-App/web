# Run the proxy on a free server

Every page file goes through the API machine: the site answers, the API machine
receives, then it uploads to the visitor. The Mac's home line can upload at
about 1 MB/s (8 to 10 Mbps), so that is the top speed for everyone far away.

A server in a data centre uploads at hundreds of Mbps and costs nothing on a
free plan. This folder holds what you need: `bsms-api.service`,
`bsms-guard.js`, and `bsms-api-event.js`.

## The free plans, best first

| Where | Free part | Good | Watch out |
|---|---|---|---|
| **Oracle Cloud, Always Free** | 4 Arm cores, 24 GB memory, 200 GB disk, **10 TB out per month**, no end date | Best fit. A home line is about 10 Mbps; this is many times more | Needs a card to prove who you are (about $1 held, then returned). Arm space is often full in busy regions |
| **AWS Free Tier** | Small server, **100 GB out per month**, first 12 months | Easy sign-up | Not free after 12 months. 100 GB is about 30,000 page views at 3 MB each |
| **Google Cloud Free** | One small server, **1 GB out per month** | Always free | 1 GB is gone in a day of browsing. Not enough |
| **Cloudflare Workers** | Free plan, but 10 ms of CPU per request, 6 open sockets | No server to keep | The proxy's maker says do not use it for full browsing, and Cloudflare's rules limit heavy proxy use |

Use Oracle. If Oracle has no room for the free Arm server, use AWS for the
first year.

## What moves

The whole API moves: the database, the media folder and the browser proxy. The
app on Vercel keeps its settings and calls the same address, so nothing in the
app changes. The media address moves too, so picture and video uploads still
work.

## Oracle Cloud, step by step

1. Go to `oracle.com/cloud/free` and make an account. Pick the region closest to
   most of your visitors. A card is asked for; the free plan does not charge it.
2. In the menu open **Compute > Instances > Create instance**.
   - Shape: **Ampere, VM.Standard.A1.Flex**, 4 OCPU and 24 GB (all free).
   - Image: **Ubuntu 24.04**.
   - Add your SSH key (the page shows how to make one).
3. When the instance runs, note its **public IP**.
4. Open the web ports in the cloud firewall. In **Networking > Virtual cloud
   networks**, open the subnet's **security list** and add two ingress rules:
   source `0.0.0.0/0`, TCP, destination ports `80` and `443`.
5. Log in, get the API key from the Mac, then run the setup:

   ```sh
   ssh ubuntu@YOUR_SERVER_IP
   sudo apt update && sudo apt install -y nodejs npm caddy
   sudo git clone --depth 1 -b dev1 https://github.com/BSMS-Web-App/web.git /opt/bsms-web
   cd /opt/bsms-web/mac-api && sudo npm install --omit=dev
   ```

   Then copy `mac-api/deploy/bsms-api.service` to
   `/etc/systemd/system/bsms-api.service`, put the API key in
   `/etc/bsms-api.env` as `BSMS_WEB_API_KEY=...`, and run
   `sudo systemctl enable --now bsms-api`. Caddy sits in front for HTTPS and
   WebSockets. Open ports 80 and 443 in the server firewall, which Oracle images
   close by default.

   Read the key on the Mac with

   ```sh
   grep BSMS_WEB_API_KEY ~/BSMS-Web/mac-api/.env
   ```

   Use the same value. The Vercel project holds the same key, and a different
   key makes every app call answer `401`.

6. Point the addresses at the server. In Cloudflare, change two DNS records:
   - `api.bsms-web.com` becomes an **A record** with the server's IP.
   - `media.bsms-web.com` becomes an **A record** with the same IP.

   Set both to **DNS only** (grey cloud). Caddy makes the certificates itself,
   and one less hop is faster. If you keep the orange cloud, put a Cloudflare
   Origin Certificate on the server instead, or the certificate check fails.

## Move the data and the media

The API keeps its database in `data/db.json` and its media in `media/`. Copy
both from the Mac once:

```sh
rsync -av ~/BSMS-Web/data/ ubuntu@YOUR_SERVER_IP:/tmp/bsms-data/
rsync -av ~/BSMS-Web/media/ ubuntu@YOUR_SERVER_IP:/tmp/bsms-media/
ssh ubuntu@YOUR_SERVER_IP 'sudo rsync -a /tmp/bsms-data/ /opt/bsms-web/data/ && sudo rsync -a /tmp/bsms-media/ /opt/bsms-web/media/ && sudo chown -R bsms:bsms /opt/bsms-web/data /opt/bsms-web/media'
```

## Stop the copy on the Mac

Two copies of one database will disagree. On the Mac:

```sh
lsof -ti :4901 | xargs -r kill
```

If the API comes back by itself, something starts it, and that starter must be
stopped too. `launchctl list | grep -i bsms` shows the units. Keep the Mac
folder as a backup.

## Checks

```sh
curl -I https://api.bsms-web.com/sj/
curl -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer THE_SAME_KEY' https://api.bsms-web.com/health
```

The first must answer `200` with `text/html`, the second `200`. Then open the
Browser, load YouTube, and watch the speed. The home line no longer takes part.

## Open access while testing

The Mac runs with `BSMS_WEB_BROWSER_OPEN=true`, which lets the Browser start
without a BSMS Web sign-in. The script writes the same line, so the Browser
behaves the same on the server. Delete that line from `/etc/bsms-api.env` and
restart the service to require an account again:

```sh
sudo sed -i '/BSMS_WEB_BROWSER_OPEN/d' /etc/bsms-api.env
sudo systemctl restart bsms-api
```

## Update the server later

```sh
ssh ubuntu@YOUR_SERVER_IP
sudo git -C /opt/bsms-web pull --ff-only
sudo chown -R bsms:bsms /opt/bsms-web
sudo systemctl restart bsms-api
```

The browser engine is read from `/opt/bsms-web/sj`, so the same pull updates
it. No copy step is needed.

## Keep it running alone

A server can stop answering while nobody watches it. The guard finds that and
repairs it. To install it on a server that is already set up:

```sh
ssh ubuntu@YOUR_SERVER_IP
sudo git -C /opt/bsms-web pull --ff-only
sudo node /opt/bsms-web/mac-api/deploy/bsms-guard.js install
```

Every minute the timer runs `bsms-guard.js`. It asks the live address for a
session and for one page through the proxy, the two things the Browser needs. If the
service is stopped, it starts it. If the service runs but an answer is wrong,
it pulls `dev1`, installs the packages and restarts the service. It stops
after three repairs in ten minutes, so a broken server does not restart in a
loop. The service starts the timer again after every start.

The guard skips work it cannot fix: no network, no API key, or an address that
does not answer at all (a DNS record or proxy problem). Read its log with
`journalctl -u bsms-api-guard`.

## Costs

Oracle Always Free has no monthly fee and 10 TB out per month. The only risk is
a cleanup of instances on accounts that never log in, so open the console once
a month.
