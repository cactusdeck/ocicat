[English](../../install/README.md)

# Instalar Ocicat

Ocicat es un tablero de tareas que instalas en tu propio servidor. Estas guías te llevan de un servidor vacío a un Ocicat funcionando con https, paso a paso y sin dar nada por sabido.

Términos que usan estas guías, con su nombre en la interfaz en inglés:

| Término  | En inglés |
| -------- | --------- |
| espacio  | workspace |
| proyecto | project   |
| tarea    | task      |
| ciclo    | cycle     |
| hito     | milestone |
| etiqueta | label     |
| épica    | epic      |
| tablero  | board     |
| bandeja  | inbox     |
| licencia | license   |

- **Esta página**: requisitos, instalación y primer ingreso.
- [Plataformas](platforms.md): Coolify, Easypanel y Railway.
- [Sin Docker](without-docker.md): Node 22 como servicio (systemd o PM2) detrás de Caddy o Nginx.
- [Copias y actualizaciones](backups-and-upgrades.md): cómo guardar tus datos y cómo subir de versión.
- [Configuración](configuration.md): correo, entrar con Google o GitHub, almacenamiento S3 y el resto de ajustes.
- [PostgreSQL](postgresql.md): usar un servidor PostgreSQL en lugar del archivo SQLite, y cómo copiarlo.
- [Problemas frecuentes](troubleshooting.md): qué mirar cuando algo no funciona.
- [Licencia y módulo](../license.md): la clave de licencia y el módulo firmado que se suben en Administración.
- Cuando Ocicat ya funciona, las guías de integraciones: [Webhooks](../integrations/webhooks.md), [GitHub](../integrations/github.md), [Importar desde Jira, Linear y Trello](../integrations/import.md) y [Exportar](../integrations/export.md).

## Qué necesitas

1. **Un servidor (VPS)** con al menos **1 GB de memoria** y Linux. Ocicat en reposo usa unos 90 MB de memoria (medido dentro del contenedor); el resto es para el sistema y para Docker.
2. **Un dominio** (o un subdominio, como `tablero.miempresa.com`) con un **registro A** (la entrada de DNS que une un nombre con una dirección IP; se crea en el panel de tu proveedor de dominio) que apunte a la dirección IP del servidor. Hazlo antes de instalar: el certificado https se pide al arrancar y necesita que el dominio ya llegue al servidor.
3. **Docker** con el plugin Compose. Si no lo tienes, el asistente de instalación te ofrece instalarlo.
4. Los **puertos 80 y 443** libres en el servidor y abiertos en el cortafuegos (y en el panel de tu proveedor, si tiene uno).

> **Antes de empezar:** el asistente descarga solo la imagen publicada (`ghcr.io/cactusdeck/ocicat`). Para usar una imagen construida por ti, constrúyela con [Construir la imagen desde el código](#construir-la-imagen-desde-el-código) **antes** de ejecutar el asistente, y pásasela así: `OCICAT_IMAGE=ocicat:local sh install.sh` (el asistente la guarda en `.env`). Con `sudo`, el orden es `sudo OCICAT_IMAGE=ocicat:local sh install.sh`.

## Instalación con el asistente (lo más fácil)

En el servidor, entra en la carpeta `deploy/` del código de Ocicat y ejecuta:

```sh
sh install.sh
```

El asistente:

1. Comprueba que Docker y `docker compose` funcionan. Si faltan, te ofrece el instalador oficial (`https://get.docker.com`) y **solo lo ejecuta si respondes que sí** (`y` o `yes`: el asistente habla en inglés).
2. Te pide el dominio. Puedes escribirlo como quieras (`https://Tablero.MiEmpresa.com/`): lo deja en `tablero.miempresa.com`.
3. Comprueba que el dominio resuelve. Si no, te avisa y te pregunta si sigues.
4. Te pide un correo para los avisos del certificado (opcional).
5. Escribe el archivo `.env` (solo legible por su dueño) y arranca Ocicat con `docker compose up -d`.
6. Espera hasta 2 minutos a que `https://<tu dominio>/api/v1/health` responda.
7. Te enseña el **enlace de configuración** y la dirección del MCP (la que usarás para conectar un asistente de IA; más abajo se explica).

Si ya existe un `.env`, te pregunta antes de tocarlo, guarda el anterior como `.env.bak-<fecha>` y **cambia solo** `OCICAT_DOMAIN` y `ACME_EMAIL`: el resto de tus ajustes (correo, S3, imagen…) se queda como estaba.

El asistente lee tus respuestas del terminal, así que también puedes ejecutarlo con `curl … | sh` desde la carpeta `deploy/`; pero necesita `docker-compose.yml` y `Caddyfile` en esa carpeta, así que lo normal es ejecutarlo desde ella con `sh install.sh`.

Para automatizarlo (sin preguntas):

```sh
sh install.sh --domain tablero.miempresa.com --email yo@miempresa.com --yes
```

Con `--yes` el asistente nunca instala Docker por su cuenta y, si ya hay un `.env`, lo guarda como copia y cambia solo esas dos claves.

Si algo falla, el asistente dice las tres causas más probables (DNS que apunta a otro sitio, puertos 80 y 443 cerrados, proxy de Cloudflare activado) y el comando para ver qué dice Caddy. Más detalle en [Problemas frecuentes](troubleshooting.md).

## Instalación a mano

Lo mismo que hace el asistente, sin él. En la carpeta `deploy/`:

```sh
cp .env.example .env
```

Abre `.env` y cambia `OCICAT_DOMAIN` por tu dominio, **sin `https://` ni barra final** (por ejemplo `tablero.miempresa.com`). Si quieres, pon un correo en `ACME_EMAIL`. No uses `localhost` como dominio en una máquina a la que llegan otros equipos: Ocicat no pediría entonces enlace de configuración (mira [Problemas frecuentes](troubleshooting.md#la-instalación-no-pide-enlace-de-configuración)). Luego:

```sh
docker compose up -d
```

Ocicat no abre ningún puerto hacia fuera: solo Caddy (que pone el https) llega a él por la red interna de Docker. Caddy pide el certificado al arrancar.

### La imagen de Ocicat

El `docker-compose.yml` usa la imagen publicada `ghcr.io/cactusdeck/ocicat:1.0` (amd64 y arm64), y `docker compose up -d` la descarga sola. La etiqueta `1.0` sigue cada actualización 1.0.x; pasar a la 1.1 es un cambio que haces tú (mira [Actualizar](backups-and-upgrades.md#actualizar)). Si prefieres construir la imagen tú, mira la sección siguiente.

## Construir la imagen desde el código

En la carpeta raíz del código (la que tiene el `Dockerfile`):

```sh
docker build -t ocicat:local --build-arg OCICAT_VERSION=local .
```

Después, en `deploy/.env`, añade esta línea y arranca como siempre:

```
OCICAT_IMAGE=ocicat:local
```

Construirla tarda unos minutos la primera vez.

## Primer ingreso

En una instalación nueva, Ocicat escribe en su registro una línea como esta:

```
To set up Ocicat, open: https://tablero.miempresa.com/setup?token=…
```

El asistente te la muestra al terminar. Si instalaste a mano, la ves con:

```sh
docker compose logs ocicat
```

Abre ese enlace en el navegador y crea la primera cuenta (será la de administración). Ten en cuenta:

- El enlace es **de un solo uso por arranque**: si Ocicat se reinicia antes de que lo uses, sale otro distinto en el registro.
- Sin ese enlace nadie puede configurar la instalación, aunque conozca la dirección. Así nadie se adelanta a ti si el servidor ya está en internet.
- Una vez creada la cuenta, ya no hace falta.

## Conectar claude.ai (MCP)

MCP es el estándar con el que los asistentes de IA (como Claude) usan herramientas de otras aplicaciones. Con él, el asistente puede leer y crear tareas en tu Ocicat. La dirección es siempre:

```
https://<tu dominio>/mcp
```

En claude.ai, en la configuración de conectores, añade un conector personalizado con esa dirección y autoriza el acceso cuando Ocicat te lo pida iniciando sesión. Los permisos de lo que el asistente puede hacer son los de tu cuenta. Para Claude Desktop, Claude Code, Cursor, VS Code, Windsurf y otros clientes, mira las [guías de MCP](../mcp/README.md).

Si no conecta, mira [Problemas frecuentes](troubleshooting.md#el-mcp-no-conecta-desde-claudeai).
