[English](../../install/backups-and-upgrades.md)

# Copias de seguridad y actualizaciones

Todo lo que Ocicat guarda vive en **un solo volumen**, montado en `/data`. Las copias se hacen con la orden `ocicat backup`, que viene dentro de la imagen. Los comandos de esta guía se ejecutan en la carpeta `deploy/` (donde está tu `docker-compose.yml`).

> **¿Usas PostgreSQL?** Esta guía es para la base SQLite (la de por defecto). Con PostgreSQL, `ocicat backup` no copia la base: se copia con `pg_dump` o con las copias de tu proveedor, y `secret.key` y los archivos con `ocicat backup --files-only`. Los pasos están en [PostgreSQL → Copias de seguridad](postgresql.md#copias-de-seguridad).

## Hacer una copia

Con Ocicat en marcha:

```sh
docker compose exec ocicat ocicat backup
```

Escribe algo como:

```
Backup created in /data/backups/20261116-060236 (492 KB).
```

El nombre de la carpeta (`20261116-060236`) es el **sello** de la copia: año, mes, día, hora, minuto y segundo.

### Qué incluye

- La **base de datos** (`ocicat.db`), con las tareas, las personas, los ajustes y la apariencia.
- La **clave de cifrado** (`secret.key`). Sin ella, los secretos guardados (por ejemplo los de los **webhooks**, los avisos que Ocicat envía a otra dirección web cuando algo cambia) no se pueden leer: Ocicat arranca con una clave nueva y **pausa los webhooks** hasta que cambies sus secretos. Las **integraciones de GitHub** tampoco funcionan: responden `404` a cada aviso de GitHub hasta que uses **Rotar secreto** en cada una (Integraciones → GitHub) y pegues el secreto nuevo en el webhook del repositorio. La **clave de licencia** tampoco se lee: vuelve a pegarla en Administración → Licencia.
- Los **archivos** (`files/`): los adjuntos y los logos, si se guardan en el disco.
- El **módulo** instalado en Administración → Licencia (`extensions/module.ocicatmod`), si hay uno (también con S3: vive en el disco de datos). Al restaurar, el módulo queda como en la copia: si la copia no tenía, el actual se aparta. La clave de licencia va en la base, cifrada con `secret.key`: se lee con el de la misma copia. Ver [Licencia y módulo](../license.md).
- Un `manifest.json` que dice qué lleva la copia, para comprobarla al restaurar.

### Qué no incluye

- **Los adjuntos y los logos guardados en S3.** Si usas almacenamiento S3 ([Configuración](configuration.md#almacenamiento-s3)), la copia solo lleva la base, los ajustes, `secret.key` y el módulo; los adjuntos **y los logos** están en el bucket. **Los archivos del bucket** (el «cubo» donde el servicio S3 guarda los archivos) **hay que copiarlos aparte**, con la herramienta de tu proveedor (versionado del bucket o réplica). La orden te lo recuerda y te dice el bucket y el prefijo.
- Los certificados de Caddy (se vuelven a pedir solos).
- Tu archivo `.env`: guárdalo tú en un sitio seguro, lleva claves.

Ocicat guarda las **7 copias completas más recientes**; las más antiguas se borran solas. Aparte, antes de cada migración al actualizar, guarda una copia de la base (ver más abajo), con un tope propio de 5.

### Solo los archivos: `--files-only`

`ocicat backup --files-only` hace la misma copia **sin la base de datos**: solo `secret.key`, `files/`, el módulo (`extensions/module.ocicatmod`, si hay uno) y `manifest.json` (que dice que es de solo archivos). Es la copia que hace Ocicat cuando la base es PostgreSQL. Las copias `--files-only` se cuentan aparte: Ocicat guarda las 7 más recientes de cada tipo, así que nunca desplazan a las completas. Se restauran con `ocicat restore --files-only <carpeta>`, que solo reemplaza `secret.key`, `files/` y el módulo, y no toca la base.

## Copia diaria automática

Con `cron`, por ejemplo cada día a las 3:00 (edita con `crontab -e`):

```
0 3 * * * cd /ruta/a/ocicat/deploy && docker compose exec -T ocicat ocicat backup >> "$HOME/ocicat-backup.log" 2>&1
```

Cambia `/ruta/a/ocicat/deploy` por la carpeta real. El `-T` es necesario porque `cron` no tiene terminal. Lo ejecuta el `crontab` de un usuario que pueda usar Docker (con `sudo crontab -e`, el de root); el registro queda en la carpeta de ese usuario.

## Sacar la copia del servidor

Las copias viven en el **mismo volumen** que los datos. Si el disco del servidor se pierde, se pierden también. Llévalas a otro sitio con regularidad:

```sh
docker compose cp ocicat:/data/backups/20261116-060236 ./copias/
```

(cambia el sello por el tuyo y crea antes la carpeta `copias`). Después súbela a donde guardes tus copias: otro servidor, un almacenamiento en la nube, tu ordenador. Copia **la carpeta entera**, con `manifest.json`: si falta algo, Ocicat se niega a restaurarla y lo dice.

**Guárdala donde solo tú tengas acceso** (cifrada, si es en la nube): la copia lleva `secret.key`, con la que se leen los secretos guardados (la clave de licencia entre ellos), y la base con las contraseñas (cifradas con hash) de todas las personas.

## Restaurar, paso a paso

Restaurar **reemplaza todo lo que hay ahora** por lo de la copia. Lo que había no se borra: queda aparte (ver el paso 4).

1. **Para Ocicat.** Restaurar con Ocicat encendido está prohibido.

   ```sh
   docker compose stop ocicat
   ```

   Si Ocicat se cortó de golpe (un corte de luz, un `docker kill`), espera 30 segundos antes del paso 2: Ocicat se niega a restaurar si ha latido hace menos de eso. Si el corte fue **durante una migración**, la espera es de hasta 6 horas; el mensaje lo explica y dice qué archivo (`/data/.running`) borrar a mano si estás seguro de que Ocicat no está corriendo.

2. **Restaura** (cambia el sello por el de tu copia):

   ```sh
   docker compose run --rm --no-deps ocicat ocicat restore /data/backups/20261116-060236
   ```

3. **Arranca Ocicat.**

   ```sh
   docker compose start ocicat
   ```

4. **Comprueba** que todo está bien. Lo que había antes quedó en `/data/before-restore-<sello>`, donde el sello es el de **la hora en que restauraste**, no el de la copia. Cuando estés seguro de que no lo necesitas, bórralo:

   ```sh
   docker compose run --rm --no-deps ocicat rm -r /data/before-restore-20261116-071500
   ```

   (cambia el sello por el que tengas en `/data/before-restore-…`; puedes verlo con `docker compose run --rm --no-deps ocicat ls -a /data`).

### Restaurar una copia que tienes fuera del servidor

Es lo que haces en un **servidor nuevo**, o cuando has perdido el volumen. Pon la copia dentro del volumen, dale el dueño correcto y restaura. En un servidor nuevo, primero hay que arrancar Ocicat **una vez** para que existan el contenedor y el volumen; después se para:

```sh
docker compose up -d
docker compose stop ocicat
docker compose run --rm --no-deps ocicat mkdir -p /data/backups
docker compose cp ./copias/20261116-060236 ocicat:/data/backups/vuelta
docker compose run --rm --no-deps --user root ocicat chown -R 10001:10001 /data/backups/vuelta
docker compose run --rm --no-deps ocicat ocicat restore /data/backups/vuelta
docker compose start ocicat
```

El `mkdir` hace falta en un volumen recién creado, donde la carpeta `/data/backups` todavía no existe (sin ella `docker compose cp` falla con «Could not find the file /data/backups»). El `chown` es necesario: `docker compose cp` deja los archivos a nombre de root y Ocicat (que no corre como root) no los podría leer.

### Si Ocicat no deja restaurar

Los mensajes de la orden dicen qué falta. Los más habituales:

- **«Stop Ocicat before restoring»**: haz el paso 1.
- **«The backup is incomplete»**: a la carpeta le falta `secret.key` o algún archivo que su `manifest.json` dice que lleva. Vuelve a copiarla **entera** y, si la subiste con `docker compose cp`, repite el `chown` de arriba (los archivos quedan a nombre de root). **Tus datos actuales no se tocaron.**
- **«Ocicat is migrating the database…»**: espera a que termine, o mira el paso 1 si el servidor murió migrando.
- **«… is a files-only backup»** o **«… is a full backup»**: la carpeta es del otro tipo. Una copia hecha con `--files-only` se restaura con `ocicat restore --files-only <carpeta>`; una completa, sin la opción.

## Restauración interrumpida: el archivo `.restore-in-progress`

Restaurar mueve carpetas dentro de `/data`. Si el proceso se corta a mitad (apagón, disco lleno), deja un archivo, `/data/.restore-in-progress`, que significa «aquí puede haber datos viejos y restaurados mezclados». Mientras exista:

- **Ocicat no arranca.** Dice «A restore was interrupted half-way…». Como el contenedor tiene `restart: unless-stopped`, **se reinicia una y otra vez** hasta que lo resuelvas. No es un bucle mudo: cada intento escribe el mensaje en `docker compose logs ocicat`.
- `ocicat backup` y `ocicat restore` también se niegan.

Cómo arreglarlo, con el contenedor parado (`docker compose stop ocicat`):

1. Lee el archivo, que dice qué está dónde:

   ```sh
   docker compose run --rm --no-deps ocicat cat /data/.restore-in-progress
   ```

   Verás cuatro cosas: `previous` (la carpeta con lo que había antes y ya se apartó), `staging` (la copia preparada), `aside` (lo que ya se apartó) y `placed` (lo que ya se colocó de la copia).
2. Decide con qué quedarte: **la copia** o **lo de antes**. En `/data` tienen que quedar `ocicat.db`, `secret.key` y `files/` **de una sola de las dos carpetas**, sin `ocicat.db-wal` ni `ocicat.db-shm` de la otra. Mueve lo que haga falta con `docker compose run --rm --no-deps ocicat mv …`. No borres nada más hasta comprobarlo.
3. Borra el archivo y arranca:

   ```sh
   docker compose run --rm --no-deps ocicat rm /data/.restore-in-progress
   docker compose start ocicat
   ```

### Deshacer una restauración que ya terminó

Si restauraste y la copia no era la que querías, lo de antes sigue en `/data/before-restore-<sello>`. **Deshacerlo es manual** (no hay una orden para eso ni manifiesto): con Ocicat parado, mueve `ocicat.db`, `secret.key`, `files/` y `database.json` de esa carpeta a `/data` (apartando antes lo que hay ahora) con `docker compose run --rm --no-deps ocicat mv …`. Si no mueves `database.json`, borra el de `/data`: dice de qué base son los archivos y, si no coincide, Ocicat no arranca (ver abajo). Si lo dudas, haz antes una copia de lo que hay ahora.

## La carpeta de datos es de una sola base

`/data/database.json` dice de qué base son los archivos de `/data` (el tipo y un identificador de la instalación; nunca la dirección ni una contraseña). Ocicat lo escribe solo y, si al arrancar la base no coincide (cambiaste entre SQLite y PostgreSQL sobre el mismo volumen, o pusiste otra base), **no arranca**: la limpieza automática borraría como huérfanos todos los adjuntos, logos y fondos. `ocicat restore` lo aparta con lo demás y Ocicat lo vuelve a escribir para la base restaurada. Si de verdad quieres que la carpeta pase a otra base, arranca una vez con `OCICAT_ADOPT_DATABASE=<código>`, con el código de un solo uso que da el mensaje. Al adoptar, Ocicat borra el valor al azar del que sale el código (`/data/.adopt-nonce`): después la variable ya no hace nada, tampoco tras un `ocicat restore` ni si borras `database.json` (toda negativa futura pide un código nuevo), y puedes quitarla. Los detalles están en [PostgreSQL → La carpeta de datos es de una sola base](postgresql.md#la-carpeta-de-datos-es-de-una-sola-base).

## Actualizar

1. Haz una copia (arriba) y sácala del servidor.
2. Descarga la versión nueva y reinicia:

   ```sh
   docker compose pull && docker compose up -d
   ```

3. Mira que arrancó: `docker compose logs ocicat`.

Si la versión nueva trae cambios en la base de datos, **Ocicat guarda antes una copia de la base** (solo con SQLite: con PostgreSQL no hay copia previa, ver [PostgreSQL](postgresql.md#actualizar)) en `/data/backups/` (un archivo `ocicat-<fecha>-pre-<migración>.db`, donde `<migración>` es el nombre de la primera migración pendiente; se conservan las 5 últimas) y luego migra. Lo mismo hace antes de aplicar las migraciones del módulo de Administración → Licencia: esas copias se llaman `ocicat-<fecha>-pre-ext-<id>.db` (con el id del módulo) y tienen **su propio tope de 5**, así que las actualizaciones del módulo nunca borran las copias previas a actualizar Ocicat. Esa copia es solo de la base, no de los adjuntos ni de los logos. Una base de una versión **más nueva** que la de la imagen no se abre: Ocicat se detiene con un mensaje en vez de dañarla.

Con https, la sesión va en `__Host-ocicat_session` ([Cookie de sesión](configuration.md#cookie-de-sesión)). Si cambias `OCICAT_PUBLIC_URL` de `http://` a `https://` o al revés, **todos tienen que volver a iniciar sesión una vez**. Un inicio de sesión con Google o GitHub que esté a medias mientras actualizas (su cookie de estado ahora es `__Host-ocicat_oauth` en https) vuelve como caducado: empiézalo de nuevo.

La etiqueta de la imagen es `1.0` por defecto, así que `docker compose pull` trae cada actualización 1.0.x y nunca una línea nueva por sorpresa. Para fijar una versión exacta, pon `OCICAT_IMAGE=ghcr.io/cactusdeck/ocicat:1.0.0` (o la versión que quieras) en `.env`.

### Pasar de la 1.0 a la 1.1

Una versión menor nueva es un cambio consciente. Cuando se publique la 1.1: lee sus notas en el [registro de cambios](../../../CHANGELOG.md), haz una copia de seguridad, cambia la etiqueta en `.env` (`OCICAT_IMAGE=ghcr.io/cactusdeck/ocicat:1.1`) y ejecuta `docker compose pull && docker compose up -d`. Si usas un módulo firmado (Administración → Licencia), está construido para una línea (por ejemplo la 1.0) y sigue valiendo en toda la 1.0.x; para la 1.1, descarga antes el módulo de la 1.1 y súbelo después de actualizar.
