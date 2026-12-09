[English](../../install/postgresql.md)

# PostgreSQL

Por defecto Ocicat guarda los datos en un archivo SQLite dentro de `/data` y no hace falta nada más. Si prefieres un servidor **PostgreSQL** (por ejemplo, porque tu proveedor ya te da uno con copias automáticas), Ocicat funciona igual con **PostgreSQL 14, 15, 16 o 17**.

Una instalación con PostgreSQL **empieza vacía**: Ocicat no pasa los datos de una instalación SQLite a PostgreSQL. Si ya usas Ocicat con SQLite, sigue con él; pasar de uno a otro todavía no se puede hacer desde Ocicat.

**PostgreSQL usa una carpeta de datos (un volumen `/data`) nueva.** No reutilices la de una instalación SQLite, ni al revés: los adjuntos, logos y fondos de `/data` son de **una** base, y con otra la limpieza los borraría por huérfanos. Ocicat lo impide: se niega a arrancar (ver [La carpeta de datos es de una sola base](#la-carpeta-de-datos-es-de-una-sola-base)).

Hay dos maneras de montarlo:

- **[Con el compose de Ocicat](#con-el-compose-de-ocicat)**: Ocicat, PostgreSQL 16 y Caddy en la misma máquina, con `deploy/docker-compose.postgres.yml`. Lo más sencillo.
- **[Con un PostgreSQL que ya tienes](#con-un-postgresql-que-ya-tienes)** (tuyo o de un proveedor): creas la base y le das a Ocicat su dirección.

## Con el compose de Ocicat

`deploy/docker-compose.postgres.yml` es el mismo `docker-compose.yml` de la [instalación con Caddy](README.md) con un servicio más, `db` (la imagen oficial `postgres:16`, con su propio volumen y una comprobación de salud). Ocicat no arranca hasta que PostgreSQL responde. Ninguno de los dos publica puertos: solo Caddy llega a Ocicat, y solo Ocicat llega a PostgreSQL.

1. En una carpeta `deploy/` **nueva** (no la de una instalación SQLite que ya tengas: el volumen `/data` se llamaría igual y sería el mismo), crea el `.env` como en la instalación normal (`cp .env.example .env` y pon tu dominio en `OCICAT_DOMAIN`).
2. Añade al `.env` estas dos líneas:

   ```sh
   COMPOSE_FILE=docker-compose.postgres.yml
   POSTGRES_PASSWORD=pega-aquí-la-clave
   ```

   `COMPOSE_FILE` hace que **todas** las órdenes `docker compose` de las guías usen este archivo sin tener que escribir `-f`. Para la clave, genera una con:

   ```sh
   openssl rand -hex 24
   ```

   **Solo letras y números**: la clave va dentro de la dirección de la base y un `@`, `/` o `:` la rompería. Si quieres otro usuario u otro nombre de base, pon también `POSTGRES_USER` y `POSTGRES_DB` (por defecto `ocicat` los dos) **antes del primer arranque**: PostgreSQL los usa solo al crear su volumen.

3. Arranca:

   ```sh
   docker compose up -d
   ```

El compose arma él solo `OCICAT_DATABASE_URL` (`postgres://ocicat:<clave>@db:5432/ocicat`): no la escribas en el `.env`. Comprueba que Ocicat usa PostgreSQL:

```sh
docker compose exec ocicat node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>r.text()).then(console.log)"
```

Tiene que responder `{"ok":true,"database":"postgres"}`.

**El volumen `/data` sigue haciendo falta**: ahí viven `secret.key` (la clave con la que se cifran los secretos guardados), los adjuntos y logos (`files/`) y las copias que hace `ocicat backup --files-only`.

## Con un PostgreSQL que ya tienes

### Crear la base

Ocicat necesita **una base para él solo** y un usuario que sea **su dueño**. Conectado a tu servidor como administrador (con `psql` o la consola de tu proveedor):

```sql
CREATE ROLE ocicat LOGIN PASSWORD 'una-clave-larga';
CREATE DATABASE ocicat OWNER ocicat;
```

- **Que el usuario sea el dueño (`OWNER`) de la base es obligatorio desde PostgreSQL 15**: desde esa versión, en el esquema `public` solo puede crear tablas el dueño de la base. Con otro usuario, Ocicat no arranca («permission denied for schema public»).
- Ocicat crea sus tablas en el esquema **`public`**, que existe en toda base nueva. No lo borres ni lo renombres, y no cambies el `search_path` del usuario: las tablas se nombran entre sí con ese esquema.
- No hace falta ser superusuario ni instalar extensiones.

Si tu proveedor crea la base por ti desde su panel, normalmente el usuario que te da ya es su dueño. Si no lo es, pídeselo o crea la base con ese usuario.

### La dirección: `OCICAT_DATABASE_URL`

Pon en el `.env` (o en el panel de variables de tu plataforma):

```sh
OCICAT_DATABASE_URL=postgres://ocicat:una-clave-larga@db.miempresa.com:5432/ocicat
```

Es `postgres://usuario:clave@servidor:puerto/base` (también vale `postgresql://`). Si la clave tiene caracteres especiales, escríbelos codificados: `@` es `%40`, `/` es `%2F`, `:` es `%3A` y `#` es `%23`. Ocicat **nunca** escribe la dirección ni la clave en sus mensajes: cuando algo falla dice solo `servidor:puerto/base`.

Sin `OCICAT_DATABASE_URL` (o vacía), Ocicat usa SQLite. Si quitas la variable en una instalación con PostgreSQL, Ocicat no arranca con un SQLite nuevo sobre su carpeta de datos: ver [La carpeta de datos es de una sola base](#la-carpeta-de-datos-es-de-una-sola-base).

### Cifrar la conexión (TLS)

Si PostgreSQL está en otra máquina, cifra la conexión añadiendo `sslmode` a la dirección:

- `?sslmode=require`: cifra, pero no comprueba el certificado del servidor.
- `?sslmode=verify-full`: cifra **y** comprueba que el certificado es del servidor al que te conectas. Es lo recomendable. Sirve tal cual si el certificado lo firma una autoridad pública.

```sh
OCICAT_DATABASE_URL=postgres://ocicat:una-clave-larga@db.miempresa.com:5432/ocicat?sslmode=verify-full
```

Si tu proveedor usa su propia autoridad (te da un archivo como `ca.pem` o `root.crt`), cópialo al volumen de datos y nómbralo en la dirección:

```sh
docker compose cp ./ca.pem ocicat:/data/ca.pem
```

```sh
OCICAT_DATABASE_URL=postgres://ocicat:una-clave-larga@db.miempresa.com:5432/ocicat?sslmode=verify-full&sslrootcert=/data/ca.pem
```

Algunos proveedores (Neon, por ejemplo) añaden `channel_binding=require` a la dirección que te dan. El cliente de PostgreSQL de Ocicat no hace _channel binding_: Ocicat quita ese parámetro, deja un aviso en el registro y se conecta con la clave (SCRAM-SHA-256) y el cifrado que pida `sslmode`. Otros parámetros que solo entienden las herramientas de PostgreSQL (`gssencmode`, por ejemplo) hacen que PostgreSQL rechace la conexión; el mensaje nombra el parámetro para que lo quites de la dirección.

## La carpeta de datos es de una sola base

La carpeta de datos (`/data`) guarda los archivos de **una** base: los adjuntos, logos y fondos están en `files/` (o en tu bucket S3) y sus filas en la base. Abierta con otra base (SQLite después de PostgreSQL, otra base PostgreSQL, una base nueva y vacía), ninguna fila apuntaría a esos archivos y la limpieza automática los borraría por huérfanos al minuto de arrancar.

Por eso Ocicat apunta en `/data/database.json` de qué base es la carpeta: el tipo (`sqlite` o `postgres`) y un identificador al azar de la instalación, que la base guarda también. **Nunca** la dirección ni la contraseña. Ocicat lo escribe solo en el primer arranque (también en una instalación SQLite que actualiza a esta versión, sin decir nada) y, en cada arranque, **se niega a arrancar** si no coincide:

- La carpeta es de una instalación con SQLite y ahora `OCICAT_DATABASE_URL` apunta a PostgreSQL (por ejemplo, porque activaste `COMPOSE_FILE=docker-compose.postgres.yml` en el `.env` de una instalación SQLite), o al revés: una instalación con PostgreSQL que perdió `OCICAT_DATABASE_URL`. Con `database.json`, Ocicat ni se conecta ni crea un `ocicat.db` nuevo. Si la carpeta es de una instalación SQLite de antes de esta versión (con `ocicat.db` y sin `database.json`), Ocicat abre PostgreSQL para leer su identificador y se niega igual, sin borrar nada.
- La base es otra: su identificador no es el de la carpeta.
- La base es nueva o está vacía (nadie la ha configurado) y ya hay archivos guardados. También sin `database.json`: una instalación nueva, con un volumen nuevo, que usa **el mismo bucket S3 y el mismo prefijo** (`OCICAT_S3_PREFIX`) que otra, o una carpeta en la que se restauraron los archivos con `ocicat restore --files-only` **antes** que la base. Con S3, cada instalación necesita su bucket o su prefijo. Con PostgreSQL, si Ocicat ya arrancó sobre la base que querías restaurar, ya creó sus tablas en ella: vacíala con `dropdb` y `createdb` y restaura el volcado con `pg_restore`, como en [Restaurar](#restaurar), antes de volver a arrancar. Para saber si hay archivos, Ocicat mira solo la primera página del listado del bucket (una petición), nunca el bucket entero.

El mensaje explica qué pasó. Qué hacer:

- **Si te equivocaste**, vuelve a poner la base de antes (o quita `OCICAT_DATABASE_URL`) y arranca.
- **Si quieres una instalación nueva**, usa otra carpeta de datos (otro volumen; con el compose de Ocicat, otra carpeta `deploy/` u otro `COMPOSE_PROJECT_NAME`).
- **Si de verdad quieres que esta carpeta pase a la base nueva**, sabiendo que los archivos de la otra instalación se borrarán, arranca **una vez** con `OCICAT_ADOPT_DATABASE=<código>`, con el código de 12 caracteres que da el mensaje. El código sale de la base que se abre (o, si la carpeta es del otro tipo de base, de la base que nombra la configuración: el archivo SQLite o usuario, servidor, puerto y base de PostgreSQL, sin la contraseña), de lo que dice `database.json` y de un valor al azar que Ocicat guarda en `/data/.adopt-nonce` (solo legible por Ocicat) desde la primera negativa. Las negativas siguientes dan el mismo código mientras ese archivo exista. Al adoptar, Ocicat borra `.adopt-nonce`, reescribe `database.json` para la base que abre y lo dice en el registro. También lo borra en cualquier arranque normal. Así un código ya dado no vuelve a valer nunca: ni si dejas la variable puesta, ni si luego restauras una copia o borras `database.json` y la carpeta vuelve a un estado de antes. Una negativa posterior pide siempre un código nuevo. Cualquier otro valor (`1`, un identificador, un código de otra vez) no adopta nada: Ocicat se niega y da el código correcto. Si Ocicat no puede escribir `.adopt-nonce`, se niega sin dar ningún código hasta que arregles los permisos de la carpeta de datos.

Además, mientras la base no tenga a nadie (antes de la configuración inicial), la limpieza no borra ningún archivo y lo dice una vez en el registro.

`ocicat restore` (con SQLite) aparta `database.json` junto con lo demás: al arrancar, Ocicat lo vuelve a escribir para la base restaurada. Con PostgreSQL, un volcado restaurado con `pg_restore` lleva el identificador de la instalación, así que la carpeta sigue coincidiendo.

## Conexiones: `OCICAT_DATABASE_POOL`

Ocicat abre **10 conexiones** a la vez como máximo, y una más aparte para el bloqueo de abajo. Con `OCICAT_DATABASE_POOL` lo cambias, entre `2` y `50`. Súbelo solo si tienes muchas personas usando Ocicat a la vez y PostgreSQL admite esas conexiones (mira `max_connections` en tu plan); bájalo si tu proveedor te da pocas.

## Un solo Ocicat por base

Ocicat funciona como **un solo proceso**. Al arrancar toma un bloqueo en la base, en una conexión aparte. Un segundo Ocicat con la misma `OCICAT_DATABASE_URL` se niega a arrancar con el mensaje:

> Another Ocicat is already using this database (host:port/database)…

Esto evita que dos servidores escriban a la vez y estropeen los datos. Por eso:

- No escales Ocicat a varias réplicas en tu plataforma: déjalo en **una**.
- Al actualizar, la plataforma tiene que **parar el viejo antes de arrancar el nuevo**: mientras el viejo siga en marcha, el nuevo no arranca.
- La conexión tiene que ser de sesión: directa a PostgreSQL, o a un PgBouncer en modo **«session»**. Los agrupadores en modo «transaction» (PgBouncer en ese modo y otros parecidos) **no se admiten**: reparten las consultas de una sesión entre varias conexiones del servidor y el bloqueo de un solo proceso no se mantendría.

Ocicat prepara las consultas cortas en cada conexión (sentencias preparadas): así cada una cuesta una ida y vuelta en vez de dos. Si entre Ocicat y PostgreSQL hay un agrupador o un proxy que rechaza las sentencias preparadas con nombre, incluso en modo «session», añade `prepare=false` a la dirección y Ocicat no preparará ninguna (no sirve para usar un agrupador en modo «transaction»: ese sigue sin admitirse por el bloqueo):

```
OCICAT_DATABASE_URL=postgres://ocicat:una-clave-larga@db.miempresa.com:5432/ocicat?prepare=false
```

Si la dirección ya lleva otros parámetros, únelos con `&` (`?sslmode=verify-full&prepare=false`).

El bloqueo dura lo que dura esa conexión. Si se corta (PostgreSQL se reinicia, el proveedor hace mantenimiento, se cae la red), Ocicat lo nota al momento o, como mucho, en 30 segundos (lo comprueba cada 30 s) y lo vuelve a pedir en una conexión nueva:

- Si lo consigue, sigue funcionando y lo dice en el registro («Ocicat got the PostgreSQL lock back…»).
- Si PostgreSQL no responde, lo dice en el registro y lo vuelve a intentar tras 1, 2, 4… segundos, hasta cada 30 s, mientras haga falta.
- Si mientras tanto **otro Ocicat** tomó el bloqueo, este se detiene de forma ordenada con el **código de salida 3** («Another Ocicat took the lock…»), para que nunca escriban dos a la vez. Si tu plataforma lo vuelve a arrancar, ese arranque se negará mientras el otro siga en marcha: busca y para el proceso que sobra.

Al arrancar, Ocicat prueba la conexión hasta 3 veces en unos 10 segundos y comprueba la versión: con PostgreSQL 13 o anterior no arranca; con una más nueva que 17 arranca y deja un aviso en el registro. Lo demás está en [Configuración](configuration.md#base-de-datos).

## Copias de seguridad

Con PostgreSQL la copia tiene **dos partes**, y necesitas las dos:

1. **La base de datos**, con `pg_dump` o con las copias automáticas de tu proveedor. `ocicat backup` **no** la copia: si lo ejecutas sin más, te explica cómo hacerlo y termina con el código 2.
2. **`secret.key` y los archivos** (adjuntos y logos), con `ocicat backup --files-only`. Sin `secret.key`, los secretos guardados (webhooks, integraciones de GitHub, la contraseña del correo, la clave de licencia) no se pueden leer.

### Hacer la copia

Con el compose de Ocicat, desde la carpeta `deploy/` y con Ocicat en marcha:

```sh
(umask 077; docker compose exec -T db pg_dump -Fc -U ocicat ocicat > ocicat-$(date +%Y%m%d-%H%M%S).dump)
docker compose exec ocicat ocicat backup --files-only
```

La primera orden deja la base en un archivo `ocicat-<fecha>.dump` en la carpeta en la que estás (si cambiaste `POSTGRES_USER` o `POSTGRES_DB`, cámbialos también aquí). El `umask 077` hace que solo tu usuario pueda leerlo (permisos 0600, como las copias de `ocicat backup`): lleva las contraseñas (cifradas con hash) y los secretos cifrados, entre ellos la clave de licencia: para leerlos hace falta el `secret.key` de la instalación, que va en la copia `--files-only`. La segunda crea `/data/backups/<sello>/` con `secret.key`, `files/`, el módulo de Administración → Licencia (si hay uno) y un `manifest.json`, igual que una copia normal pero sin la base. Ocicat guarda las 7 copias `--files-only` más recientes.

Con un PostgreSQL externo, ejecuta `pg_dump` desde una máquina que llegue al servidor (la versión de `pg_dump` tiene que ser igual o más nueva que la del servidor):

```sh
(umask 077; pg_dump -Fc -h db.miempresa.com -U ocicat -f ocicat-20261116-060236.dump ocicat)
```

`pg_dump` te pide la clave; para un `cron`, guárdala en `~/.pgpass` en vez de escribirla en la orden. Si usas `sslmode`, ponlo delante: `(umask 077; PGSSLMODE=verify-full pg_dump …)`. Si tu proveedor hace copias automáticas (con vuelta a un momento dado), puedes usarlas en lugar de `pg_dump`; la parte de `--files-only` sigue haciendo falta.

Una copia diaria a las 3:00 con `cron` (cambia la ruta por la tuya):

```
0 3 * * * cd /ruta/a/ocicat/deploy && (umask 077; docker compose exec -T db pg_dump -Fc -U ocicat ocicat > "$HOME/ocicat-$(date +\%Y\%m\%d).dump") && docker compose exec -T ocicat ocicat backup --files-only >> "$HOME/ocicat-backup.log" 2>&1
```

Como con SQLite, **saca las copias del servidor** con regularidad y guárdalas donde solo tú tengas acceso: llevan `secret.key` y la base con las contraseñas (cifradas con hash) de todas las personas. Cómo sacar la carpeta de `/data/backups` está en [Copias de seguridad](backups-and-upgrades.md#sacar-la-copia-del-servidor).

### Restaurar

Restaurar la base **reemplaza todo lo que tiene**. Hazlo con Ocicat parado y sobre una base **vacía** (si restauras encima de una base con datos, `pg_restore` falla a mitad).

Con el compose de Ocicat, desde la carpeta `deploy/` (cambia los nombres de archivo y de carpeta por los tuyos):

```sh
docker compose stop ocicat
docker compose exec -T db dropdb -U ocicat ocicat
docker compose exec -T db createdb -U ocicat ocicat
docker compose exec -T db pg_restore --no-owner --exit-on-error -U ocicat -d ocicat < ocicat-20261116-060236.dump
docker compose run --rm --no-deps ocicat ocicat restore --files-only /data/backups/20261116-060236
docker compose start ocicat
```

- `dropdb` borra la base actual. Si prefieres guardarla, haz antes un `pg_dump` de lo que hay.
- `pg_restore` con `--no-owner` deja todo a nombre del usuario de Ocicat, y con `--exit-on-error` se detiene en el primer error en vez de dejar una base a medias sin avisar.
- `ocicat restore --files-only` solo pone `secret.key`, `files/` y el módulo de la copia; lo que había queda en `/data/before-restore-<sello>/`. Se niega con Ocicat en marcha, y también si la carpeta no es una copia `--files-only` (una copia completa de SQLite se restaura con `ocicat restore`, sin la opción).

Con un PostgreSQL externo es lo mismo: para Ocicat, vacía la base (bórrala y créala con el mismo dueño, o crea otra y cambia `OCICAT_DATABASE_URL`), restaura con `pg_restore --no-owner --exit-on-error -h <servidor> -U <usuario> -d <base> <archivo>.dump`, restaura los archivos con `ocicat restore --files-only <carpeta>` y arranca Ocicat.

Usa siempre la base y los archivos **del mismo momento** (las dos copias de la misma noche). Una base más nueva que los archivos tendrá adjuntos que no se encuentran.

## Actualizar

Con SQLite, Ocicat guarda una copia de la base antes de cada migración. **Con PostgreSQL no hay copia previa**: Ocicat actualiza la base directamente y lo dice en el registro. Así que, antes de actualizar, haz la copia de arriba (`pg_dump` y `ocicat backup --files-only`) y luego:

```sh
docker compose pull && docker compose up -d
```

Una base de una versión **más nueva** que la de la imagen no se abre: Ocicat se detiene con un mensaje en vez de dañarla.
