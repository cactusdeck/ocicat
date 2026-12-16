[English](../../install/platforms.md)

# Instalar en Coolify, Easypanel o Railway

Estas plataformas ya ponen su propio https delante de tus aplicaciones, así que **no necesitas Caddy ni el asistente**. Ocicat se despliega solo, con el archivo `deploy/docker-compose.platform.yml` o directamente con la imagen.

> Todavía no hay plantillas de un clic para estas plataformas: sigue esta guía a mano, con la imagen publicada `ghcr.io/cactusdeck/ocicat:1.0`.

## Lo que hace falta en las tres

Una nota de vocabulario: un **volumen** es una carpeta que la plataforma guarda aparte del contenedor, para que los datos sobrevivan cuando el contenedor se recrea.

1. **La imagen**: `ghcr.io/cactusdeck/ocicat:1.0` o una construida por ti ([construir la imagen](README.md#construir-la-imagen-desde-el-código)) y subida a un registro al que tu plataforma tenga acceso.
2. **Un volumen montado en `/data`**. Ahí Ocicat guarda la base de datos, la clave de cifrado, los adjuntos y las copias. **Sin volumen pierdes todo al recrear el contenedor.** Un solo volumen para todo `/data`; no montes `files/` ni `backups/` por separado.
3. **`OCICAT_PUBLIC_URL`**: la dirección https con la que la gente abre Ocicat, por ejemplo `https://tablero.miempresa.com`. Sin ruta ni barra final y siempre con `https://`.
4. **El dominio apuntando al puerto 3000** del contenedor (Ocicat escucha en el 3000).
5. Las demás variables que uses (correo, Google, S3…) están en [Configuración](configuration.md).

La comprobación de salud es `GET /api/v1/health` en el puerto 3000 (responde `{"ok":true}`).

## Con `docker-compose.platform.yml`

Los nombres de los menús de cada plataforma cambian con el tiempo; si no encuentras uno, busca su equivalente.

El archivo trae Ocicat solo, con el volumen en `/data` y las variables ya conectadas. La variable `OCICAT_PUBLIC_URL` es obligatoria: la plataforma se negará a arrancar sin ella. Define también `OCICAT_TRUST_PROXY=1`: el proxy de la plataforma es la única forma de llegar al contenedor, porque este archivo no abre ningún puerto hacia fuera. Si queda vacía, Ocicat se comporta igual detrás de una plataforma, ya que su proxy se conecta desde una red privada. En los dos casos Ocicat cree la cabecera `X-Forwarded-For` de lo que llegue al puerto 3000, así que no abras ese puerto a nada que no sea el proxy de la plataforma (ver [Configuración](configuration.md#ocicat_trust_proxy)).

### Coolify

1. Crea un recurso nuevo de tipo **Docker Compose** y pega el contenido de `docker-compose.platform.yml` (o apúntalo al repositorio donde lo tengas).
2. En las variables de entorno del recurso, define `OCICAT_PUBLIC_URL`. Si usas una imagen construida por ti, define también `OCICAT_IMAGE` con el nombre de tu imagen ya subida a un registro al que Coolify tenga acceso.
3. Asigna el dominio al servicio `ocicat` con el puerto `3000`.
4. Despliega. Coolify pide el certificado por ti.

### Easypanel

1. Crea un servicio **Compose** y pega `docker-compose.platform.yml`.
2. Define `OCICAT_PUBLIC_URL` en el entorno del servicio. Si usas una imagen construida por ti, define también `OCICAT_IMAGE` con el nombre de tu imagen ya subida a un registro al que Easypanel tenga acceso.
3. En **Dominios**, añade tu dominio apuntando al servicio `ocicat`, puerto `3000`.
4. Despliega.

### Railway

1. Crea un servicio desde la imagen `ghcr.io/cactusdeck/ocicat:1.0` (o desde tu propia imagen subida a un registro, o desde un repositorio con el `Dockerfile`).
2. Añade un **volumen** montado en `/data`.
3. Define `OCICAT_PUBLIC_URL` con tu dominio https (el dominio propio que añadas en Railway, no el temporal, si quieres que los enlaces sean estables).
4. En **Networking**, deja el puerto en `3000`.
5. Despliega.

## Solo con la imagen

Si prefieres no usar el archivo de Compose, crea la aplicación a partir de la imagen y define lo mismo: volumen en `/data`, `OCICAT_PUBLIC_URL`, puerto `3000`. No cambies `OCICAT_DATA_DIR` ni `OCICAT_IN_DOCKER`: la imagen ya los pone bien.

## Después de desplegar

- Mira el registro del servicio: en una instalación nueva aparece la línea `To set up Ocicat, open: https://…/setup?token=…`. Ábrela para crear la primera cuenta ([Primer ingreso](README.md#primer-ingreso)).
- Las copias de seguridad dependen de cómo la plataforma te deja ejecutar comandos dentro del contenedor: la orden es `ocicat backup` (ver [Copias y actualizaciones](backups-and-upgrades.md)). Además, activa las copias de volumen de la plataforma si las ofrece.
