[English](../../install/troubleshooting.md)

# Problemas frecuentes

Empieza siempre por mirar lo que dicen los registros (en la carpeta `deploy/`):

```sh
docker compose logs ocicat
docker compose logs caddy --tail 50
```

## El asistente dice que Ocicat no responde

Las tres causas más probables, por orden:

1. **El DNS apunta a otro sitio.** El registro A de tu dominio tiene que llevar la IP de este servidor. Cambios recientes tardan en extenderse (de minutos a unas horas).
2. **Los puertos 80 y 443 están cerrados.** Caddy los necesita para pedir y renovar el certificado. Ábrelos en el cortafuegos del servidor y en el panel de tu proveedor, si lo tiene. Comprueba también que otro programa (otro servidor web) no los está usando.
3. **El proxy de Cloudflare está activado** (nube naranja). Ponlo en «solo DNS» (nube gris) y **déjalo así**. Con el proxy activado, Caddy ve las direcciones de Cloudflare en lugar de las de cada persona, y Ocicat limita los intentos de inicio de sesión por dirección: todas las personas que entran por el mismo punto de Cloudflare comparten un límite, y alguien que falle a propósito puede dejarlas fuera. Activarlo exige antes configurar en el `Caddyfile` las direcciones de Cloudflare como proxies de confianza (`trusted_proxies`), algo que esta guía no cubre.

## El certificado no se emite

Mira `docker compose logs caddy --tail 50`: Caddy cuenta qué falló. Las causas casi siempre son las de arriba. Caddy reintenta solo, pero los proveedores de certificados limitan los intentos fallidos: no reinicies sin parar; arregla la causa y espera.

Si cambias el dominio en `.env`, aplica con `docker compose up -d`.

## El navegador dice que el certificado no es de confianza

Con un dominio real, Caddy usa certificados públicos y no debería pasar: mira la causa en el registro de Caddy. Solo en pruebas locales (un dominio como `localhost`) Caddy firma con su propia autoridad interna, y el navegador la desconoce.

## El MCP no conecta desde claude.ai

El MCP es la conexión que deja a un asistente de IA usar Ocicat (leer y crear tareas); su dirección es la de tu Ocicat terminada en `/mcp`.

- La dirección es `https://<tu dominio>/mcp`, con `/mcp` al final y `https`.
- Tiene que ser **alcanzable desde internet**: claude.ai se conecta desde sus servidores, no desde tu ordenador. Un Ocicat en una red privada o en `localhost` no sirve.
- El certificado tiene que ser válido y público (ver arriba).
- Tras añadir el conector, claude.ai te lleva a Ocicat para que inicies sesión y autorices. Si esa página no abre, revisa que `OCICAT_PUBLIC_URL` es exactamente la dirección con la que entras: las direcciones del inicio de sesión se construyen con ella.
- Si usas Cloudflare, déjalo en «solo DNS» (ver arriba); con el proxy activado, además, comprueba que no recomprime ni retiene `/mcp`.

## «Cannot write to OCICAT_DATA_DIR (/data)»: el volumen tiene permisos que no son

El contenedor sale con el código 1 y el mensaje termina con la orden que lo arregla. Pasa cuando la carpeta del volumen tiene a root de dueño (por ejemplo, un volumen creado a mano o restaurado). Ocicat no corre como root: su usuario es el `10001`. Ejecuta lo que dice el mensaje:

```
sudo chown -R 10001:10001 <carpeta del volumen>
```

y arranca de nuevo con `docker compose up -d`. Si usas un volumen de Docker normal (`ocicat-data`), no debería hacer falta.

## Ocicat se reinicia sin parar

Mira `docker compose logs ocicat`: dice por qué sale. Las causas habituales:

- **Una variable mal escrita**: el mensaje dice cuál y cómo corregirla.
- **S3 mal configurado**: el mensaje empieza por «Cannot use the S3 storage» y dice el código ([Configuración](configuration.md#almacenamiento-s3)).
- **Una restauración interrumpida**: «A restore was interrupted half-way…». El contenedor se reinicia en bucle hasta que lo resuelvas: ver [Restauración interrumpida](backups-and-upgrades.md#restauración-interrumpida-el-archivo-restore-in-progress).
- **Base de una versión más nueva**: has bajado de versión. Vuelve a la versión anterior o restaura una copia.

## La instalación no pide enlace de configuración

Si `OCICAT_PUBLIC_URL` es una dirección `localhost` (o `127.0.0.1`), Ocicat **no pide** el enlace de configuración y cualquiera que llegue a esa dirección puede crear la primera cuenta. Está pensado solo para desarrollo en tu propio ordenador, así que Ocicat escucha entonces solo en `127.0.0.1` y las demás máquinas de tu red no llegan a él. En la imagen de Docker escucha en todas las interfaces dentro del contenedor, y el puerto publicado decide quién llega: publícalo en `127.0.0.1` (`-p 127.0.0.1:3000:3000`), no en todas las direcciones de tu máquina. **Nunca expongas una instalación `localhost` a internet.** En un servidor, usa siempre tu dominio con https.

La instalación con Caddy (`deploy/docker-compose.yml`) es distinta: Caddy publica los puertos 80 y 443 en todas las direcciones de la máquina, y el contenedor de la aplicación es la imagen de Docker, así que no se limita a `127.0.0.1`. Con `OCICAT_DOMAIN=localhost`, cualquiera que llegue a esta máquina por la red y ponga `localhost` como nombre de host en la petición (cualquier herramienta HTTP puede) llega a Ocicat sin enlace de configuración y puede crear la primera cuenta. No uses `OCICAT_DOMAIN=localhost` en una máquina a la que llegan otros equipos; usa tu dominio, o bloquea los puertos 80 y 443 desde la red hasta que exista la primera cuenta.

Si no ves la línea `To set up Ocicat, open:` en una instalación con dominio, es que ya está configurada (la línea solo sale mientras falta crear la primera cuenta), o que el registro es largo: búscala con `docker compose logs ocicat`.

## Un webhook a una dirección que no responde ralentiza Ocicat

Un webhook es un aviso que Ocicat envía a otra dirección web cuando algo cambia. Si apunta a un nombre cuyo DNS nunca contesta, Ocicat deja de esperar a los 5 segundos, pero el sistema sigue ocupando uno de sus «carriles» internos (hilos) para buscar nombres con esa consulta. Varios a la vez pueden ralentizar los inicios de sesión y el acceso al disco. Es raro. La solución es **corregir la dirección del webhook**. Como ajuste avanzado, puedes dar más hilos a Node poniendo en `.env`:

```
UV_THREADPOOL_SIZE=8
```

## Un webhook hacia otro servicio de tu red es rechazado

Por seguridad, Ocicat no envía webhooks a direcciones privadas, a `http://` ni a sí mismo (incluido su propio dominio público). Una dirección de la red de Docker, como `caddy`, cuenta como privada. Quien administra la instalación puede marcar una dirección como «red local» si de verdad quiere permitirla; quien no administra solo ve «No se puede usar esa dirección».

## Se me llena el disco

Ocicat rechaza subir archivos cuando queda menos de `OCICAT_MIN_FREE_MB` libre (512 MB por defecto) y avisa. Libera espacio, borra copias viejas de `/data/backups` o `/data/before-restore-*` que ya no necesites, o pasa los adjuntos a S3 ([Configuración](configuration.md#pasar-de-disco-a-s3)).

## Alguien no puede entrar: «Demasiados intentos»

Ocicat frena los inicios de sesión fallidos repetidos. Cada límite responde «Demasiados intentos» (429) hasta que pasa su tiempo; nadie tiene que desbloquear nada:

- **5 fallos de una cuenta desde una dirección**, cada 15 minutos. Esa cuenta puede seguir entrando desde otra dirección.
- **100 fallos desde una dirección**, sean de las cuentas que sean, cada 15 minutos. Los inicios de sesión correctos no cuentan, ni los intentos que ya rechazó otro de estos límites, así que a una oficina detrás de una sola dirección no la frena su propia gente.
- **30 fallos de una cuenta desde todas las direcciones juntas**, cada 5 minutos. Frena a quien prueba contraseñas desde muchas direcciones a la vez. Mientras dura, la cuenta tampoco puede entrar desde ninguna dirección, como mucho 5 minutos después de que paren los intentos. Solo desde sitios nuevos, eso sí: una red (un /24 de IPv4 o un /48 de IPv6) desde la que la cuenta entró bien en los últimos 30 días queda fuera de este límite (salvo los intentos que el primero no puede contar, ver más abajo), así que su dueño puede seguir entrando desde casa o la oficina. Como efecto secundario, alguien en esa red que nunca llega a este límite puede deducir que la cuenta ha entrado desde ahí. Ocicat guarda esa lista en memoria: tras un reinicio, cada red vuelve a contar como nueva hasta el siguiente inicio de sesión correcto desde ella. Estos contadores por cuenta son una tabla fija de 65.536 que nunca suelta uno para hacer sitio a otros, por muchas cuentas o redes que se cuenten; dos cuentas que coinciden por azar en un contador comparten su límite.
- **1.000 direcciones contadas desde una misma red** (un /24 de IPv4 o un /48 de IPv6) en cada límite por dirección, y 1.000 pares de cuenta y dirección en el primero. A partir de ahí, las direcciones nuevas de esa red reciben «Demasiados intentos» hasta que terminen las más antiguas; las demás redes no se ven afectadas. Un par nuevo, en cambio, pasa sin contar en el primer límite: el intento cuenta en el de 30 por cuenta, también desde una red desde la que la cuenta ya entró, así que esos intentos no pasan de 30 cada 5 minutos. Cuando muchas redes juntas llenan un límite (50.000 contadores), la red con más contadores suelta el más antiguo, lo que termina esa cuenta antes de tiempo: quien tiene 50 redes o más puede reiniciar así los contadores por dirección de sus propias direcciones, pero nunca el de la cuenta.

La dirección es la que ve Ocicat según [`OCICAT_TRUST_PROXY`](configuration.md#ocicat_trust_proxy): si no confía en tu proxy, todos comparten la dirección del proxy y sus límites, así que 100 fallos entre toda tu gente impiden entrar a todos durante 15 minutos.
