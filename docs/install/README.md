# Instalar Pulso

Pulso es un tablero de tareas que instalas en tu propio servidor. Estas guías te llevan de un servidor vacío a un Pulso funcionando con https, paso a paso y sin dar nada por sabido.

- **Esta página**: requisitos, instalación y primer ingreso.
- [Plataformas](plataformas.md): Coolify, Easypanel y Railway.
- [Copias y actualizaciones](copias-y-actualizaciones.md): cómo guardar tus datos y cómo subir de versión.
- [Configuración](configuracion.md): correo, entrar con Google o GitHub, almacenamiento S3 y el resto de ajustes.
- [Problemas frecuentes](problemas.md): qué mirar cuando algo no funciona.

## Qué necesitas

1. **Un servidor (VPS)** con al menos **1 GB de memoria** y Linux. Pulso en reposo usa unos 100 MB; el resto es para el sistema y para Docker.
2. **Un dominio** (o un subdominio, como `tablero.miempresa.com`) con un **registro A** que apunte a la dirección IP del servidor. Hazlo antes de instalar: el certificado https se pide al arrancar y necesita que el dominio ya llegue al servidor.
3. **Docker** con el plugin Compose. Si no lo tienes, el asistente de instalación te ofrece instalarlo.
4. Los **puertos 80 y 443** libres en el servidor y abiertos en el cortafuegos (y en el panel de tu proveedor, si tiene uno).

## Instalación con el asistente (lo más fácil)

En el servidor, entra en la carpeta `deploy/` del código de Pulso y ejecuta:

```sh
sh install.sh
```

El asistente:

1. Comprueba que Docker y `docker compose` funcionan. Si faltan, te ofrece el instalador oficial (`https://get.docker.com`) y **solo lo ejecuta si respondes que sí**.
2. Te pide el dominio. Puedes escribirlo como quieras (`https://Tablero.MiEmpresa.com/`): lo deja en `tablero.miempresa.com`.
3. Comprueba que el dominio resuelve. Si no, te avisa y te pregunta si sigues.
4. Te pide un correo para los avisos del certificado (opcional).
5. Escribe el archivo `.env` (solo legible por su dueño) y arranca Pulso con `docker compose up -d`.
6. Espera hasta 2 minutos a que `https://<tu dominio>/api/v1/health` responda.
7. Te enseña el **enlace de configuración** y la dirección del MCP.

Si ya existe un `.env`, te pregunta antes de tocarlo y guarda el anterior como `.env.bak-<fecha>`.

Para automatizarlo (sin preguntas):

```sh
sh install.sh --domain tablero.miempresa.com --email yo@miempresa.com --yes
```

Con `--yes` el asistente nunca instala Docker por su cuenta y, si ya hay un `.env`, lo guarda como copia y escribe uno nuevo.

Si algo falla, el asistente dice las tres causas más probables (DNS que apunta a otro sitio, puertos 80 y 443 cerrados, proxy de Cloudflare activado) y el comando para ver qué dice Caddy. Más detalle en [Problemas frecuentes](problemas.md).

## Instalación a mano

Lo mismo que hace el asistente, sin él. En la carpeta `deploy/`:

```sh
cp .env.example .env
```

Abre `.env` y cambia `PULSO_DOMAIN` por tu dominio, **sin `https://` ni barra final** (por ejemplo `tablero.miempresa.com`). Si quieres, pon un correo en `ACME_EMAIL`. Luego:

```sh
docker compose up -d
```

Pulso no abre ningún puerto hacia fuera: solo Caddy (que pone el https) llega a él por la red interna de Docker. Caddy pide el certificado al arrancar.

### La imagen de Pulso

El `docker-compose.yml` usa la imagen `ghcr.io/cactusdeck/pulso`. **Todavía no está publicada**: se publicará con la versión 1.0, y entonces `docker compose up -d` la descargará sola. Mientras tanto se construye desde el código (siguiente sección).

## Construir la imagen desde el código

En la carpeta raíz del código (la que tiene el `Dockerfile`):

```sh
docker build -t pulso:local .
```

Después, en `deploy/.env`, añade esta línea y arranca como siempre:

```
PULSO_IMAGE=pulso:local
```

Construirla tarda unos minutos la primera vez.

## Primer ingreso

En una instalación nueva, Pulso escribe en su registro una línea como esta:

```
Para configurar Pulso abre: https://tablero.miempresa.com/setup?token=…
```

El asistente te la muestra al terminar. Si instalaste a mano, la ves con:

```sh
docker compose logs pulso
```

Abre ese enlace en el navegador y crea la primera cuenta (será la de administración). Ten en cuenta:

- El enlace es **de un solo uso por arranque**: si Pulso se reinicia antes de que lo uses, sale otro distinto en el registro.
- Sin ese enlace nadie puede configurar la instalación, aunque conozca la dirección. Así nadie se adelanta a ti si el servidor ya está en internet.
- Una vez creada la cuenta, ya no hace falta.

## Conectar claude.ai (MCP)

Pulso habla con asistentes de IA mediante MCP. La dirección es siempre:

```
https://<tu dominio>/mcp
```

En claude.ai, en la configuración de conectores, añade un conector personalizado con esa dirección y autoriza el acceso cuando Pulso te lo pida iniciando sesión. Los permisos de lo que el asistente puede hacer son los de tu cuenta.

Si no conecta, mira [Problemas frecuentes](problemas.md#el-mcp-no-conecta-desde-claudeai).
