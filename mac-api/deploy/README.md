# Run the proxy on a free server

The Browser sends every page file through the API machine: the site answers,
the API machine receives, then it uploads to the visitor. The Mac's home
internet can upload at about 1 MB/s (8 to 10 Mbps), so that is the top speed
for everyone far away.

A server in a data centre uploads at hundreds of Mbps and costs nothing if you
pick a free plan. This folder has what you need: `setup-vps.sh` and
`bsms-api.service`.

## The free plans, best first

| Where | Free part | Good | Watch out |
|---|---|---|---|
| **Oracle Cloud, Always Free** | 4 Arm cores, 24 GB memory, 200 GB disk, **10 TB out per month**, no end date | Best fit. A home line is 10 Mbps; this is many times more | Needs a card to prove who you are (about $1 held, then returned). Arm space is often full in busy regions |
| **AWS Free Tier** | Small server, **100 GB out per month**, first 12 months | Easy sign-up | Not free after 12 months. 100 GB is about 1,000 to 2,000 page views |
| **Google Cloud Free** | One small server, **1 GB out per month** | Always free | 1 GB is used up in a day of browsing. Not enough |
| **Cloudflare Workers** | Free plan, but 10 ms of CPU per request, 6 open sockets | No server to keep | The maker of the proxy says do not use it for full browsing, and Cloudflare rules limit heavy proxy use |

Use Oracle. If Oracle has no room for the free Arm server, use AWS for the
first year.

## Oracle Cloud, step by step

1. Go to `oracle.com/cloud/free` and make an account. Pick the region closest
   to most of your visitors. A card is asked for; the free plan does not charge
   it.
2. In the menu open **Compute > Instances > Create instance**.
   - Shape: **Ampere, VM.Standard.A1.Flex**, 4 OCPU and 24 GB (all free).
   - Image: **Ubuntu 24.04**.
   - Add your SSH key (the page shows how to make one).
3. When the instance is running, note its **public IP**.
4. Open the two web ports. In **Networking > Virtual cloud networks**, open the
   subnet's **security list** and add two ingress rules: source `0.0.0.0/0`,
   TCP, destination ports `80` and `443`.
5. Log in and run the setup:

   ```sh
   ssh ubuntu@YOUR_SERVER_IP
   git clone --depth 1 -b dev1 https://github.com/BSMS-Web-App/web.git ~/web
   sudo bash ~/web/mac-api/deploy/setup-vps.sh
   ```

   The script installs Node 22, clones the repo into `/opt/bsms-web`, starts the
   service, and puts Caddy in front for HTTPS and WebSockets. It asks for no
   answers. It also opens ports 80 and 443 in the server firewall, which Oracle
   images close by default.

   The branch above is `dev1`, the one with the new Browser. Use `main` after
   the merge, with `BRANCH=main sudo bash ~/web/mac-api/deploy/setup-vps.sh`.
6. Point the API address at the server. In Cloudflare, open the DNS record for
   `api.bsms-web.com`:
   - Change it to an **A record** with the server's IP.
   - Set the proxy to **DNS only** (grey cloud). Caddy makes the certificate
     itself, and one less hop is faster.

   If you keep the orange cloud, put a Cloudflare Origin Certificate on the
   server instead, or the certificate check fails.

Wait a minute, then run the checks below.

## Move the data

The API keeps its database in `data/db.json` and its media in `media/`. Copy
them from the Mac once:

```sh
rsync -av ~/BSMS-Web/data/ ubuntu@YOUR_SERVER_IP:/tmp/bsms-data/
ssh ubuntu@YOUR_SERVER_IP 'sudo rsync -a /tmp/bsms-data/ /opt/bsms-web/data/ && sudo chown -R bsms:bsms /opt/bsms-web/data'
```

Copy `media/` the same way if the app reads it from this API.

Then stop the copy on the Mac so the two do not disagree. Keep the Mac copy as
a backup.

## Checks

```sh
curl -I https://api.bsms-web.com/sj/
curl -o /dev/null -w '%{http_code}\n' -X POST https://api.bsms-web.com/v1/browser/session -H 'Content-Type: text/plain' -d '{"sessionId":""}'
```

The first must answer `200` with `text/html`, the second `200`. Then open the
Browser, load YouTube, and watch the speed. The upload of your home line no
longer takes part.

## Update the server later

```sh
ssh ubuntu@YOUR_SERVER_IP
sudo git -C /opt/bsms-web pull --ff-only
sudo systemctl restart bsms-api
```

The browser engine is read from `/opt/bsms-web/sj`, so the same pull updates
it. No copy is needed.

## Costs

Oracle Always Free stays free: no monthly fee and 10 TB out per month. The only
risk is an idle-instance cleanup on accounts that never log in, so open the
console once a month.
