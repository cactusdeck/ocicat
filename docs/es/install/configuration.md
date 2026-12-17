[English](../../install/configuration.md)

# Configuración

Ocicat se configura **con variables de entorno** (el correo también se puede configurar desde la propia aplicación, ver [Correo](#correo)). Con la instalación de Caddy (`deploy/docker-compose.yml`) se ponen en el archivo `.env` de la carpeta `deploy/`; en una plataforma, en el panel de variables. Tras cambiar una, aplica el cambio:

```sh
docker compose up -d
```

Si una variable está mal escrita, Ocicat no arranca y dice en una línea cuál y cómo corregirla (míralo con `docker compose logs ocicat`). Las variables que no uses, déjalas comentadas o ausentes.

## Lo que ya viene puesto

Con `docker-compose.yml` no tienes que tocar estas; se explican para que sepas qué hacen.

| Variable            | Qué hace                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OCICAT_DOMAIN`     | El dominio, sin `https://` ni barra. Lo lee Caddy y el compose lo convierte en `OCICAT_PUBLIC_URL`. Solo en la instalación con Caddy.                                                                                                                                                                                                                                    |
| `ACME_EMAIL`        | Correo para los avisos del certificado. Puede ir vacío. Solo con Caddy.                                                                                                                                                                                                                                                                                                  |
| `OCICAT_IMAGE`      | Imagen de Ocicat. Por defecto `ghcr.io/cactusdeck/ocicat:1.0`. Úsala para fijar una versión exacta (`:1.0.0`) o para una imagen construida en local (`ocicat:local`).                                                                                                                                                                                                    |
| `OCICAT_PUBLIC_URL` | La dirección https con la que la gente abre Ocicat, sin ruta ni barra final (`https://tablero.miempresa.com`). Con Caddy la pone el compose; en una plataforma la defines tú. Se usa para los enlaces de los correos, el MCP, el inicio de sesión con Google o GitHub y para comprobar de dónde vienen las conexiones en vivo. `http://` solo se admite con `localhost`. |
| `PORT`              | Puerto en el que escucha Ocicat dentro del contenedor. Por defecto `3000`. Si lo cambias, el proxy (Caddy o tu plataforma) tiene que apuntar al nuevo.                                                                                                                                                                                                                   |
| `OCICAT_DATA_DIR`   | Carpeta de los datos. La imagen la fija en `/data`. No la cambies.                                                                                                                                                                                                                                                                                                       |
| `OCICAT_WEB_DIR`    | Carpeta de la interfaz web. La imagen la fija en `/app/web`. No la cambies.                                                                                                                                                                                                                                                                                              |
| `OCICAT_IN_DOCKER`  | La pone la imagen; **no la cambies**. Hace que los mensajes de error den pistas de Docker.                                                                                                                                                                                                                                                                               |

## Base de datos

Por defecto Ocicat guarda los datos en un archivo SQLite, `/data/ocicat.db`, y no hace falta configurar nada. Si prefieres un servidor **PostgreSQL** (14 a 17), define `OCICAT_DATABASE_URL`. Una instalación nueva empieza vacía y con **su propia carpeta de datos**: Ocicat no pasa los datos de SQLite a PostgreSQL, y no arranca con una base que no es la de su carpeta de datos (lo apunta en `/data/database.json`) para que la limpieza no borre sus archivos. Cómo crear la base, el compose con PostgreSQL incluido y las copias de seguridad están en la guía [PostgreSQL](postgresql.md).

| Variable                | Qué hace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_DATABASE_URL`   | La base PostgreSQL, como dirección: `postgres://usuario:clave@servidor:5432/ocicat` (también vale `postgresql://`). Para cifrar la conexión añade `?sslmode=require`, o `?sslmode=verify-full` para comprobar además el certificado. Si la clave tiene caracteres especiales (`@`, `/`, `:`, `#`), escríbelos codificados (por ejemplo `@` es `%40`). Vacía o sin definir: SQLite. Otro esquema → Ocicat no arranca.                                                                                                                                                                |
| `OCICAT_DATABASE_POOL`  | Cuántas conexiones abre Ocicat a PostgreSQL a la vez. Por defecto `10`; entre `2` y `50`. Ocicat usa una más, aparte, para el bloqueo que se explica abajo.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `OCICAT_ADOPT_DATABASE` | El código de un solo uso (12 caracteres) que da el mensaje de Ocicat cuando se niega a arrancar con una base que no es la de su carpeta de datos. Con él, la carpeta pasa a ser de la base que se abre (los archivos de la otra instalación se borrarán). Otro valor no adopta nada. El código lleva un valor al azar guardado en `/data/.adopt-nonce` que se borra al adoptar: después ya no hace nada, ni aunque se restaure una copia o se borre `database.json`. Quítala. Ver [La carpeta de datos es de una sola base](postgresql.md#la-carpeta-de-datos-es-de-una-sola-base). |

Al arrancar, Ocicat:

- **Prueba la conexión hasta 3 veces en unos 10 segundos.** Si el servidor no responde, o rechaza el usuario o la contraseña (eso no se reintenta), Ocicat no arranca y dice en una línea a qué servidor (`servidor:puerto/base`) y por qué. **Nunca muestra la dirección completa ni la contraseña.**
- **Toma un bloqueo para ser el único Ocicat de esa base.** Ocicat funciona como un solo proceso: un segundo Ocicat con la misma `OCICAT_DATABASE_URL` se niega a arrancar («Another Ocicat is already using this database») hasta que el primero se detenga. Por eso la conexión tiene que ser de sesión: directa a PostgreSQL o a un PgBouncer en modo «session». Los agrupadores en modo «transaction» no se admiten.
- **Comprueba la versión:** con PostgreSQL 13 o anterior no arranca; con una más nueva que 17 arranca y deja un aviso en el registro.
- **Actualiza la base** si la versión de Ocicat es nueva. Con PostgreSQL **no hace la copia previa** que hace con SQLite (lo dice en el registro): haz tus copias con `pg_dump` o con las del proveedor, y `ocicat backup --files-only` para `secret.key` y los archivos ([PostgreSQL](postgresql.md#copias-de-seguridad)).

`GET /api/v1/health` responde `{"ok":true,"database":"postgres"}` (o `"sqlite"`): dice qué base usa, pero no dónde está. Mientras Ocicat se cierra responde **503**, como el resto de peticiones nuevas.

## Correo

Sirve para las invitaciones, para recuperar la contraseña y para los avisos por correo. Sin correo, Ocicat funciona, pero esas cosas no. Hay dos maneras de configurarlo; usa **una**.

### Desde la pantalla (recomendado)

Entra como administrador de la instalación y abre **Administración → Correo**. Rellena el servidor, el puerto, la seguridad (**TLS** en el puerto 465, **STARTTLS** en el 587, o **ninguna**), el usuario, la contraseña y la dirección y el nombre del remitente, y guarda. El cambio vale desde el siguiente correo, sin reiniciar. Con el botón **«Enviar correo de prueba»** te llega un correo a tu propia dirección y la pantalla dice si salió o qué respondió el servidor (sin mostrar la contraseña).

La contraseña se guarda cifrada con la clave de la instalación (`/data/secret.key`; guárdala junto con las copias) y nunca se vuelve a mostrar: la pantalla solo dice si hay una. Si dejas el campo vacío al guardar, se conserva la anterior. **Quitar la configuración** deja la instalación sin correo.

### Con variables de entorno

Si defines `OCICAT_SMTP_URL`, **manda el entorno**: la pantalla muestra el servidor como «Configurado por el entorno», en solo lectura y sin la contraseña, y no deja guardar otro; el botón de prueba sigue funcionando. Para volver a la pantalla, quita estas variables y reinicia.

| Variable           | Qué hace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_SMTP_URL`  | Servidor de correo, como dirección: `smtps://usuario:clave@smtp.miempresa.com:465` (TLS) o `smtp://usuario:clave@smtp.miempresa.com:587` (STARTTLS, obligatorio: si el servidor no lo ofrece, el correo no sale). Solo con un servidor en esta misma máquina (`localhost`, `127.0.0.1` o `[::1]`, como un capturador de correo de pruebas) `smtp://` envía sin cifrar. Para enviar sin cifrar a un servidor de otra máquina, deja esta variable sin definir y elige **ninguna** en **Administración → Correo**. Tiene que empezar por `smtp://` o `smtps://`; si no, Ocicat no arranca. Si la clave tiene caracteres especiales (`@`, `/`, `:`), escríbelos codificados (por ejemplo `@` es `%40`). |
| `OCICAT_MAIL_FROM` | Remitente: `Ocicat <no-reply@miempresa.com>`. **Obligatoria si pones `OCICAT_SMTP_URL`.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

La dirección no puede llevar opciones que cambien el cifrado: si su consulta (lo que va tras `?`) tiene `secure`, `requireTLS`, `ignoreTLS`, `opportunisticTLS`, `service` o cualquier opción `tls.`, Ocicat no arranca. `smtps://` siempre es TLS y `smtp://` STARTTLS, que es también lo que muestra **Administración → Correo**. Para otro tipo de conexión, deja `OCICAT_SMTP_URL` sin definir y elígelo en **Administración → Correo**.

## Entrar con Google o GitHub

Es opcional. Para cada servicio hacen falta **las dos variables**; si falta una, ese botón no aparece.

| Variable                      | Qué hace                      |
| ----------------------------- | ----------------------------- |
| `OCICAT_GOOGLE_CLIENT_ID`     | ID de cliente de Google.      |
| `OCICAT_GOOGLE_CLIENT_SECRET` | Secreto de cliente de Google. |
| `OCICAT_GITHUB_CLIENT_ID`     | ID de cliente de GitHub.      |
| `OCICAT_GITHUB_CLIENT_SECRET` | Secreto de cliente de GitHub. |

Al crear la aplicación en Google (consola de Google Cloud, «Credenciales», cliente OAuth de tipo «Aplicación web») o en GitHub («Settings», «Developer settings», «OAuth Apps»), te piden la **URL de vuelta** (también llamada «redirect URI» o «callback»). Tiene que ser exactamente:

- Google: `<OCICAT_PUBLIC_URL>/api/v1/auth/oauth/google/callback`
- GitHub: `<OCICAT_PUBLIC_URL>/api/v1/auth/oauth/github/callback`

Por ejemplo, `https://tablero.miempresa.com/api/v1/auth/oauth/google/callback`. Si no coincide al carácter, el servicio rechaza el inicio de sesión.

## Almacenamiento S3

Por defecto los adjuntos se guardan en el disco, dentro de `/data/files`. Si prefieres un servicio compatible con S3 (un tipo de almacenamiento de archivos en internet que ofrecen muchos proveedores: AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, Wasabi, MinIO…), define estas variables. **Las cuatro primeras son obligatorias en cuanto pones cualquiera de las `OCICAT_S3_*`.**

| Variable                      | Qué hace                                                                                                                                                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_S3_ENDPOINT`          | El servidor del servicio, solo `https://servidor`, sin ruta (`https://s3.eu-west-1.amazonaws.com`).                                                                                                                                                                         |
| `OCICAT_S3_BUCKET`            | El nombre del bucket (el «cubo» donde el servicio S3 guarda los archivos, como una carpeta raíz). Tiene que existir ya.                                                                                                                                                     |
| `OCICAT_S3_ACCESS_KEY_ID`     | ID de la clave de acceso.                                                                                                                                                                                                                                                   |
| `OCICAT_S3_SECRET_ACCESS_KEY` | Secreto de la clave de acceso. Guárdalo solo en `.env` o en el panel de tu plataforma.                                                                                                                                                                                      |
| `OCICAT_S3_REGION`            | Región. Por defecto `auto`, que sirve para R2 y la mayoría. **En AWS tienes que ponerla** (`eu-west-1`…).                                                                                                                                                                   |
| `OCICAT_S3_PREFIX`            | Carpeta dentro del bucket. Por defecto `ocicat/`. Sin `.` ni `..`.                                                                                                                                                                                                          |
| `OCICAT_S3_PATH_STYLE`        | `1`: el bucket va en la ruta (`https://servidor/bucket/…`). `0`: va en el nombre del servidor (`https://bucket.servidor/…`). Por defecto es `0` solo en `amazonaws.com` y `1` en los demás. **Un bucket de AWS con puntos en el nombre necesita `OCICAT_S3_PATH_STYLE=1`.** |

Permisos de la clave: necesita **`s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` y también `s3:ListBucket`** (la limpieza de archivos huérfanos recorre el bucket). Basta con que los tenga sobre el bucket (y el prefijo, si lo cambias).

Al arrancar, Ocicat prueba el almacenamiento (lista, escribe, lee y borra un archivo de prueba). Si algo falla, **no arranca** y dice cuál: `403 AccessDenied (list)` es que falta un permiso, `404 NoSuchBucket` que el bucket no existe, `ECONNREFUSED` que no llega al servidor.

Con S3 no rige el mínimo de espacio libre en disco (`OCICAT_MIN_FREE_MB`), y **la copia de seguridad de Ocicat no incluye los adjuntos**: el bucket necesita su propia copia o su versionado ([Copias](backups-and-upgrades.md#qué-no-incluye)).

### Pasar de disco a S3

Ocicat **no mueve** por ti los adjuntos que ya están en el disco: al activar S3 empieza a guardar y a leer en el bucket, y los archivos antiguos de `/data/files` dejan de encontrarse. Lo más sencillo es activar S3 **antes** de que haya adjuntos. Si ya los hay:

1. Haz una copia ([Copias](backups-and-upgrades.md)).
2. Copia al bucket cada archivo de `/data/files/<dos letras>/<identificador>` con el nombre `<OCICAT_S3_PREFIX><identificador>` (todos juntos, sin las carpetas de dos letras), con la herramienta de tu proveedor.
3. Pon las variables `OCICAT_S3_*` y reinicia con `docker compose up -d`.
4. Comprueba que se abre un adjunto antiguo. Solo entonces borra `/data/files`.

## Detrás de un proxy

### `OCICAT_TRUST_PROXY`

Ocicat necesita saber la dirección real de quien se conecta (para limitar intentos de entrada y peticiones por dirección). Detrás de un proxy, esa dirección llega en la cabecera `X-Forwarded-For`, y Ocicat toma la entrada de más a la derecha, la que añadió el proxy que tiene delante. Quien tenga la confianza de Ocicat para esta cabecera puede elegir la dirección a la que cuentan sus peticiones. **Define esta variable en toda instalación**, según cómo se llega a Ocicat:

- **`0`**: nunca confía en la cabecera. Ponla si la gente llega a Ocicat directamente, sin un proxy delante, también en una red privada (un servidor de la oficina abierto por su dirección).
- **`1`**: confía siempre. **Ponla solo si el proxy es la única forma de llegar a Ocicat** y es de confianza. Es lo que hace `docker-compose.yml` con Caddy, porque Ocicat no abre puertos hacia fuera. También es el valor para una plataforma (Coolify, Easypanel, Railway), cuyo proxy es la única entrada al contenedor.
- **Sin definir** (vacía, el valor por defecto): confía en la cabecera solo si la conexión viene de una dirección de loopback o privada (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`), que es como llega un proxy en el mismo equipo o red. Funciona sin configurar detrás de una plataforma, pero confía en **cualquier cosa** que se conecte desde esas redes, no solo en el proxy.

Qué falla cuando el valor no corresponde:

- Con `1` y Ocicat expuesto sin proxy, cualquiera puede inventarse su dirección y saltarse los límites.
- Sin definir, si la gente u otros servicios llegan a Ocicat directamente desde una red privada o el mismo equipo (los ordenadores de la red de la oficina, otro contenedor), cada uno puede elegir la dirección a la que cuentan sus peticiones: puede saltarse los límites por dirección, o contar sus intentos a nombre de la dirección de otra persona y dejarla fuera un rato. Ahí pon `0`.
- Con `1` o sin definir detrás de un proxy, lo mismo vale para cualquier cosa que no sea el proxy y llegue al puerto de Ocicat: deja ese puerto al alcance del proxy y de nada más.

## Cookie de sesión

El nombre de la cookie de sesión sale **solo de `OCICAT_PUBLIC_URL`**, nunca de lo que diga la petición (`Host`, `X-Forwarded-Proto`):

- **Con `https://`** la sesión va en `__Host-ocicat_session`, con `Secure`, `Path=/` y sin `Domain`. El navegador no deja que otro sitio la ponga ni la pise, tampoco un subdominio hermano (`blog.miempresa.com` junto a `tablero.miempresa.com`). Una cookie `ocicat_session` sin prefijo no vale como sesión en https, aunque llegue: Ocicat la ignora (y al cerrar sesión borra la que haya dejado su propio dominio).
- **Con `http://localhost`** (desarrollo) va en `ocicat_session`, porque los navegadores rechazan una cookie `__Host-` que no sea `Secure`. Ahí un subdominio hermano sí podría plantar una cookie con ese nombre, pero `http://` solo se admite en `localhost`.
- **El estado del inicio de sesión con Google o GitHub** sigue la misma regla. En https es `__Host-ocicat_oauth` (Secure, `Path=/`, sin `Domain`, 10 minutos), así un subdominio hermano no puede plantar en tu navegador el inicio de sesión que otra persona empezó en el suyo y hacerte entrar en su cuenta; ahí un `ocicat_oauth` sin prefijo se ignora. Con `http://localhost` es el `ocicat_oauth` sin prefijo, solo en `/api/v1/auth/oauth`. Ocicat nunca se lo entrega a un módulo.
- Detrás de un proxy que termina https (Caddy o una plataforma) no hay nada que ajustar: cuenta la dirección pública.
- **Cambiar entre `http://` y `https://` cambia el nombre**: todos tienen que volver a iniciar sesión una vez.

## Zona horaria

### `OCICAT_TIMEZONE`

La zona horaria con la que Ocicat decide qué día es "hoy" para los **ciclos** y a qué hora sale el **resumen diario** por correo: un ciclo se cierra y sus tareas sin terminar pasan al siguiente cuando el día de su último día ya terminó en esa zona, y el resumen de cada persona sale a la hora que eligió, contada en esa zona. Es un nombre de zona IANA, como `America/Guayaquil`, `America/Mexico_City` o `Europe/Madrid`. Por defecto `UTC`.

Pónla en la zona de tu equipo: con `UTC`, un ciclo que termina el viernes se traspasaría el viernes por la tarde en América. Si el nombre no existe, Ocicat no arranca y lo dice en una línea. Cambiarla no reescribe nada: la próxima revisión (cada 15 minutos) usa el día de la zona nueva.

## Módulo y licencia

### `OCICAT_EXTENSION_DISABLED`

Con `1`, Ocicat arranca sin cargar el módulo que tenga guardado en la carpeta de datos (ni activa uno que se suba mientras tanto): sirve para arrancar si un módulo impide que Ocicat funcione bien. El módulo y sus datos se quedan donde están, y la pantalla de la licencia dice que está desactivado. Sin definir, vacía o `0`, Ocicat lo carga como siempre. Otro valor y Ocicat no arranca y lo dice en una línea.

## Disco

### `OCICAT_MIN_FREE_MB`

Espacio libre, en megabytes, que debe quedar en el volumen tras cada subida de un archivo al disco. Por defecto `512`. Si queda menos, Ocicat rechaza la subida con un aviso en vez de llenar el disco. `0` quita el mínimo. Bájala solo en volúmenes pequeños. No se aplica con S3.

## Memoria

### `MALLOC_ARENA_MAX` y `MALLOC_MMAP_THRESHOLD_`

La imagen ya las trae puestas: `MALLOC_ARENA_MAX=2` y `MALLOC_MMAP_THRESHOLD_=65536`. No son de Ocicat sino del gestor de memoria de Linux (glibc), por eso no empiezan por `OCICAT_`. El guion bajo final de `MALLOC_MMAP_THRESHOLD_` forma parte del nombre.

- `MALLOC_ARENA_MAX=2`: dos zonas de memoria («arenas») para todo el proceso, en vez de hasta ocho por núcleo.
- `MALLOC_MMAP_THRESHOLD_=65536`: los bloques de 64 KB o más (trozos de archivos, exportaciones, subidas) se piden aparte y vuelven al sistema en cuanto se liberan.

Con ellas, Ocicat se queda por debajo de 300 MB de memoria también durante una importación o una exportación grande; sin ellas ocupa unos 80–100 MB más. Cambiarlas o quitarlas no pone en riesgo ningún dato: solo cambia cuánta memoria retiene el proceso. Si ejecutas Ocicat **sin esta imagen** (otra imagen basada en Debian o Ubuntu, o Node directamente en Linux), ponlas tú en el entorno para lograr lo mismo; en una imagen con otra biblioteca de C (Alpine) no tienen efecto.

### `NODE_OPTIONS`

La imagen trae `NODE_OPTIONS=--max-old-space-size=512`: la memoria de los objetos de JavaScript de Ocicat tiene un tope de 512 MB. Con ese tope, Node recoge la basura más a menudo y la memoria crece como mucho una vez y media lo que de verdad usa. Sin él, en una máquina con mucha memoria, Node deja crecer la basura hasta cuatro veces antes de recogerla. Con PostgreSQL, una importación grande llegaba así a unos 300 MB; con el tope se queda por debajo de 250 MB.

Ocicat usa muy por debajo de ese tope: en la prueba de memoria, con una importación de 10.000 tareas en marcha, sus datos vivos no pasan de unos 70 MB. No hace falta subirlo. Si pones tu propia `NODE_OPTIONS`, reemplaza la de la imagen: añade `--max-old-space-size=512` a la tuya. Si no lo lleva, Ocicat arranca igual y deja un aviso en el registro, sin cambiar tu valor. Si ejecutas Ocicat sin esta imagen, ponla tú en el entorno.

## Enlace público

Un tablero se puede publicar **en solo lectura** con un enlace: quien lo tenga lo ve sin cuenta y sin iniciar sesión. No hay nada que configurar en el servidor; esta sección explica quién puede hacerlo, qué se ve y cómo cortarlo.

### Quién puede crearlo

Los **administradores del espacio** (y los de la instalación), en **Ajustes del proyecto → Compartir**. Los miembros y los invitados no ven esa pestaña, y los tokens de los agentes (MCP y API) no pueden crear, ver ni desactivar un enlace. Hay **un enlace activo por proyecto**, con la forma `<OCICAT_PUBLIC_URL>/public/<código>`.

El enlace es del proyecto, no de quien lo creó: sigue funcionando aunque esa persona deje el espacio o deje de ser administradora. Cualquier administrador del espacio lo ve en Compartir y puede cambiarlo o desactivarlo.

### Qué se ve

- Del proyecto: el nombre, el prefijo, el color y el icono.
- Las columnas: los estados del proyecto, en su orden y con su color.
- Las tarjetas: la referencia (`WEB-12`), el título, el tipo, la prioridad, las etiquetas, la fecha límite y el progreso de las sub-tareas. Hasta **200 por columna**, en el orden del tablero, con el total de la columna («y 37 más»).

**No se ve nada más**: ni las personas (asignadas, autoras o quien la creó), ni descripciones, comentarios, adjuntos, campos personalizados, ciclos, hitos o el fondo del tablero. Las tarjetas no se abren. La página no recibe cambios en vivo: vuelve a pedir el tablero **cada minuto** mientras está a la vista (con la pestaña oculta no pide nada).

### Cómo cortarlo

- **«Cambiar enlace»**: el actual deja de funcionar en ese momento y se crea otro. Úsalo si el enlace llegó a quien no debía o si sospechas que se copió.
- **«Desactivar»**: el tablero deja de verse. Puedes crear otro cuando quieras (será otra dirección).
- **Archivar el proyecto** apaga el enlace mientras esté archivado; al restaurarlo vuelve a funcionar el mismo. Si no quieres que vuelva, desactívalo: con el proyecto archivado, la pestaña **Ajustes** lleva solo a **Compartir**, donde se ve el enlace y se puede desactivar (crear o cambiar uno espera a que lo restaures). Al restaurarlo, Ocicat avisa a quien lo administra si el enlace vuelve a funcionar.

Una página ya abierta lo nota en su siguiente actualización (como mucho un minuto). Un enlace desactivado, cambiado, de un proyecto archivado o borrado, o que nunca existió, responde **exactamente lo mismo** («Este enlace no existe o ya no está activo», un 404 igual al de cualquier dirección inexistente): nadie puede saber si un enlace existió.

### Privacidad

- **La dirección es la llave.** Quien la tenga ve el tablero: compártela como compartirías una contraseña. El código son 32 bytes al azar (256 bits): no se puede adivinar.
- **Ocicat no la escribe en ningún sitio.** Guarda solo una huella del código (para reconocerlo) y una copia cifrada con `/data/secret.key` (para volver a mostrártela en Compartir). Si un error obliga a anotar la ruta en el registro, sale como `/public/[token]` (la página) o `/api/v1/public/boards/[token]` (la API), y los eventos de administración dicen que se creó o se desactivó un enlace, sin la dirección.
- **Sin `secret.key`** (por ejemplo, tras restaurar una copia sin ella), el enlace sigue funcionando pero Compartir ya no puede mostrarlo: dice que está activo y no se puede mostrar. Cámbialo o desactívalo.
- **Los buscadores no lo indexan**: la página y la API responden con `X-Robots-Tag: noindex, nofollow` y `Cache-Control: no-store`, y la página lleva también su `<meta name="robots">`. Tampoco pasa la dirección a otras webs: `Referrer-Policy: no-referrer`.
- **La sesión no viaja**: aunque quien lo abra tenga sesión en Ocicat, la página pide el tablero sin su cookie.
- **El registro de accesos de tu proxy sí la guarda.** Caddy, el proxy de tu plataforma o un servicio delante (como Cloudflare) anotan cada dirección pedida, código incluido. Si esos registros los lee más gente, se envían a otro servicio o se guardan mucho tiempo, tenlo en cuenta: «Cambiar enlace» deja inservibles las direcciones que hayan quedado anotadas.
- **No se puede incrustar** en otra página (en un `iframe`, por ejemplo en Notion): Ocicat lo impide en todas sus páginas. Para una pantalla de oficina, abre el enlace directamente en el navegador.

### Límites por dirección

Cada dirección IP tiene dos límites, que se cuentan por separado:

- **600 lecturas cada 15 minutos** de enlaces que funcionan. Con la actualización de cada minuto, da para unas 40 pestañas abiertas desde la misma dirección. Si se pasa, la página sigue mostrando lo último que cargó, con un aviso discreto, y lo vuelve a intentar al minuto siguiente.
- **30 códigos que no existen cada 15 minutos.** A partir del 31, esa dirección recibe «Demasiadas visitas» (429) hasta que pasen los 15 minutos. Esto frena el ruido de quien prueba direcciones al azar, pero **no es lo que protege el enlace** (lo protege el código, imposible de adivinar). Ocicat busca el código **antes** de contar el fallo: desde una dirección ya bloqueada, un enlace bueno se sigue abriendo, y cada intento le sigue costando a la base una consulta (rápida, por índice).

La dirección es la que ve Ocicat según [`OCICAT_TRUST_PROXY`](#ocicat_trust_proxy). Si Ocicat no confía en tu proxy, todos los visitantes llegan con la dirección del proxy y **comparten** los dos límites: las 600 lecturas dan entonces para unas 40 pantallas abiertas en total, y quien pruebe 30 códigos falsos bloquea a todos los que abran un enlace equivocado. Comprueba que el proxy está bien configurado si vas a dejar el tablero abierto en muchas pantallas.

## Imagen de la pantalla de inicio de sesión

En **Administración → Apariencia**, el administrador de la instalación puede poner una imagen propia junto a la tarjeta de inicio de sesión. Junto al logo y al color de acento que ya hay, es lo que hace que las pantallas de entrada sean de tu marca (no hay un color de fondo aparte: el color es el acento).

Los fondos, bordes y textos grises toman un matiz suave del acento: un acento naranja da grises cálidos y uno azul, grises fríos. Para usar grises neutros, desmarca **Teñir los fondos con el color de acento**, justo debajo del acento. Viene activado; un espacio hereda lo que eligió la instalación hasta que lo cambie en sus propios **Ajustes → Apariencia** («Usar los de la instalación» vuelve a heredarlo). Los correos siguen lo que eligió la instalación.

- **Formato**: PNG, JPEG o WebP, de **hasta 2 MB** (los logos siguen siendo de hasta 512 KB) y de **hasta 8000 × 8000 píxeles** (también los logos y el favicon: todos se ven sin sesión). El tamaño se lee de la cabecera del archivo; si no se puede leer, la imagen no se acepta. Se reconoce por su contenido, no por el nombre del archivo; SVG y GIF no se aceptan.
- **Dónde se ve**: en todas las pantallas sin sesión (entrar, crear la instalación, recuperar la contraseña, aceptar una invitación, verificar el correo, darse de baja de los avisos) y en la de autorizar una conexión de un agente. Es la misma para todos los espacios.
- **Solo en pantallas anchas**: desde 900 px de ancho, la imagen ocupa la izquierda y la tarjeta la derecha. En un móvil o una ventana estrecha no se muestra **ni se descarga**. Es decorativa: no lleva texto encima, así que no cambia el contraste de la tarjeta.
- **Es pública**, como los logos: se sirve en `/brand/<id>` sin sesión, para que la vea quien todavía no entró. No subas nada que no deba verse fuera. Una foto JPEG puede llevar datos ocultos (EXIF), como el lugar donde se hizo: quítalos antes de subirla.
- **Copias**: viaja con los logos, en `files/` o en tu bucket S3 ([Copias](backups-and-upgrades.md)).
- **Si su archivo desaparece** (por ejemplo, tras restaurar la base sin `files/`), la pantalla muestra en su lugar un color liso y sigue funcionando. Vuelve a subirla o quítala en Apariencia.

Sin imagen, las pantallas de entrada quedan como siempre: la tarjeta centrada.

## Animación de carga

Cuando algo tarda en cargar (al abrir la app, al cambiar de pantalla, una tarea en el panel lateral), Ocicat muestra su gato armándose pieza a pieza con el color de acento. En **Administración → Apariencia**, el administrador de la instalación puede cambiarlo por una imagen propia, en **Animación de carga**, y verla moverse en la vista previa antes de guardar.

- **Formato**: un GIF, WebP o PNG animado (APNG), o una imagen fija PNG, JPEG o WebP, de **hasta 1 MB** y de **hasta 8000 × 8000 píxeles** (en un GIF también cuenta cada fotograma). Se reconoce por su contenido, no por el nombre del archivo. SVG y Lottie no se aceptan. El GIF se acepta **solo aquí**: un GIF subido como animación de carga no puede elegirse como logo, favicon ni imagen de inicio de sesión.
- **Cuándo se ve**: como el gato, solo si la carga dura más de 300 ms; una vez que aparece, se queda alrededor de un segundo, para que no parpadee.
- **Por espacio**: cada espacio puede elegir la suya en **Ajustes → Apariencia**, o heredar la de la instalación («Usar los de la instalación» vuelve a heredarla). La de un espacio se ve en las cargas dentro de ese espacio. Al abrir la app, y en todas las pantallas antes de entrar, se ve siempre la de la instalación: la página ya la trae antes de que llegue el JavaScript.
- **Menos movimiento**: si la persona pidió a su sistema reducir el movimiento, la animación no se reproduce: en su lugar se ve el logo quieto, con un pulso suave.
- **Es pública**, como los logos: se sirve en `/brand/<id>` sin sesión. Viaja con los logos en las copias.

Sin imagen, queda el gato.

## Solo para pruebas

Estas dos variables existen para las pruebas automáticas de Ocicat (las e2e del correo), que no pueden esperar minutos. **No las pongas en una instalación de verdad**: sin ellas, Ocicat usa los valores pensados para el uso real. Si una no es un número entero válido, Ocicat no arranca y lo dice en una línea.

| Variable               | Qué hace                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCICAT_MAIL_DELAY_MS` | Cuánto espera un aviso en la bandeja de salida para salir agrupado con otros, en milisegundos. Por defecto `120000` (2 minutos). `0` o más.        |
| `OCICAT_MAIL_EVERY_MS` | Cada cuánto revisa Ocicat el correo pendiente y los resúmenes diarios que tocan, en milisegundos. Por defecto `30000` (30 segundos). `1000` o más. |
