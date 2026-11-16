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
#                       ya hay un .env, lo guarda como .env.bak-<fecha> y escribe uno nuevo.
#                       Nunca instala Docker por su cuenta.
#
# Códigos de salida: 0 todo bien, 1 no se pudo instalar o arrancar, 2 uso incorrecto.

DOMAIN=""
EMAIL=""
YES=0
WAIT_SECONDS="${INSTALL_WAIT_SECONDS:-120}"
INTERVAL=3

say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }
usage_error() { say "$*" >&2; say "Uso: sh install.sh [--domain <dominio>] [--email <correo>] [--yes]" >&2; exit 2; }

while [ $# -gt 0 ]; do
	case "$1" in
		--domain)
			[ $# -ge 2 ] || usage_error "--domain necesita un valor."
			DOMAIN="$2"; shift 2 ;;
		--email)
			[ $# -ge 2 ] || usage_error "--email necesita un valor."
			EMAIL="$2"; shift 2 ;;
		--yes|-y) YES=1; shift ;;
		-h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) usage_error "Opción desconocida: $1" ;;
	esac
done
DOMAIN_GIVEN=0; [ -n "$DOMAIN" ] && DOMAIN_GIVEN=1
EMAIL_GIVEN=0; [ -n "$EMAIL" ] && EMAIL_GIVEN=1
[ "$YES" = 1 ] && [ "$DOMAIN_GIVEN" = 0 ] && usage_error "Con --yes hay que dar también --domain."

cd "$(dirname "$0")" || fail "No puedo entrar en la carpeta del asistente."

# Pregunta y deja la respuesta en $REPLY; sale con 2 si ya no hay nada que leer.
ask() {
	printf '%s' "$1"
	if ! IFS= read -r REPLY; then
		say ""
		say "No hay respuesta (fin de la entrada). Vuelve a ejecutarlo o usa --domain y --yes." >&2
		exit 2
	fi
}

# Sí/no, por defecto no. Un fin de entrada cuenta como no.
confirm() {
	printf '%s [s/N] ' "$1"
	IFS= read -r REPLY || REPLY=""
	case "$REPLY" in s|S|si|SI|Si|sí|Sí|SÍ|y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
}

normalize_domain() {
	printf '%s' "$1" | tr 'A-Z' 'a-z' | sed \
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

# --- 1. Docker --------------------------------------------------------------
INSTALL_CMD="curl -fsSL https://get.docker.com | sh"
if ! command -v docker >/dev/null 2>&1; then
	say "Docker no está instalado."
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
if ! docker compose version >/dev/null 2>&1; then
	fail "Falta «docker compose» (el plugin Compose v2). Con el instalador oficial viene incluido: $INSTALL_CMD"
fi
if ! docker info >/dev/null 2>&1; then
	fail "Docker no responde. Comprueba que está en marcha (sudo systemctl start docker) y que tu usuario puede usarlo (sudo sh install.sh, o añádelo al grupo docker)."
fi

# --- 2. ¿Hay ya un .env? ----------------------------------------------------
if [ -e .env ]; then
	if [ "$YES" = 0 ] && ! confirm "Ya existe un .env en esta carpeta. ¿Lo reemplazo? (guardo una copia como .env.bak-<fecha>)"; then
		fail "No he tocado el .env. Si solo quieres arrancar con él: docker compose up -d"
	fi
fi

# --- 3. Dominio -------------------------------------------------------------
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

# --- 4. ¿Resuelve? ----------------------------------------------------------
resolves() {
	if command -v getent >/dev/null 2>&1; then
		getent hosts "$1" >/dev/null 2>&1; return $?
	fi
	if command -v nslookup >/dev/null 2>&1; then
		nslookup "$1" >/dev/null 2>&1; return $?
	fi
	if command -v host >/dev/null 2>&1; then
		host "$1" >/dev/null 2>&1; return $?
	fi
	return 3
}
resolves "$DOMAIN"
case $? in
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

# --- 5. Correo (opcional) ---------------------------------------------------
if [ "$EMAIL_GIVEN" = 1 ]; then
	valid_email "$EMAIL" || usage_error "«$EMAIL» no parece un correo válido."
elif [ "$YES" = 0 ]; then
	while :; do
		ask "Correo para los avisos del certificado (opcional, Enter para dejarlo vacío): "
		EMAIL="$REPLY"
		[ -z "$EMAIL" ] && break
		valid_email "$EMAIL" && break
		say "«$EMAIL» no parece un correo válido."
	done
fi

# --- 6. .env ----------------------------------------------------------------
if [ -e .env ]; then
	BAK=".env.bak-$(date +%Y%m%d-%H%M%S)"
	( umask 077; cp .env "$BAK" ) || fail "No pude guardar la copia de .env."
	say "El .env anterior quedó en $BAK."
fi
(
	umask 077
	if [ -f .env.example ]; then
		sed -e "s|^PULSO_DOMAIN=.*|PULSO_DOMAIN=$DOMAIN|" -e "s|^ACME_EMAIL=.*|ACME_EMAIL=$EMAIL|" .env.example > .env
	else
		printf 'PULSO_DOMAIN=%s\nACME_EMAIL=%s\n' "$DOMAIN" "$EMAIL" > .env
	fi
) || fail "No pude escribir el .env."
chmod 600 .env
say "Escrito .env (solo lo puede leer su dueño)."

# --- 7. Arrancar ------------------------------------------------------------
say "Arrancando Pulso (la primera vez descarga las imágenes; puede tardar unos minutos)..."
if ! docker compose up -d; then
	fail "No se pudo arrancar. Si la imagen de Pulso no se puede descargar, construye una en local desde la raíz del código (docker build -t pulso:local .) y pon PULSO_IMAGE=pulso:local en .env; luego: docker compose up -d"
fi

# --- 8. Esperar la salud ----------------------------------------------------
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
	say "  3. El proxy de Cloudflare está activado (nube naranja): ponlo en «solo DNS» (nube gris) hasta que haya certificado." >&2
	say "" >&2
	say "Para ver qué dice Caddy:" >&2
	say "  docker compose logs caddy --tail 50" >&2
	exit 1
fi

# --- 9. Listo ---------------------------------------------------------------
say ""
say "Pulso está en marcha."
LINK="$(docker compose logs pulso 2>/dev/null | grep 'Para configurar Pulso abre:' | tail -n 1 | sed 's/^[^P]*//')"
if [ -n "$LINK" ]; then
	say "$LINK"
	say "(Ese enlace es de un solo uso y cambia si Pulso se reinicia: ábrelo ahora para crear la primera cuenta.)"
else
	say "Esta instalación ya está configurada: entra en https://$DOMAIN"
	say "(Si es nueva y no ves el enlace, búscalo con: docker compose logs pulso)"
fi
say "Dirección del MCP para claude.ai: https://$DOMAIN/mcp"
