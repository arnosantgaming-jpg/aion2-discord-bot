# AION 2 GS/CP Discord bot

A free Discord bot that tracks your community's AION 2 **Gear Score** and **Combat Power**.
Members register their main character with one message; the bot keeps their **nickname** and a
**live leaderboard** up to date using NCSOFT's official character data.

Two ways to run it (same features, same rules):

| | **Cloudflare Worker** (recommended) | **GitHub Actions** |
|---|---|---|
| Commands | `/gscp` slash commands, answered **instantly**; typed `!gscp` still works | typed `!gscp` only |
| Nickname after registering | right away | next run (~15 min) |
| GS/CP refresh | every 5 min | every 15 min |
| Cost | free plan | free (public repo) |
| Setup | [Cloudflare](#cloudflare-worker-instant-slash-commands) | [GitHub Actions](#running-your-own-copy-on-github-actions-about-15-minutes) |

- One bot can serve many Discord servers; every server has its own members and settings.
- Battleground boosts are filtered out automatically (huge temporary CP/GS jumps are ignored).

---

## Cloudflare Worker (instant slash commands)

Discord sends each `/gscp` command straight to a small Cloudflare Worker, which answers in about a
second and renames the member immediately. A Cloudflare timer refreshes everyone every 5 minutes.
Data lives in a free Cloudflare D1 database (tables are created automatically).

**Slash commands:** members: `/gscp register` (region, server, IGN) · `/gscp stats` (section, member, share) · `/gscp remove` · `/gscp help`.
`/gscp stats` sections: overview, daevanion, equipment, arcana, skills, pet & wings, skins, titles; `share` posts the card in the stats channel.
Admins: `/gscp-admin setup` (create missing channels) · `/gscp-admin settings` · `/gscp-admin register member region server ign` · `/gscp-admin set nicknames|leaderboard|format|register-channel|log-channel|stats-channel|guide-channel` ·
`/gscp-admin remove member`. `/gscp-admin` is only visible to members with **Manage Server** (change who can use it in
Server Settings → Integrations → GS/CP Tracker), and the bot checks the permission again either way.
Replies are only visible to the person who ran the command. `log-channel` posts who registered or left in an
admin channel; `guide-channel` posts a how-to-use guide (run it again to refresh the same post).

### Setup — the lazy way (about 5 minutes)

You need a free Cloudflare account (<https://dash.cloudflare.com/sign-up>) and a Discord app with a bot
(<https://discord.com/developers/applications> → **New Application** → **Bot**). Then run one command.

**Windows** (PowerShell):
```powershell
irm https://raw.githubusercontent.com/arnosantgaming-jpg/aion2-discord-bot/main/scripts/install.ps1 | iex
```

**Linux / macOS** (terminal):
```bash
curl -fsSL https://raw.githubusercontent.com/arnosantgaming-jpg/aion2-discord-bot/main/scripts/install.sh | bash
```

Already downloaded the bot? Run `scripts\install.ps1` or `bash scripts/install.sh` from its folder instead.

The installer:
1. installs [Bun](https://bun.sh) if you have neither Bun nor Node.js 18+ (it asks first; no admin rights needed),
2. downloads the bot into `./aion2-discord-bot` (or updates it),
3. opens the browser so you can log in to Cloudflare,
4. asks for your app's **Application ID** and **Public Key** (Developer Portal → General Information),
5. creates the database, saves everything in `wrangler.toml` and deploys,
6. asks for the **bot token** (Developer Portal → Bot → Reset Token). You paste it into Cloudflare's own
   prompt, so it stays hidden and is stored only in Cloudflare,
7. prints the two last clicks:
   - Developer Portal → **General Information** → **Interactions Endpoint URL**: paste the printed
     `https://….workers.dev` URL → **Save Changes**. Discord checks it, and the bot uploads its `/gscp` commands.
   - Open the printed invite link and add the bot to your server. Then drag the bot's role above your
     members' roles (Server Settings → Roles).

**Updating:** run the same command again. It pulls the new code, keeps your settings and token, and redeploys.
If you ran the GitHub Actions version before, turn that workflow off (Actions → GS/CP bot → ⋯ → Disable workflow)
so only one copy runs.

<details>
<summary>Manual setup (what the installer does)</summary>

```bash
bunx wrangler login                       # or npx wrangler; opens the browser to allow access
bunx wrangler d1 create aion2-gscp        # copy the database_id into wrangler.toml
# wrangler.toml: set DISCORD_APP_ID and DISCORD_PUBLIC_KEY (Developer Portal → General Information)
bunx wrangler deploy                      # prints https://aion2-gscp-bot.<you>.workers.dev
bunx wrangler secret put DISCORD_TOKEN    # paste the bot token
```
Then set the Interactions Endpoint URL and invite the bot as in step 7 above.
Invite link: `https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=134302800`
</details>

### First steps in Discord

1. `/gscp-admin setup` — creates the missing channels, turns the leaderboard on and posts the guide.
   (Or `/gscp-admin set guide-channel` to put the guide somewhere else; it's kept up to date automatically.)
2. Optional: `/gscp-admin set leaderboard`, `log-channel` (who registered), `stats-channel` (where shared stats go).
   Channels named `gscp-register`, `gscp-leaderboard` and `gscp-stats` are found automatically, with or
   without an emoji in front (e.g. `📊・gscp-stats`).
3. Members run `/gscp register`, then `/gscp stats` to see their character.

Logs: Cloudflare dashboard → Workers → aion2-gscp-bot → Logs.
Limits on the free plan: each timer run refreshes the 15 least recently updated characters and changes at
most 8 nicknames (tune `cloudflare.limits` in `config.js`), so big servers catch up over a few runs.

---

## For members

In the **#gscp-register** channel:

| Message | What it does |
|---|---|
| `!gscp <region> <server> <IGN>` | Register (or change) your main, e.g. `!gscp as siel Arno` |
| `!gscp remove` | Unregister yourself |
| `!gscp commands` | Show every command with examples (also `!gscp cmds` / `!gscp list`) |
| `!gscp help` | Short help |

Regions: `as` (Asia), `eu` (Europe), `nae` (NA East), `naw` (NA West). IGN capitals matter.
The bot replies ✅ with your GS/CP (or ❌ with the reason). Your nickname becomes e.g.
`Arno | GS 2323 | CP 112.1k` and you appear on the leaderboard.

## For server admins

Anyone with **Manage Server** can run these in #gscp-register:

| Message | What it does |
|---|---|
| `!gscp settings` | Show this server's settings |
| `!gscp set nicknames on` / `off` | Rename members to IGN + GS + CP, or stop |
| `!gscp set leaderboard on` / `off` | Show or stop the live leaderboard |
| `!gscp set leaderboard #channel` | Post the leaderboard in another channel |
| `!gscp set format {ign} [{cpk}]` | Custom nickname format (`{ign}` `{gs}` `{cp}` `{cpk}`), or `default` |
| `!gscp set register #channel` | Read sign-ups from another channel |
| `!gscp remove @member` | Remove someone's registration |

### Adding the bot to your server

1. Open the bot's invite link (from whoever runs the bot) and pick your server.
2. **Server Settings → Roles**: drag the bot's role **above** your members' roles
   (Discord only lets a bot rename people below it; it can never rename the server owner).
3. Run **`/gscp-admin setup`**. The bot creates whatever is missing — 📝・gscp-register
   (open to everyone), 🏆・gscp-leaderboard and 📊・gscp-stats (read-only), in a "🏆 GS / CP" category if none exist yet — turns the leaderboard on and posts the
   how-to guide. Channels you already have (with or without an emoji in front of the name) are kept.
   This needs the **Manage Channels** permission (included in the invite link; for an older invite, turn it on
   for the bot's role). You can also create the channels yourself instead.

---

## Running your own copy on GitHub Actions (about 15 minutes)

### 1. Create the Discord bot

1. <https://discord.com/developers/applications> → **New Application** → name it.
2. **Bot** page:
   - **Reset Token** → copy it (shown once; keep it private).
   - Turn on **Message Content Intent** → **Save**. (Needed to read `!gscp` messages.
     Members can also mention the bot instead, e.g. `@GS/CP Tracker as siel Arno`, which works without it.)
3. **General Information** → copy the **Application ID**.
4. Your invite link (replace `APP_ID`):
   ```
   https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=134302800
   ```
   Permissions: View Channels, Send Messages, Embed Links, Read Message History, Add Reactions, Manage Nicknames.

### 2. Create the GitHub repo

1. Click **Use this template** (or fork / upload these files) to make your own **public** repo.
   Public repos get unlimited free Actions minutes; a private repo would run out at a 15-minute schedule.
2. Make sure `.github/workflows/bot.yml` is included.

### 3. Add two secrets

Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `DISCORD_TOKEN` | the bot token from step 1 |
| `STATE_KEY` | a long random password (30+ characters) you make up, e.g. from a password manager |

`STATE_KEY` encrypts the saved registrations. **Keep a copy somewhere safe**: if it's lost or changed,
the bot can't read its saved data and stops (it never overwrites it), and you'd have to start fresh by
deleting the `state` branch.

### 4. Turn it on

1. **Actions** tab → enable workflows if asked.
2. **GS/CP bot → Run workflow**, tick **Dry run** → check the log looks right.
3. Run it again without Dry run. From then on it runs every 15 minutes by itself.

---

## How it works

Every run:
1. For each server, reads new messages in #gscp-register and handles `!gscp` commands.
2. Refreshes every registered character's GS/CP from NCSOFT (looked up once via Shugo.gg, then cached).
3. Updates nicknames (if on) and edits the leaderboard message (if on).
4. Saves its memory, encrypted, to the `state` branch (always a single commit).

**Battleground filter:** a jump of more than +50% CP or +25% GS is held, not saved, until it has lasted
12 hours (battleground boosts are temporary). Drops always apply. Tune in `config.js` → `boostFilter`.

## Limits and good to know

- Answers take up to ~15 minutes (plus GitHub's occasional schedule delays).
- Members who leave the server are removed automatically.
- GitHub pauses scheduled workflows in repos with no activity for 60 days; re-enable from the Actions tab.
- GitHub Actions is meant for running a project's own automation. A small community bot is fine; if your
  public bot grows large, consider moving it to a dedicated host.
- The bot only reads the register channel and only changes nicknames and its own messages.
  See [PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md).

## Troubleshooting

| Log says | Fix |
|---|---|
| `Discord rejected the bot token` | Re-copy the token into `DISCORD_TOKEN` |
| `Missing secret(s)` | Add `DISCORD_TOKEN` and `STATE_KEY` |
| `Could not decrypt … wrong STATE_KEY?` | Put back the original `STATE_KEY` (or delete the `state` branch to start over) |
| `no #gscp-register channel yet` | Create the channel, or `!gscp set register #channel` |
| `messages arrive with no text` | Turn on **Message Content Intent** (setup step 1.2) |
| `can't read #…` | Give the bot View Channel + Read Message History in that channel |
| `can't rename … (role above bot)` | Move the bot's role higher in Server Settings → Roles |
| `leaderboard: HTTP 403` | Give the bot Send Messages + Embed Links in the leaderboard channel |

## Development

```bash
npm test                                   # no dependencies needed (Node 20+)
DISCORD_TOKEN=... STATE_KEY=... DRY_RUN=1 node src/index.js
```

MIT licensed.
