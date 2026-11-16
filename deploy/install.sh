#!/bin/sh
# Asistente de instalación de Pulso: comprueba Docker, pide el dominio, escribe
# .env, arranca Pulso con Caddy y espera a que responda por https.
#
#   sh install.sh                      pregunta lo que necesita
#   sh install.sh --domain tablero.miempresa.com --email yo@miempresa.com --yes
#
# Opciones:
#   --domain <dominio>  el dominio (con o sin https://); sin él se pregunta
#   --email <correo>    correo para los avisos del certificado (opcional)
#   --yes               no hace preguntas: continúa si el DNS no responde y, si
#                       ya hay un .env, lo guarda como .env.bak-<fecha> y solo
#                       cambia PULSO_DOMAIN y ACME_EMAIL. Nunca instala Docker.
#
# Las respuestas se leen del terminal (/dev/tty), así que también funciona con
# curl ... | sh. Sin terminal y sin --yes se niega. Todo el código está dentro
# de main, que se llama en la última línea: una descarga cortada no ejecuta nada.
# Si PULSO_IMAGE está en el entorno, se guarda en .env (imagen construida a mano).
#
# Códigos de salida: 0 todo bien, 1 no se pudo instalar o arrancar, 2 uso incorrecto.

set -eu

say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }
usage_error() { say "$*" >&2; say "Uso: sh install.sh [--domain <dominio>] [--email <correo>] [--yes]" >&2; exit 2; }

TTY_PATH="${INSTALL_TTY:-/dev/tty}"
TTY_OPEN=0
REPLY=""

# Abre el terminal (descriptor 3) la primera vez que hay que preguntar.
need_tty() {
	[ "$TTY_OPEN" = 1 ] && return 0
	if ! ( exec 3< "$TTY_PATH" ) 2>/dev/null; then
		say "No hay terminal para hacer preguntas (¿lo estás ejecutando con curl ... | sh sin terminal?)." >&2
		say "Descarga el archivo y ejecútalo con «sh install.sh», o da --domain y --yes." >&2
		exit 2
	fi
	exec 3< "$TTY_PATH"
	TTY_OPEN=1
}

# Pregunta y deja la respuesta en $REPLY; sale con 2 si ya no hay nada que leer.
ask() {
	need_tty
	printf '%s' "$1"
	if ! IFS= read -r REPLY <&3; then
		say ""
		say "No hay respuesta (fin de la entrada). Vuelve a ejecutarlo o usa --domain y --yes." >&2
		exit 2
	fi
}

# Sí/no, por defecto no. Un fin de entrada cuenta como no.
confirm() {
	need_tty
	printf '%s [s/N] ' "$1"
	IFS= read -r REPLY <&3 || REPLY=""
	case "$REPLY" in s|S|si|SI|Si|sí|Sí|SÍ|y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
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
	# Una dirección IP no sirve: el certificado se pide para un nombre.
	case "$d" in *[!0-9.]*) return 0 ;; *) return 1 ;; esac
}

valid_email() {
	case "$1" in
		*[!A-Za-z0-9._%+@-]*|''|@*|*@|*@*@*) return 1 ;;
		*@*.*) return 0 ;;
		*) return 1 ;;
	esac
}

# 0 resuelve, 1 no resuelve, 3 no hay con qué comprobarlo.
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

# Pone CLAVE=valor en el archivo $1: cambia la línea si existe, si no la añade.
# Los valores ya están validados (nada de | ni & ni \ ni saltos de línea).
set_key() {
	file="$1"; key="$2"; value="$3"
	if grep -q "^$key=" "$file"; then
		sed "s|^$key=.*|$key=$value|" "$file" > "$file.new"
		mv "$file.new" "$file"
	else
		# Un .env editado a mano puede no acabar en salto de línea: sin él, la
		# clave nueva se pegaría a la última.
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
				[ $# -ge 2 ] || usage_error "--domain necesita un valor."
				DOMAIN="$2"; shift 2 ;;
			--email)
				[ $# -ge 2 ] || usage_error "--email necesita un valor."
				EMAIL="$2"; shift 2 ;;
			--yes|-y) YES=1; shift ;;
			-h|--help) say "Uso: sh install.sh [--domain <dominio>] [--email <correo>] [--yes]"; exit 0 ;;
			*) usage_error "Opción desconocida: $1" ;;
		esac
	done
	DOMAIN_GIVEN=0; [ -n "$DOMAIN" ] && DOMAIN_GIVEN=1
	EMAIL_GIVEN=0; [ -n "$EMAIL" ] && EMAIL_GIVEN=1
	if [ "$YES" = 1 ] && [ "$DOMAIN_GIVEN" = 0 ]; then usage_error "Con --yes hay que dar también --domain."; fi
	case "$WAIT_SECONDS" in ''|*[!0-9]*) usage_error "INSTALL_WAIT_SECONDS debe ser un número de segundos (recibido «$WAIT_SECONDS»)." ;; esac
	# Va a .env con sed: solo los caracteres de un nombre de imagen.
	case "${PULSO_IMAGE:-}" in *[!A-Za-z0-9._/:@-]*) usage_error "PULSO_IMAGE no parece un nombre de imagen (recibido «$PULSO_IMAGE»): usa letras, números y . _ / : @ -." ;; esac

	# Si $0 no es este archivo (curl ... | sh), se trabaja en la carpeta actual.
	if [ -f "$0" ] && grep -q 'Asistente de instalación de Pulso' "$0" 2>/dev/null; then
		cd "$(dirname "$0")" || fail "No puedo entrar en la carpeta del asistente."
	fi
	if [ ! -f docker-compose.yml ] || [ ! -f Caddyfile ]; then
		fail "No encuentro docker-compose.yml y Caddyfile junto al asistente. Ejecútalo desde la carpeta deploy/ del código de Pulso (cd deploy && sh install.sh)."
	fi

	# --- 1. Docker y curl ---------------------------------------------------
	if ! command -v docker >/dev/null 2>&1; then
		say "Docker no está instalado."
		if ! command -v curl >/dev/null 2>&1; then
			fail "Tampoco está curl, que el asistente necesita. Instala curl y Docker ($INSTALL_CMD) y vuelve a ejecutarlo."
		fi
		if [ "$YES" = 0 ] && confirm "¿Lo instalo ahora con el instalador oficial (https://get.docker.com)? Necesita permisos de administrador."; then
			tmp="$(mktemp)" || fail "No pude crear un archivo temporal."
			if curl -fsSL https://get.docker.com -o "$tmp"; then
				if [ "$(id -u)" = 0 ] || ! command -v sudo >/dev/null 2>&1; then sh "$tmp"; else sudo sh "$tmp"; fi
			else
				rm -f "$tmp"
				fail "No pude descargar el instalador. Instala Docker a mano: $INSTALL_CMD"
			fi
			rm -f "$tmp"
		else
			fail "Instala Docker y vuelve a ejecutar el asistente. El instalador oficial: $INSTALL_CMD"
		fi
		command -v docker >/dev/null 2>&1 || fail "Docker sigue sin estar disponible. Instálalo a mano ($INSTALL_CMD) y vuelve a ejecutar el asistente."
	fi
	command -v curl >/dev/null 2>&1 || fail "Falta curl, que el asistente usa para comprobar que Pulso responde. Instálalo (por ejemplo: sudo apt install curl) y vuelve a ejecutarlo."
	if ! docker compose version >/dev/null 2>&1; then
		fail "Falta «docker compose» (el plugin Compose v2). Con el instalador oficial viene incluido: $INSTALL_CMD"
	fi
	if ! docker info >/dev/null 2>&1; then
		fail "Docker no responde. Comprueba que está en marcha (sudo systemctl start docker) y que tu usuario puede usarlo (sudo sh install.sh, o añádelo al grupo docker)."
	fi

	# --- 2. ¿Hay ya un .env? ------------------------------------------------
	if [ -e .env ] && [ "$YES" = 0 ]; then
		if ! confirm "Ya existe un .env en esta carpeta. ¿Lo actualizo? (solo cambio PULSO_DOMAIN y ACME_EMAIL y guardo antes una copia como .env.bak-<fecha>)"; then
			fail "No he tocado el .env. Si solo quieres arrancar con él: docker compose up -d"
		fi
	fi

	# --- 3. Dominio ---------------------------------------------------------
	if [ "$DOMAIN_GIVEN" = 1 ]; then
		DOMAIN="$(normalize_domain "$DOMAIN")"
		valid_domain "$DOMAIN" || usage_error "«$DOMAIN» no es un nombre de dominio válido (ejemplo: tablero.miempresa.com)."
	else
		while :; do
			ask "Dominio con el que se abrirá Pulso (por ejemplo tablero.miempresa.com): "
			DOMAIN="$(normalize_domain "$REPLY")"
			if valid_domain "$DOMAIN"; then break; fi
			say "«$REPLY» no es un nombre de dominio válido. Escribe solo el nombre, sin espacios (y no una dirección IP)."
		done
	fi

	# --- 4. ¿Resuelve? ------------------------------------------------------
	rc=0
	resolves "$DOMAIN" || rc=$?
	case "$rc" in
		0) ;;
		3) say "Aviso: no pude comprobar el DNS (no hay getent, nslookup ni host). Sigo adelante." ;;
		*)
			say "El dominio $DOMAIN no resuelve todavía: ningún servidor DNS lo conoce, o no apunta a este servidor."
			say "Caddy no podrá pedir el certificado hasta que el registro A del dominio apunte aquí."
			if [ "$YES" = 1 ]; then
				say "Sigo adelante (--yes)."
			elif ! confirm "¿Continúo de todos modos?"; then
				fail "Me detengo sin cambiar nada. Cuando el dominio apunte a este servidor, vuelve a ejecutar el asistente."
			fi ;;
	esac

	# --- 5. Correo (opcional) -----------------------------------------------
	if [ "$EMAIL_GIVEN" = 1 ]; then
		valid_email "$EMAIL" || usage_error "«$EMAIL» no parece un correo válido."
	elif [ "$YES" = 0 ]; then
		while :; do
			ask "Correo para los avisos del certificado (opcional, Enter para dejarlo vacío): "
			EMAIL="$REPLY"
			if [ -z "$EMAIL" ]; then break; fi
			if valid_email "$EMAIL"; then break; fi
			say "«$EMAIL» no parece un correo válido."
		done
	fi

	# --- 6. .env ------------------------------------------------------------
	# Con un .env existente se cambian solo estas claves: el resto (S3, correo,
	# PULSO_IMAGE...) se queda como estaba.
	if [ -e .env ]; then
		BAK=".env.bak-$(date +%Y%m%d-%H%M%S)"
		( umask 077; cp .env "$BAK" ) || fail "No pude guardar la copia de .env."
		say "El .env anterior quedó en $BAK."
		EXISTING=1
	else
		EXISTING=0
	fi
	(
		umask 077
		if [ "$EXISTING" = 0 ]; then
			if [ -f .env.example ]; then cp .env.example .env; else : > .env; fi
		fi
		set_key .env PULSO_DOMAIN "$DOMAIN"
		if [ "$EXISTING" = 0 ] || [ -n "$EMAIL" ]; then set_key .env ACME_EMAIL "$EMAIL"; fi
		if [ -n "${PULSO_IMAGE:-}" ]; then set_key .env PULSO_IMAGE "$PULSO_IMAGE"; fi
	) || fail "No pude escribir el .env."
	chmod 600 .env
	say "Escrito .env (solo lo puede leer su dueño)."

	# --- 7. Arrancar --------------------------------------------------------
	say "Arrancando Pulso (la primera vez descarga las imágenes; puede tardar unos minutos)..."
	if ! docker compose up -d < /dev/null; then
		fail "No se pudo arrancar. Si la imagen de Pulso no se puede descargar (todavía no está publicada), construye una en local desde la raíz del código (docker build -t pulso:local .) y pon PULSO_IMAGE=pulso:local en .env; luego: docker compose up -d"
	fi

	# --- 8. Esperar la salud ------------------------------------------------
	say "Esperando a que https://$DOMAIN responda (hasta $WAIT_SECONDS s)..."
	waited=0
	healthy=0
	while [ "$waited" -lt "$WAIT_SECONDS" ]; do
		if curl -fsS --max-time 5 "https://$DOMAIN/api/v1/health" 2>/dev/null | grep -q '"ok":true'; then healthy=1; break; fi
		sleep "$INTERVAL"
		waited=$((waited + INTERVAL))
	done

	if [ "$healthy" = 0 ]; then
		say "" >&2
		say "Pulso no respondió en $WAIT_SECONDS segundos en https://$DOMAIN. Las tres causas más probables:" >&2
		say "  1. El DNS apunta a otro sitio: el registro A de $DOMAIN debe llevar la IP de este servidor." >&2
		say "  2. Los puertos 80 y 443 están cerrados en el cortafuegos o en el panel de tu proveedor (Caddy los necesita para pedir el certificado)." >&2
		say "  3. El proxy de Cloudflare está activado (nube naranja): ponlo en «solo DNS» (nube gris) y déjalo así (docs/install/problemas.md explica por qué)." >&2
		say "" >&2
		say "Para ver qué dice Caddy:" >&2
		say "  docker compose logs caddy --tail 50" >&2
		exit 1
	fi

	# --- 9. Listo -----------------------------------------------------------
	say ""
	say "Pulso está en marcha."
	LINK="$(docker compose logs pulso 2>/dev/null | grep 'Para configurar Pulso abre:' | tail -n 1 | sed 's/^.*\(Para configurar Pulso abre:\)/\1/')"
	if [ -n "$LINK" ]; then
		say "$LINK"
		say "(Ese enlace es de un solo uso y cambia si Pulso se reinicia: ábrelo ahora para crear la primera cuenta.)"
	else
		say "Esta instalación ya está configurada: entra en https://$DOMAIN"
		say "(Si es nueva y no ves el enlace, búscalo con: docker compose logs pulso)"
	fi
	say "Dirección del MCP para claude.ai: https://$DOMAIN/mcp"
}

main "$@"
