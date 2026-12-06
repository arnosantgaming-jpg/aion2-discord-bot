#!/usr/bin/env bash
# AION 2 GS/CP bot — one-command Cloudflare installer for Linux and macOS.
#
#   From the bot folder:   bash scripts/install.sh
#   Without downloading:   curl -fsSL https://raw.githubusercontent.com/arnosantgaming-jpg/aion2-discord-bot/main/scripts/install.sh | bash
#
# It gets Bun if you have neither Bun nor Node.js, downloads the bot if needed, then runs the guided
# setup (scripts/setup-cloudflare.js): Cloudflare login, database, deploy, bot token, next steps.
# Run it again any time to update; your settings are kept.
set -euo pipefail

REPO="arnosantgaming-jpg/aion2-discord-bot"
DIR_NAME="aion2-discord-bot"

say()  { printf '\033[1;33m▶ %s\033[0m\n' "$*"; }
fail() { printf '\033[31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

# When piped from curl, stdin is the script itself: read answers from the keyboard instead.
if [ ! -t 0 ] && (exec </dev/tty) 2>/dev/null; then exec </dev/tty; fi

# 1. The bot's files: use this folder if we're in it, otherwise download (or update) a copy.
src="${BASH_SOURCE[0]:-}"
here=""
[ -n "$src" ] && [ -f "$src" ] && here="$(cd "$(dirname "$src")" && pwd)"
if [ -n "$here" ] && [ -f "$here/../wrangler.toml" ] && [ -f "$here/setup-cloudflare.js" ]; then
  cd "$here/.."
elif [ -f "./wrangler.toml" ]; then
  :
else
  if [ -d "$DIR_NAME/.git" ] && command -v git >/dev/null; then
    say "Updating ./$DIR_NAME"
    git -C "$DIR_NAME" pull --ff-only
  elif [ -f "$DIR_NAME/wrangler.toml" ]; then
    say "Using ./$DIR_NAME"
  elif command -v git >/dev/null; then
    say "Downloading the bot into ./$DIR_NAME"
    git clone --depth 1 "https://github.com/$REPO.git" "$DIR_NAME"
  else
    say "Downloading the bot into ./$DIR_NAME"
    mkdir -p "$DIR_NAME"
    curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" | tar -xz --strip-components=1 -C "$DIR_NAME"
  fi
  cd "$DIR_NAME"
fi

# 2. A JavaScript runtime: Bun (preferred) or Node.js 18+.
[ -x "$HOME/.bun/bin/bun" ] && export PATH="$HOME/.bun/bin:$PATH"
if command -v bun >/dev/null; then
  RUN=(bun)
elif command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; then
  RUN=(node)
else
  say "Neither Bun nor Node.js 18+ is installed."
  read -r -p "  Install Bun now (from https://bun.sh, no admin rights needed)? [Y/n] " a
  case "${a:-y}" in [Yy]*) ;; *) fail "Install Bun (https://bun.sh) or Node.js (https://nodejs.org), then run this again." ;; esac
  command -v unzip >/dev/null || fail "Bun's installer needs 'unzip'. Install it (e.g. sudo apt install unzip) and run this again."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
  RUN=(bun)
fi

# 3. Guided setup.
exec "${RUN[@]}" scripts/setup-cloudflare.js "$@"
