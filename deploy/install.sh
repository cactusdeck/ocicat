#!/bin/sh
# Ocicat install assistant: checks Docker, asks for the domain, writes .env,
# starts Ocicat with Caddy and waits for it to answer over https.
#
#   sh install.sh                      asks for what it needs
#   sh install.sh --domain boards.example.com --email me@example.com --yes
#
# Options:
#   --domain <domain>   the domain (with or without https://); asked if missing
#   --email <email>     email for the certificate notices (optional)
#   --yes               asks nothing: goes on if DNS does not answer and, if
#                       there is already a .env, saves it as .env.bak-<date> and
#                       only changes OCICAT_DOMAIN and ACME_EMAIL. Never installs
#                       Docker.
#
# Answers are read from the terminal (/dev/tty), so it also works with
# curl ... | sh. Without a terminal and without --yes it refuses. All the code is
# inside main, called on the last line: a cut-off download runs nothing.
# If OCICAT_IMAGE is in the environment, it is saved to .env (an image built by hand).
#
# Exit codes: 0 all good, 1 could not install or start, 2 wrong usage.

set -eu

say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }
usage_error() { say "$*" >&2; say "Usage: sh install.sh [--domain <domain>] [--email <email>] [--yes]" >&2; exit 2; }

TTY_PATH="${INSTALL_TTY:-/dev/tty}"
TTY_OPEN=0
REPLY=""

# Opens the terminal (descriptor 3) the first time something has to be asked.
need_tty() {
	[ "$TTY_OPEN" = 1 ] && return 0
	if ! ( exec 3< "$TTY_PATH" ) 2>/dev/null; then
		say "There is no terminal to ask questions (are you running it with curl ... | sh without a terminal?)." >&2
		say "Download the file and run it with \"sh install.sh\", or give --domain and --yes." >&2
		exit 2
	fi
	exec 3< "$TTY_PATH"
	TTY_OPEN=1
}

# Asks and leaves the answer in $REPLY; exits with 2 when there is nothing left to read.
ask() {
	need_tty
	printf '%s' "$1"
	if ! IFS= read -r REPLY <&3; then
		say ""
		say "No answer (end of input). Run it again or use --domain and --yes." >&2
		exit 2
	fi
}

# Yes/no, no by default. End of input counts as no.
confirm() {
	need_tty
	printf '%s [y/N] ' "$1"
	IFS= read -r REPLY <&3 || REPLY=""
	case "$REPLY" in y|Y|yes|YES|Yes|s|S|si|SI|Si|sí|Sí|SÍ) return 0 ;; *) return 1 ;; esac
}

normalize_domain() {
	printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed \
		-e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
		-e 's#^https\{0,1\}://##' -e 's#/.*$##' \
		-e 's/[[:space:]]*$//' -e 's/\.$//'
}

valid_domain() {
	d="$1"
	[ -n "$d" ] && [ "${#d}" -le 253 ] || return 1
	case "$d" in
		*[!a-z0-9.-]*|.*|*..*|-*|*.-*|*-.*|*-) return 1 ;;
		*.*) ;;
		*) return 1 ;;
	esac
	# An IP address will not do: the certificate is requested for a name.
	case "$d" in *[!0-9.]*) return 0 ;; *) return 1 ;; esac
}

valid_email() {
	case "$1" in
		*[!A-Za-z0-9._%+@-]*|''|@*|*@|*@*@*) return 1 ;;
		*@*.*) return 0 ;;
		*) return 1 ;;
	esac
}

# 0 resolves, 1 does not resolve, 3 nothing to check it with.
resolves() {
	if command -v getent >/dev/null 2>&1; then
		getent hosts "$1" >/dev/null 2>&1 && return 0
		return 1
	fi
	if command -v nslookup >/dev/null 2>&1; then
		nslookup "$1" >/dev/null 2>&1 && return 0
		return 1
	fi
	if command -v host >/dev/null 2>&1; then
		host "$1" >/dev/null 2>&1 && return 0
		return 1
	fi
	return 3
}

# Sets KEY=value in the file $1: changes the line if there is one, else adds it.
# The values are already validated (no |, &, \ or line breaks).
set_key() {
	file="$1"; key="$2"; value="$3"
	if grep -q "^$key=" "$file"; then
		sed "s|^$key=.*|$key=$value|" "$file" > "$file.new"
		mv "$file.new" "$file"
	else
		# A hand-edited .env may not end with a newline: without one, the new
		# key would be glued to the last one.
		if [ -s "$file" ] && [ -n "$(tail -c 1 "$file")" ]; then printf '\n' >> "$file"; fi
		printf '%s=%s\n' "$key" "$value" >> "$file"
	fi
}

main() {
	DOMAIN=""
	EMAIL=""
	YES=0
	WAIT_SECONDS="${INSTALL_WAIT_SECONDS:-120}"
	INTERVAL=3
	INSTALL_CMD="curl -fsSL https://get.docker.com | sh"

	while [ $# -gt 0 ]; do
		case "$1" in
			--domain)
				[ $# -ge 2 ] || usage_error "--domain needs a value."
				DOMAIN="$2"; shift 2 ;;
			--email)
				[ $# -ge 2 ] || usage_error "--email needs a value."
				EMAIL="$2"; shift 2 ;;
			--yes|-y) YES=1; shift ;;
			-h|--help) say "Usage: sh install.sh [--domain <domain>] [--email <email>] [--yes]"; exit 0 ;;
			*) usage_error "Unknown option: $1" ;;
		esac
	done
	DOMAIN_GIVEN=0; [ -n "$DOMAIN" ] && DOMAIN_GIVEN=1
	EMAIL_GIVEN=0; [ -n "$EMAIL" ] && EMAIL_GIVEN=1
	if [ "$YES" = 1 ] && [ "$DOMAIN_GIVEN" = 0 ]; then usage_error "With --yes you must also give --domain."; fi
	case "$WAIT_SECONDS" in ''|*[!0-9]*) usage_error "INSTALL_WAIT_SECONDS must be a number of seconds (got \"$WAIT_SECONDS\")." ;; esac
	# It goes into .env through sed: only the characters of an image name.
	case "${OCICAT_IMAGE:-}" in *[!A-Za-z0-9._/:@-]*) usage_error "OCICAT_IMAGE does not look like an image name (got \"$OCICAT_IMAGE\"). Use letters, numbers and . _ / : @ -." ;; esac

	# When $0 is not this file (curl ... | sh), it works in the current folder.
	if [ -f "$0" ] && grep -q 'Ocicat install assistant' "$0" 2>/dev/null; then
		cd "$(dirname "$0")" || fail "Cannot enter the folder of the assistant."
	fi
	if [ ! -f docker-compose.yml ] || [ ! -f Caddyfile ]; then
		fail "Cannot find docker-compose.yml and Caddyfile next to the assistant. Run it from the deploy/ folder of the Ocicat source (cd deploy && sh install.sh)."
	fi

	# --- 1. Docker and curl ---------------------------------------------------
	if ! command -v docker >/dev/null 2>&1; then
		say "Docker is not installed."
		if ! command -v curl >/dev/null 2>&1; then
			fail "curl, which the assistant needs, is missing too. Install curl and Docker ($INSTALL_CMD) and run it again."
		fi
		if [ "$YES" = 0 ] && confirm "Install it now with the official installer (https://get.docker.com)? It needs administrator rights."; then
			tmp="$(mktemp)" || fail "Could not create a temporary file."
			if curl -fsSL https://get.docker.com -o "$tmp"; then
				if [ "$(id -u)" = 0 ] || ! command -v sudo >/dev/null 2>&1; then sh "$tmp"; else sudo sh "$tmp"; fi
			else
				rm -f "$tmp"
				fail "Could not download the installer. Install Docker by hand: $INSTALL_CMD"
			fi
			rm -f "$tmp"
		else
			fail "Install Docker and run the assistant again. The official installer: $INSTALL_CMD"
		fi
		command -v docker >/dev/null 2>&1 || fail "Docker is still not available. Install it by hand ($INSTALL_CMD) and run the assistant again."
	fi
	command -v curl >/dev/null 2>&1 || fail "curl is missing; the assistant uses it to check that Ocicat answers. Install it (for example: sudo apt install curl) and run it again."
	if ! docker compose version >/dev/null 2>&1; then
		fail "\"docker compose\" is missing (the Compose v2 plugin). The official installer includes it: $INSTALL_CMD"
	fi
	if ! docker info >/dev/null 2>&1; then
		fail "Docker is not answering. Check that it is running (sudo systemctl start docker) and that your user can use it (sudo sh install.sh, or add it to the docker group)."
	fi

	# --- 2. Is there a .env? ------------------------------------------------
	if [ -e .env ] && [ "$YES" = 0 ]; then
		if ! confirm "There is already a .env in this folder. Update it? (only OCICAT_DOMAIN and ACME_EMAIL change, and a copy is saved first as .env.bak-<date>)"; then
			fail "The .env was not touched. To just start with it: docker compose up -d"
		fi
	fi

	# --- 3. Domain ----------------------------------------------------------
	if [ "$DOMAIN_GIVEN" = 1 ]; then
		DOMAIN="$(normalize_domain "$DOMAIN")"
		valid_domain "$DOMAIN" || usage_error "\"$DOMAIN\" is not a valid domain name (example: boards.example.com)."
	else
		while :; do
			ask "Domain Ocicat will be opened with (for example boards.example.com): "
			DOMAIN="$(normalize_domain "$REPLY")"
			if valid_domain "$DOMAIN"; then break; fi
			say "\"$REPLY\" is not a valid domain name. Type only the name, without spaces (and not an IP address)."
		done
	fi

	# --- 4. Does it resolve? ------------------------------------------------------
	rc=0
	resolves "$DOMAIN" || rc=$?
	case "$rc" in
		0) ;;
		3) say "Warning: could not check DNS (there is no getent, nslookup or host). Going on." ;;
		*)
			say "The domain $DOMAIN does not resolve yet: no DNS server knows it, or it does not point at this server."
			say "Caddy cannot request the certificate until the A record of the domain points here."
			if [ "$YES" = 1 ]; then
				say "Going on (--yes)."
			elif ! confirm "Continue anyway?"; then
				fail "Stopping without changing anything. Once the domain points at this server, run the assistant again."
			fi ;;
	esac

	# --- 5. Email (optional) -----------------------------------------------
	if [ "$EMAIL_GIVEN" = 1 ]; then
		valid_email "$EMAIL" || usage_error "\"$EMAIL\" does not look like a valid email."
	elif [ "$YES" = 0 ]; then
		while :; do
			ask "Email for the certificate notices (optional, press Enter to leave it empty): "
			EMAIL="$REPLY"
			if [ -z "$EMAIL" ]; then break; fi
			if valid_email "$EMAIL"; then break; fi
			say "\"$EMAIL\" does not look like a valid email."
		done
	fi

	# --- 6. .env ------------------------------------------------------------
	# With an existing .env only these keys change: the rest (S3, mail,
	# OCICAT_IMAGE...) stays as it was.
	if [ -e .env ]; then
		BAK=".env.bak-$(date +%Y%m%d-%H%M%S)"
		( umask 077; cp .env "$BAK" ) || fail "Could not save the copy of .env."
		say "The previous .env is now in $BAK."
		EXISTING=1
	else
		EXISTING=0
	fi
	(
		umask 077
		if [ "$EXISTING" = 0 ]; then
			if [ -f .env.example ]; then cp .env.example .env; else : > .env; fi
		fi
		set_key .env OCICAT_DOMAIN "$DOMAIN"
		if [ "$EXISTING" = 0 ] || [ -n "$EMAIL" ]; then set_key .env ACME_EMAIL "$EMAIL"; fi
		if [ -n "${OCICAT_IMAGE:-}" ]; then set_key .env OCICAT_IMAGE "$OCICAT_IMAGE"; fi
	) || fail "Could not write .env."
	chmod 600 .env
	say "Wrote .env (only its owner can read it)."

	# --- 7. Start -----------------------------------------------------------
	say "Starting Ocicat (the first time it downloads the images; it may take a few minutes)..."
	if ! docker compose up -d < /dev/null; then
		fail "Could not start. If the Ocicat image cannot be downloaded (or you have no network access to ghcr.io), build one locally from the root of the source (docker build -t ocicat:local --build-arg OCICAT_VERSION=local .) and set OCICAT_IMAGE=ocicat:local in .env; then run docker compose up -d"
	fi

	# --- 8. Wait for health ------------------------------------------------
	say "Waiting for https://$DOMAIN to answer (up to $WAIT_SECONDS s)..."
	waited=0
	healthy=0
	while [ "$waited" -lt "$WAIT_SECONDS" ]; do
		if curl -fsS --max-time 5 "https://$DOMAIN/api/v1/health" 2>/dev/null | grep -q '"ok":true'; then healthy=1; break; fi
		sleep "$INTERVAL"
		waited=$((waited + INTERVAL))
	done

	if [ "$healthy" = 0 ]; then
		say "" >&2
		say "Ocicat did not answer within $WAIT_SECONDS seconds at https://$DOMAIN. The three most likely causes:" >&2
		say "  1. DNS points somewhere else: the A record of $DOMAIN must hold the IP of this server." >&2
		say "  2. Ports 80 and 443 are closed in the firewall or in your provider's panel (Caddy needs them to request the certificate)." >&2
		say "  3. The Cloudflare proxy is on (orange cloud): set it to \"DNS only\" (grey cloud) and leave it like that (docs/install/troubleshooting.md explains why)." >&2
		say "" >&2
		say "To see what Caddy says:" >&2
		say "  docker compose logs caddy --tail 50" >&2
		exit 1
	fi

	# --- 9. Done ------------------------------------------------------------
	say ""
	say "Ocicat is running."
	LINK="$(docker compose logs ocicat 2>/dev/null | grep 'To set up Ocicat, open:' | tail -n 1 | sed 's/^.*\(To set up Ocicat, open:\)/\1/')"
	if [ -n "$LINK" ]; then
		say "$LINK"
		say "(That link works once and changes if Ocicat restarts. Open it now to create the first account.)"
	else
		say "This installation is already set up. Go to https://$DOMAIN"
		say "(If it is new and you do not see the link, look for it with docker compose logs ocicat)"
	fi
	say "MCP address for claude.ai: https://$DOMAIN/mcp"
}

main "$@"
