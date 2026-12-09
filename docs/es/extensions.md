[English](../extensions.md)

# Extensiones

Ocicat acepta **un módulo externo** (una extensión) que se activa y se desactiva con Ocicat en marcha. El módulo suma permisos, rutas, herramientas MCP, oyentes, trabajos, tablas propias, eventos en vivo, marca y piezas de la interfaz. Ocicat no sabe qué trae: solo ofrece costuras.

Esta guía es para quien escribe un módulo. Desactivar quita todo lo que el módulo enchufó y **conserva sus datos**. Sin módulo, Ocicat responde igual que siempre.

## El contrato del servidor

El servidor recibe un objeto `Extension` ya importado: `{ id, version, apiVersion: 1, setup(host) }`. Los tipos están en `apps/server/src/extensions/types.ts`.

- `id` cumple `^[a-z][a-z0-9]{1,30}$` (sin guiones: así `ext_<id>_` nunca es el prefijo de las tablas de otro id) y es el **prefijo de todo**: rutas `/api/v1/ext/<id>/…`, herramientas MCP `<id>_<nombre>`, acciones `ext.<id>.…`, tablas `ext_<id>_*`, archivos `ext/<id>/…`, claves de texto `ext.<id>.…` y eventos en vivo.
- Otro `apiVersion` deja la extensión `incompatible`, sin llamar a `setup`.
- Si `setup` lanza, un nombre choca o una pieza no tiene la forma pedida, se deshace lo registrado y el estado queda `failed` con el mensaje (sin pila).
- `setup` y `start` tienen **15 s** cada uno. Un `setup` que no termina a tiempo deja la activación `failed`; si termina después, sus piezas reciben `dispose` y nunca se enchufan. Un `start` que no termina a tiempo cuenta como uno que lanza. Lo lento (una carga inicial, una conexión que tarda) va en segundo plano.

### `HostApi`, lo que recibe `setup`

- `ctx`: **el mismo** objeto del proceso, con su cola de escritura. Nada está oculto: el módulo corre en el mismo proceso.
- `core`, `shared` y `lib` (`z`, `Hono`, `drizzle`): las copias del anfitrión. El módulo no trae las suyas. Sus rutas se crean con `host.lib.Hono`.
- `files`: sus archivos, con claves UUID guardadas como `ext/<id>/<clave>`. **Nunca** uses `ctx.files` con una clave UUID: la limpieza de huérfanos la borraría.
- `log`: líneas con el prefijo `[ext:<id>]`.
- `auth.signIn(c, userId, { next })`: abre sesión y redirige (ver "Inicio de sesión").
- `auth.setLoginMethods(methods)`: cambia sus botones de inicio de sesión con el módulo activo (ver "Botones de inicio de sesión").
- `mcp.run(name, input, actor)`: ejecuta una herramienta tal como la pidieron (ver "MCP").
- `brand.set(parts)`: cambia la marca con el módulo activo, sin volver a activarlo (ver "Marca").
- `workspaces.guardTokenWrites(tx, actor, workspaceId, who)`: deja en pausa las escrituras con token de un espacio mientras el módulo falte (ver "Pausa de escrituras con token").
- `publicUrl`: la dirección pública de la instalación, `OCICAT_PUBLIC_URL` tal como la lee Ocicat: un origen sin barra final (`https://ocicat.ejemplo.com`). Es la misma que `ctx.publicUrl`.
- `ocicatVersion` y `dialect` (`sqlite` o `postgres`).

### `ExtensionParts`, lo que devuelve `setup`

Todas las piezas son opcionales.

| Pieza                                  | Qué hace                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `migrations`                           | Por dialecto, de la más vieja a la más nueva (ver "Tablas propias").               |
| `policy`                               | Decide las acciones `ext.*`; para el resto llama a `next()`.                       |
| `hooks`                                | `taskEvents` y `adminEvents` (dentro de la transacción) y `afterCommit` (después). |
| `tokenActions`                         | Acciones `ext.<id>.*` que un token puede hacer, `read` y `write`.                  |
| `maintenance`                          | Pasos que corren con los de Ocicat. Un fallo se registra y no tumba nada.          |
| `start` / `stop`                       | Bucles propios. El módulo ya está activo **durante** `start`.                      |
| `routes`, `bearerRules`, `publicPosts` | Su API bajo `/api/v1/ext/<id>/` (ver "HTTP").                                      |
| `loginMethods`                         | Botones de inicio de sesión, públicos, servidos desde `/instance`.                 |
| `web`                                  | El trozo de la interfaz: `{ entry, asset(path) }`.                                 |
| `tools`, `beforeTool`                  | Herramientas MCP y el paso previo a cada llamada.                                  |
| `brand`                                | Marca blanca (ver "Marca").                                                        |
| `dispose`                              | Lo último: libera lo que tomó `setup`.                                             |

Un deshacer (de un evento o de una sesión) se comporta como cualquier cambio en lote:

- Llega a `taskEvents` y a `afterCommit` en **una sola** llamada con todas sus entradas. Una tarea puede salir en varias entradas, y un cambio que no se puede deshacer no llega a ningún oyente.
- **Todos** los eventos de esas entradas traen su `id`, no solo el primero de cada cambio deshecho.
- Todo lo que escribe lleva **el mismo** instante: `ctx.now()` se lee una vez.
- Los webhooks del espacio reciben **una** entrega `task.updated` por tarea, con la unión de los campos cambiados, y **un** `task.status_changed` por tarea.

Todo lo demás queda igual que antes: el resultado, el historial, las tablas, los avisos a los agentes, los eventos en vivo y los errores. En las pruebas se queda una copia congelada del deshacer anterior (`packages/core/src/testing/undoLegacy.ts`) como guarda de equivalencia hasta la próxima versión mayor. Un cambio deliberado de comportamiento se hace en los dos lados.

`host.onChange` avisa justo después de cada cambio de la extensión activa: tras enchufarla (antes de `start`) y tras quitarla (antes de `dispose`). Un reemplazo es **un solo** cambio, del anterior al nuevo.

## Reglas

- **Prefijos.** Lo que no lleve el prefijo del módulo se descarta con un aviso, o hace fallar la activación.
- **Nada de `runTx` dentro de `runTx`.** Los oyentes de la transacción reciben `tx` y escriben con él. Lo que necesite otra transacción va en `afterCommit`, que corre tras el commit, fuera de la cola y en orden. Un `runTx` anidado se rechaza con un error, no se cuelga.
- **Los oyentes abortan.** Una política o un oyente de la transacción que lanza hace fallar esa petición entera, también en PostgreSQL: la auditoría y las reglas quedan iguales que el dato. Mientras el módulo falle, esa escritura no se puede hacer.
- **Los datos quedan.** Desactivar no borra las tablas del módulo ni su tabla de control. Ocicat arranca y migra igual con ellas o sin ellas.
- **Los tokens nunca administran.** La política del módulo no puede dar `instance.manage` a quien no lo tiene, ni nada a un token fuera de sus límites o a un usuario deshabilitado. Ocicat lo comprueba **después** de la política.
- **`project.share` es de Community.** Publicar el enlace público de solo lectura de un proyecto lo hacen los admins del espacio y los de la instalación, nunca un miembro por serlo ni un token. Una política puede ampliarlo; a un token, nunca.
- **`q.call`, para memorizar dentro de una llamada; nunca entre llamadas.** La política recibe `q.call`, un objeto vacío y congelado que identifica **una** llamada de servicio: lo comparten las comprobaciones que esa llamada hace con su memo de acceso (uno por espacio y base; por ejemplo, las de todos los proyectos de «Mis tareas»), y ninguna otra llamada ve el mismo. Las comprobaciones que la llamada hace sin su memo no lo reciben. Sirve de clave de un `WeakMap` creado en `setup` para no repetir consultas dentro de esa llamada. En una comprobación suelta no llega (`undefined`): entonces no se memoriza nada, salvo dentro de una transacción (`q.ctx.db` es el `tx`), que también dura una sola llamada. Nada de lo que se memoriza sobrevive a la llamada: un permiso cambiado vale en la siguiente.
- **Lo que la persona puede hacer en un proyecto lo dice el servidor.** El detalle de un proyecto trae `rights` (`comment`, `write`, `manage`) calculados con `can`, la política incluida: la interfaz oculta o desactiva lo que la persona no puede hacer allí. La política sigue siendo la autoridad en cada petición.
- **Tokens limitados a proyectos.** Las lecturas `ext.*` de un espacio pasan. Lo que el módulo devuelve a esos tokens lo filtra él mismo con `project.read`.
- **Una acción en `read` y en `write`** de `tokenActions` cuenta solo como escritura.
- **`tokenActions` sin administración.** No pongas ahí las acciones con las que el módulo se administra a sí mismo (roles, licencia, auditoría, ajustes): un token las haría a través del módulo, y los tokens no administran. Esas acciones son solo para la sesión de una persona.
- **Lo síncrono no se puede cortar.** Un callback síncrono que no termina (un `mailFooter`, por ejemplo) bloquea el proceso entero.
- **Una llamada colgada dentro de `runTx`** retiene la cola y retrasa la desactivación.

## Reemplazar un módulo

Activar otra versión con un módulo activo no deja ningún hueco:

1. El nuevo se prepara con el anterior **todavía activo**: su `setup`, la forma de sus piezas y sus migraciones.
2. Si algo de eso falla, el nuevo recibe `dispose` y el anterior sigue como estaba, sin `stop` ni `dispose`.
3. Si no, `stop` del anterior y, en **una sola transacción**, se desenchufa el anterior y se enchufa el nuevo: ninguna petición ni transacción ve un momento sin uno de los dos: la política, los oyentes, las rutas, las herramientas MCP, el trozo web y la marca cambian en ese mismo paso. `status()` y `onChange` lo dicen en cuanto termina la transacción.
4. `start` del nuevo. Si lanza o no termina en 15 s, se vuelve al anterior (con otro `start`) y el nuevo recibe `dispose`. Si el anterior tampoco arranca, no queda ninguno activo.
5. Cuando terminan las llamadas del anterior, su `dispose`.

Lo que eso pide al módulo:

- **Migraciones aditivas.** Las del nuevo se aplican mientras el anterior sigue atendiendo: durante unos segundos, el código viejo trabaja sobre el esquema nuevo. Añade tablas, columnas que admitan nulos o tengan valor por defecto e índices; borra o renombra en una versión **posterior** a la que dejó de usarlos.
- Si el nuevo aplicó migraciones y luego falló, el anterior sigue activo hasta que Ocicat se reinicie. Entonces la base tiene migraciones que el anterior no conoce ("datos de una versión más nueva") y queda inactivo hasta que se active una versión que funcione. Las migraciones no se deshacen.
- Mientras se prepara el nuevo conviven dos `setup` del mismo `id`: nada de lo que haga `setup` puede contar con ser el único.

## Arranque

Ocicat activa el módulo guardado **antes** de escuchar: la primera petición ya ve su política. Si su activación falla (también por los 15 s de `setup` o de `start`), Ocicat arranca sin él y Administración → Licencia dice por qué. Lo que el módulo publique en vivo durante ese primer `start` se pierde: todavía no hay nadie conectado.

## Pausa de escrituras con token

Un módulo que controla lo que escriben los tokens puede pedir que, mientras él falte, esos tokens solo lean.

- `host.workspaces.guardTokenWrites(tx, actor, workspaceId, who)` la pone (`who`: `"agents"`, los tokens de los miembros agente; `"all"`, todos, también los personales y los de OAuth) o la quita (`null`). Va dentro de `runTx`, con su `tx`, y deja `settings.changed` con `data.writePause` (`agents`, `all` o `null`); con el valor que ya tiene no escribe ni avisa nada, así que se puede llamar en cada guardado. Solo la extensión activa: desde `setup`, o una vez desenchufada, se rechaza al momento.
- Mientras esa extensión (por su `id`) es la activa, la pausa no detiene nada. Cuando falta (desactivada, fallida, otra en su lugar), `can` niega a los tokens alcanzados sus escrituras (`project.comment`, `project.write`, `project.create`, `label.manage`, `milestone.manage` y las `write` de `tokenActions`), por la API REST y por MCP. Leer sigue igual y una sesión de la web nunca se detiene. `can` nunca lanza (el detalle de un proyecto dice `rights.write: false`); `assertCan` lo explica: `forbidden` con «Las escrituras con token están en pausa en este espacio: falta la extensión que las controla…» y `details.reason: "token_writes_paused"`. El MCP lo dice en el idioma del cliente.
- Reemplazar el módulo por otra versión con el mismo `id` no deja ningún momento en pausa: `ctx.hooks.extensionId` cambia en la misma transacción que el reemplazo.
- **Falla cerrado.** Al arrancar Ocicat, hasta que el módulo se activa (o si su activación falla), los tokens alcanzados no escriben.
- Para quien deja el módulo para siempre: un admin del espacio (o de la instalación), con su sesión, pulsa **Reanudar** en Ajustes → Agentes y MCP y lo confirma (`DELETE /api/v1/workspaces/:ws/token-write-guard`, 204). Con la extensión que la puso activa responde 409: la pausa se cambia desde los ajustes de esa extensión. Sus admins ven `tokenWritesPaused: true` en el espacio (`/auth/me`, `GET /workspaces/:ws`) solo mientras la pausa está en vigor; sin pausa, el campo no aparece.
- Las escrituras personales sin acción de `can` (vistas propias, marcas de la bandeja) no entran: no cambian el trabajo de nadie.
- La pausa se lee una vez por llamada, con el memo de acceso, y solo para un token que escribe.

## Ejecuciones del sistema

Un módulo que cambia tareas por su cuenta (sin una persona delante) escribe como el actor de sistema: `{ kind: "system", clientName, runId }`. El historial muestra `clientName` en lugar de «Ocicat»; `runId` agrupa lo que hizo **una** ejecución.

- **Forma.** `runId` cumple `SYSTEM_RUN_ID` (`^[a-z][a-z0-9]{1,30}:[A-Za-z0-9._:-]{1,160}$`, exportada por `@ocicat/core`) y **empieza por el id de la extensión** y `:` (por ejemplo, `<id>:job-1`); lo de después lo elige el módulo. Un `runId` con otra forma hace fallar la escritura entera: es un error de programación, no se guarda nada. El error es un `OcicatError` `validation` con `details.reason` = `"bad_run_id"` (`BAD_RUN_ID`), que llega igual a quien reconstruye lo que lanzó su oyente.
- **Se guarda como la sesión del historial** (`task_events.agent_session_id`), sin persona (`actor_id` nulo) y sin token. Una sesión de agente nunca lleva `:`, así que las dos nunca coinciden.
- **Quién deshace.** Solo un admin del espacio con la sesión de la web: un evento con `undoEvent`, o la ejecución entera con `undoSession(actor, runId, espacio)`, igual que con un agente (lo que alguien cambió después se salta con `changed_since`; más de 500 cambios se deshacen evento a evento). Un miembro recibe `forbidden` en un evento y `not_found` en la ejecución; un token, nunca: `not_undoable` en un evento y `not_found` en la ejecución. En la web, el botón **Deshacer** de esas líneas solo lo ve un admin del espacio, como con los movimientos de GitHub.
- **No son sesiones de agente.** Ajustes → Agentes y MCP (`listAgentSessions`) no las lista: quien las ofrece es el módulo.
- **Sin `runId`, nada cambia.** Los cambios del sistema sin `runId` (el traspaso de ciclos, una importación) siguen sin poder deshacerse; los movimientos de GitHub, igual que antes.
- Lo que escribe una ejecución llega a los oyentes `taskEvents` con su `actor`, `runId` incluido: un oyente que quiera reconocer las suyas mira el prefijo, y cualquier otro `runId` lo trata como ajeno.

## El módulo firmado

En una instalación, el módulo llega en un archivo `.ocicatmod` firmado que el administrador sube en Administración → Licencia ([license.md](license.md)). Ocicat lo verifica entero en memoria y lo importa desde esos bytes (una URL `data:`), nunca releyéndolo del disco:

- El archivo del servidor es **un solo ESM** cuya exportación por defecto es el `Extension`. **Sin imports desnudos**: un `import "hono"` no carga (no hay de dónde resolverlo). Lo compartido llega por `host` (`host.lib`, `host.core`, `host.shared`); `node:*` sí se puede importar. Compílalo con todo dentro, como el trozo web.
- `id`, `version` y `apiVersion` del `Extension` deben ser los del manifiesto: si no, no se activa (`load_failed`).
- El trozo web lo sirve Ocicat desde los archivos firmados que están bajo la carpeta de `manifest.web` (la entrada es esa ruta, relativa a su carpeta), con el tipo según la extensión del archivo: `.js` y `.mjs`, `.css`, `.json`, `.svg`, `.png` y `.woff2`. Otra extensión no se sirve, el archivo del servidor tampoco, y un `web` que devuelva `setup` se ignora con un aviso.
- La dirección del trozo sigue a los bytes del manifiesto: otro archivo firmado con la misma versión tiene otra dirección, y ninguna caché sirve el viejo.
- Cada archivo se importa **una vez** por proceso. Si el mismo módulo se activa otra vez sin reiniciar (al volver a poner la clave, o al volver atrás tras un reemplazo fallido), `setup` se llama de nuevo sobre el mismo objeto: lo que el módulo guarde fuera de `setup` (variables de nivel de archivo) sigue ahí. Guarda el estado dentro de `setup`.
- Cada versión distinta que se carga se queda en la memoria del proceso hasta reiniciar Ocicat: Node no descarga un módulo importado.

## Tablas propias

- Una sentencia por `--> statement-breakpoint`, como las genera drizzle-kit.
- Solo se admiten:
  - `CREATE TABLE (…)` y `CREATE [UNIQUE] INDEX`;
  - `ALTER TABLE` con `ADD`, `DROP`, `ALTER` o `RENAME`;
  - `DROP TABLE` o `DROP INDEX`;
  - `INSERT`, `UPDATE` y `DELETE` (y `REPLACE INTO` en SQLite).
- Solo sobre nombres `ext_<id>_*`. En PostgreSQL, también los nombres de restricciones `UNIQUE` o de clave primaria y las secuencias llevan el prefijo.
- **Sin** vistas, disparadores, funciones, tipos, esquemas, `TEMP`/`UNLOGGED`, `CREATE TABLE AS`, `SELECT` suelto, literales `E'…'`/`U&"…"` ni parámetros.
- **Sin `REFERENCES` a tablas de Ocicat.** Las claves foráneas solo entre tablas del módulo.
- El validador mira la forma de cada sentencia; no es un sandbox. En PostgreSQL, por ejemplo, una columna puede tener como tipo la fila de una tabla de Ocicat (`CREATE TABLE ext_<id>_a (t tasks)`), y eso ata la tabla del módulo a la de Ocicat. No lo hagas: usa los tipos de siempre.
- En SQLite, una migración no puede crear una tabla y además borrar un padre que tenga hijos en cascada: dentro de la transacción `PRAGMA foreign_keys=OFF` no hace nada, y se perderían filas. Esa migración se rechaza entera. **Borrar ese padre en una migración posterior sí borra las filas hijas.**
- `migrations` ausente es una lista vacía. Si la base ya tiene migraciones de ese módulo, se toma como datos de una versión más nueva y la activación queda `failed`.
- Antes de migrar, en SQLite, Ocicat hace una copia de la base. En PostgreSQL no hay copia: avisa en el registro.

## HTTP

- Las rutas del módulo pasan antes por la comprobación de origen de Ocicat y por la sesión o el token. Quién llama está en `c.env.actor` (una copia; `null` es nadie) y su IP en `c.env.clientIp` (según `OCICAT_TRUST_PROXY`). El módulo **nunca** recibe la cookie de sesión (con ninguno de sus dos nombres, `__Host-ocicat_session` ni `ocicat_session`) ni un `Bearer`. Tampoco recibe nunca la cookie de estado del inicio de sesión de Ocicat con Google o GitHub (`__Host-ocicat_oauth` ni `ocicat_oauth`). Las cookies propias del módulo sí le llegan, con una excepción: Ocicat quita cualquier par de la cabecera `Cookie` cuyo texto, nombre o valor, contenga `ocicat_session` o `ocicat_oauth`, así que no uses esas cadenas en una cookie del módulo. Cuando leas una cookie del módulo, compara su nombre exactamente, recortando solo espacios y tabuladores a su alrededor: nunca `trim()` ni `\s`, que también quitan U+00A0, `\v` o `\f`. Un navegador no ve ningún prefijo en un nombre que empieza por uno de esos, así que un subdominio hermano puede plantarlo, y un lector laxo lo toma por tu cookie `__Host-`. En https, pon a una cookie del módulo el prefijo `__Host-` (Secure, `Path=/`, sin `Domain`; decídelo por `host.publicUrl`, nunca por la petición) para que un subdominio hermano no pueda plantarla; con `Path=/` el navegador la envía en cada petición a Ocicat, que ni la lee ni la registra (ni la quita, salvo que contenga una de las dos cadenas de arriba), así que también llega a las rutas de cualquier otro módulo instalado.
- Un token solo entra en las rutas de `bearerRules`, como `["GET", "/items/:"]`.
- `publicPosts` son rutas `POST` exactas que otro sitio puede llamar (un ACS de SAML, un `form_post`). Llegan **siempre como anónimas**: sin actor, cookie ni `Authorization`. El `state` o el `RelayState` se guardan en el servidor; para atarlos al navegador hace falta un paso `GET` antes de `signIn`.
- Un cuerpo de más de **10 MB** se corta (413). La CSP de las respuestas del módulo y su límite por IP son cosa del módulo.
- `c.req.url` lleva el `Host` que escribió quien llama. Las URL de vuelta se arman con `host.publicUrl`.
- Una app anidada con `fetch` necesita su propio `onError`: si no, un rechazo de `signIn` sale como un 500 en texto.

### Inicio de sesión

- `host.auth.signIn(c, userId, { next })` crea la sesión, pone la cookie, cierra la sesión anterior del navegador y redirige a `next` (una ruta de la aplicación; si no, `/`).
- `host.auth.sessionCookie` es el nombre de la cookie que pone `signIn` en esta instalación: `__Host-ocicat_session` si `host.publicUrl` es https, `ocicat_session` con `http://localhost`. Sirve para leer la sesión nueva en el `Set-Cookie` de la respuesta de `signIn`; no escribas el nombre a mano.
- Solo funciona **dentro del contexto asíncrono del manejador que recibió la petición**, con sus `await`. Otro contexto, trabajo sacado de él, una petición reconstruida o clonada, o una que llegó con token: `forbidden`.
- `createSession` y `signInPerson` de core no pasan por estas guardas: el inicio de sesión va siempre por `host.auth.signIn`.
- Sus rechazos traen texto de Ocicat, para el módulo: no se los reenvíes tal cual a una persona.
- **No lleves trabajo de una llamada a otra.** Ni `c`, ni un callback que llame a `signIn`, ni la respuesta de `signIn` deben pasar de una petición a otra (una cola, un emisor, una caché). Ocicat no lo puede impedir: si lo hace el módulo, la respuesta a una llamada con token, o a otra persona, puede acabar abriendo una sesión.

### Botones de inicio de sesión

- Los botones salen en la pantalla de acceso de toda la instalación, y en `/instance` y `/.well-known/ocicat.json`, como enlaces a `/api/v1/ext/<id>/<ruta>`. Su ruta abre sesión con `host.auth.signIn`.
- Los de `loginMethods` y los de `host.auth.setLoginMethods` pasan la misma comprobación: **50 como mucho**; `id` de `^[a-z0-9-]{1,64}$`, sin repetir; `label.es` y `label.en` de **una línea de 1 a 60 caracteres**, sin caracteres de control ni de formato (los de ancho cero y los bidi; otros que se ven en blanco, como un relleno o una pila de marcas combinantes, sí pasan: la etiqueta es cosa del módulo); `path` una ruta simple de las rutas del módulo (sin `//`, `..`, `?` ni esquema). Se publican solo `id`, `label` y el enlace.
- Unos `loginMethods` que no pasan hacen fallar la activación.
- `host.auth.setLoginMethods(methods)` reemplaza los botones de esta activación y responde `{ applied }`:
  - Una lista que no pasa se rechaza **entera** (la promesa rechaza) y los botones se quedan como estaban.
  - Desde `start` ya vale (`applied: true`). Desde `setup`, o una vez desenchufada esta activación (desactivada o reemplazada), no cambia nada (`applied: false`): nunca pisa los botones del módulo que la reemplazó.
  - Ocicat guarda una copia: cambiar después la lista que se le pasó no cambia nada.
  - Sin transacción ni evento en vivo: la app pide `/instance` al cargar, y los clientes de `ocicat.json` lo ven en 60 s como mucho (`Cache-Control: max-age=60`; su `ETag` cambia).
  - `host.brand.set` no toca los botones, ni `setLoginMethods` la marca.
- Al activar, el módulo empieza con sus `loginMethods`; en un reemplazo, con los del nuevo; desactivado, no hay ninguno. Los botones vivos no se guardan: si el módulo los calcula de sus datos, los vuelve a poner desde `start`.

## MCP

- Cada herramienta se llama `<id>_<nombre>` y aparece y desaparece en vivo en todas las sesiones (`tools/list_changed`).
- Un rechazo esperado se **devuelve** con `isError`. Lo que se lanza, un `OcicatError` incluido, llega como un error genérico.
- `beforeTool` corre antes de cada llamada **por MCP** (de Ocicat y del módulo), después del límite de llamadas. Por la API REST no corre. Para cerrar ese camino, la política del módulo decide con `actor.via`. Sin módulo activo no existe.
- Si `beforeTool` espera, el token se mira otra vez antes de ejecutar: revocado o caducado entretanto, no se ejecuta nada.
- `host.mcp.run` ejecuta después lo que `beforeTool` detuvo, con la misma entrada y el mismo actor, y revalida token, alcance, permisos y argumentos. Nunca lo llames dentro de `runTx`.

## Errores en dos idiomas

Ocicat responde cada error en el idioma de quien lo lee: español o inglés, e inglés cuando nada dice cuál.

- **Da los dos.** `new host.shared.OcicatError(code, { es, en })`. `message` es el lado inglés y `text` guarda los dos. Una cadena simple, `new host.shared.OcicatError(code, "…")`, sigue valiendo: se sirve igual en los dos idiomas.
- **HTTP.** El cuerpo del error mantiene su forma, `{ error: { code, message, details } }`, con `message` en el idioma del `Accept-Language` de la petición (pesos de la RFC 9110; inglés sin la cabecera, con `*` o con otro idioma). La respuesta lleva `Content-Language` y `Vary: Accept-Language`. La aplicación web envía siempre el idioma que está en pantalla. Una ruta del módulo que redacta su propia respuesta lee el idioma con `host.shared.preferredLocale(c.req.header("accept-language"))`.
- **Por las rutas de Ocicat.** Lo que lanza la política o un oyente del módulo vuelve como un error nuevo (`host.shared.readableError`) que conserva el código, los dos idiomas y los detalles que se pueden copiar.
- **MCP.** Una herramienta responde en `call.locale`, el idioma de la persona dueña del token. Un rechazo se sigue devolviendo con `isError`, no se lanza.
- **Los códigos son la interfaz.** Compara `code` y `details` (por ejemplo `details.reason`), nunca `message`: su texto depende de quién pregunta.

## Marca

- `brand` se lee al activar, y otra vez en cada `host.brand.set` (ver abajo). Un valor no válido se ignora con un aviso.
- La marca puede cambiar en caliente: `host.brand.set(parts)` reemplaza la marca de esta activación por `parts` y responde `{ applied, ignored }`.
  - Lo que falta en `parts` vuelve a ser lo de Ocicat. Un valor no válido (también un `css`, `mail` o `mailFooter` que no es una función) se ignora con un aviso, sale en `ignored` y esa parte se queda como estaba.
  - Todo cambia en **una** transacción: lo que ven los correos, lo que dice `/instance`, el nombre del MCP para las sesiones nuevas y el CSS, que se vuelve a pedir en el momento (sin esperar el minuto). Tras el commit, cada espacio recibe un evento `theme` con la versión del tema de siempre (no la sube): las pestañas abiertas vuelven a pedir `/instance`.
  - Desde `setup` no cambia nada (`applied: false`): la marca de `setup` es la que devuelve. Desde `start` ya vale. Una vez desenchufada esta activación (desactivada o reemplazada), tampoco cambia nada: nunca pisa la marca del módulo que la reemplazó.
  - Dentro de una transacción se rechaza al momento; con algo que no es un objeto, también. Si no se aplica (`applied: false`), `ignored` viene vacío: no se tomó nada.
  - No lo llames en un bucle ni con un temporizador: cada llamada es una transacción en la cola de escrituras y un `theme` a cada espacio, y cada pestaña abierta vuelve a pedir `/instance`. Llámalo cuando la marca guardada cambie (tras guardar) y en `start`.
  - Durante el apagado la marca sigue en vigor y `set` se aplica mientras la activación esté enchufada (hasta el paso 7 de «Apagado», antes de cerrar la base); después responde `applied: false`. Las pestañas no lo verán: el tiempo real ya está parado.
- `appName` (o `"instance"`, el nombre de la instalación) llega a los textos de la interfaz, a los correos, a los errores que lee una persona y al MCP. Con `"instance"`, un cambio de nombre hecho por otra vía (restaurar una copia, SQL a mano) se ve en la próxima activación o en el próximo `host.brand.set`. Un `appName` con un salto de línea o con caracteres de control, de formato o bidireccionales se rechaza entero. Los de formato (`\p{Cf}`) incluyen ZWNJ (U+200C) y ZWJ (U+200D): un nombre en persa o en una escritura índica que los necesite no se acepta. Si el nombre no tiene letras latinas, las exportaciones salen sin prefijo.
- `showPoweredBy: false` quita "Funciona con Ocicat" de las pantallas de entrada y "Enviado con Ocicat" del pie de los correos, salvo que `mailFooter` dé su propia línea. `appName` solo no quita ninguno de los dos.
- `mailFooter(locale)` es texto de 4.000 caracteres como mucho (`core.MAIL_FOOTER_MAX`); `null` es sin pie. Si lanza, se pasa del tope o no devuelve texto, queda la línea de Ocicat (ninguna con `showPoweredBy: false`).
- `/theme.css` es **público**: tiene que ser rápido y sin secretos. Ocicat pide `css()` como mucho una vez por minuto en cada activación y sirve esa respuesta mientras tanto (también un fallo). Pasados 2 s, o si falla, se sirve solo el tema; un cambio dentro de `css()` tarda hasta un minuto en verse (con `host.brand.set`, el CSS se vuelve a pedir en el momento).
- `mail` tiene 2 s. Si lanza, tarda o no devuelve un correo, sale el correo de Ocicat. Sus `vars` llevan enlaces de un solo uso: no las registres.
- Una pestaña abierta ve el nombre nuevo al volver a pedir `/instance`, y el CSS al recargar. Una sesión MCP abierta conserva su nombre: el nuevo vale para las sesiones nuevas.
- Al reemplazar un módulo, los correos, `/theme.css` y el nombre del MCP pasan de la marca del anterior a la del nuevo sin un instante con la de Ocicat. Un correo que sale pasado el drenaje del apagado lleva la plantilla de Ocicat.

## Apagado

Durante todo el apagado la extensión sigue **activa**: su política, sus oyentes, su marca y `mcp.run` valen hasta el final. El orden es:

1. Desde el primer paso, todo lo nuevo recibe **503** (REST, MCP y tiempo real, también `/api/v1/health`), los webhooks no empiezan pasadas nuevas y no se activa ningún módulo (una clave que lo activaría o una subida también reciben 503).
2. Se paran los trabajos, el tiempo real y el MCP.
3. Termina lo que estaba en curso. A los **5 s** se abandonan las llamadas del módulo que sigan: una respuesta en streaming se corta, y `host.mcp.run` responde "Ocicat se está cerrando" (con `isError`).
4. A los **6 s** se cortan las conexiones que queden: un cliente lento puede perder la respuesta.
5. Se cierra el servidor y se llama a `stop`, que **no** debe esperar ninguna petición.
6. Se espera a los `host.mcp.run` en curso y al trabajo de `afterCommit`. Un oyente `afterCommit` nunca debe llamar a `deactivate`.
7. Se desenchufa el módulo, se llama a `dispose` y se cierra la base.

`stop` y `dispose` tienen **5 s** cada uno, también al desactivar fuera de un apagado: pasado ese tiempo Ocicat sigue sin esperarlos, con un aviso en el registro (lo que hagan después corre sin la base asegurada). El apagado entero tiene **10 s**: si termina antes, el proceso sale con 0; si no, sale con código **1** sin cerrar la base en orden. Llegan a los 10 s, por ejemplo:

- `stop` y `dispose` colgados los dos (5 + 5 s);
- el drenaje que agota sus 5 s (una petición o un `host.mcp.run` del módulo que no termina) y además un `stop` colgado;
- un oyente `afterCommit` o un `host.mcp.run` que no terminan;
- una instalación del módulo en curso durante el apagado: la subida es una petición en curso y su activación (hasta 15 s de `setup` y `start`, más las migraciones) puede no caber.

Un `stop` o un `dispose` colgado solo, con lo demás a tiempo, termina antes y sale con 0.

## La interfaz web

El servidor sirve el trozo solo a sesiones abiertas, en `/ext/<id>/<hash>/<entry>`, y `/instance` dice dónde está. La web lo pide solo si `/instance.extension.web` no es `null`. Exporta:

```ts
export default async function register(host: WebHost): Promise<WebParts>;
```

Los tipos están en `apps/web/src/extensions/registry.ts`.

### `WebHost`

- `lib.React`, `lib.jsxRuntime`, `lib.router` y `lib.query`. El trozo se compila con `react`, `react/jsx-runtime`, `react-router` y `@tanstack/react-query` como **externos**, y los toma de aquí. Un import desnudo no funciona en un archivo cargado por URL (ver "Los externos").
- De React Router y TanStack Query solo llegan las partes que Ocicat ya usa (`HostRouter` y `HostQuery`): la librería entera agrandaría el JavaScript inicial de todos. La lista completa:
  - `lib.router`: `createSearchParams`, `generatePath`, `Link`, `matchPath`, `Navigate`, `NavLink`, `Outlet`, `Route`, `Routes`, `useLocation`, `useMatch`, `useNavigate`, `useOutletContext`, `useParams` y `useSearchParams`.
  - `lib.query`: `keepPreviousData`, `skipToken`, `useInfiniteQuery`, `useIsFetching`, `useMutation`, `useQueries`, `useQuery` y `useQueryClient`.
  - **Lo demás llega `undefined`** (por ejemplo `useSuspenseQuery` o `useFetcher`), y falla al usarlo. Si un módulo necesita otra pieza, se pedirá en una versión nueva de `apiVersion`.
- `ui`: los componentes de Ocicat.
- `api.get(path)` y `api.send(method, path, body)`: el cliente de Ocicat, relativo a `/api/v1` (las rutas del módulo son `/ext/<id>/…`).
- `lib.reactDom`: `createPortal` y `flushSync` de la copia de React DOM de Ocicat. Como los demás externos, un import de `react-dom` del trozo lleva aquí (React DOM ya está en el JavaScript inicial: no cuesta nada). Un portal pintado con él sigue en el árbol de React de Ocicat: los contextos llegan a lo que pinta.
- `t(key, vars)`: las palabras del módulo, en el idioma activo; si falta, en el otro; si no, la clave. `{app}` es el nombre de la aplicación. Los `element` son nodos fijos y no se vuelven a pintar solos al cambiar de idioma: dentro de un componente usa `useT()`, que devuelve el mismo `t` y lo vuelve a pintar.
- `useInstance`.
- `views`: piezas de la página de un proyecto, para las vistas del módulo (`layouts`). **Solo dentro de ellas:** en otra pieza (una ruta, una pestaña, una sección de tarea) lanzan «Only inside a project view of the extension» (“solo dentro de una vista de proyecto de la extensión”) y cae solo esa pieza.
  - `FilterBar`: la barra de filtros de Ocicat para el proyecto. El filtro vive en la dirección (`?f=`, `q`), como en la lista y el tablero: cambiarlo en la barra cambia la dirección y la vista lo recibe. Recibe `counts` (`{ total, scopeTotal }`, los que obtuvo el módulo), `countsFailed`, `onRetryCounts` e `ignoredConditions` (las condiciones `cf:` que la búsqueda del módulo dejó fuera porque su campo ya no existe; la barra las marca).
  - `useProjectView()`: `{ workspace, project, filter, rights, isGuest, archived, refreshRights, lookups }`.
    - `filter` es el que describe la dirección, leído con los valores por defecto de la lista; el de un invitado no trae condiciones de hito.
    - `rights` es lo que dice el servidor de esa persona en el proyecto; el archivo va aparte (`archived`): se edita solo con `rights.write && !archived`. `refreshRights()` vuelve a pedir los detalles del proyecto (tras un 403, por ejemplo).
    - `lookups` es `null` hasta que cargan, y luego `{ statuses, people, labels, cycles, milestones, fields, epics }` (`cycles` vacío si el proyecto no usa ciclos; `milestones` vacío para un invitado; `epics` con `id`, `ref` y `title`).
  - `useOpenTask()`: `(ref, from?) => void` abre la tarea en el panel lateral de Ocicat (`?peek=`). Al cerrarlo, el foco vuelve a `from` o, sin él, a lo que tenía el foco al abrir.
  - `useTaskChanges(onChange)`: después del refresco en vivo de Ocicat (tras su espera de 150 ms, y si alguien está moviendo tareas del proyecto, tras soltarlas), llama `onChange(ids)` con los ids de las tareas del proyecto que cambiaron, u `onChange("project")` cuando pueden haber cambiado muchas: un evento del proyecto (más de 20 tareas de una vez, estados, campos, ciclos, archivo…), un cambio de etiquetas, hitos o miembros del espacio, o una reconexión del tiempo real. Al conectarse por primera vez, solo si la vista empezó a seguir el proyecto antes de que saliera su `watch` (lo que cargó antes puede haberse perdido un cambio); una vista que empezó después no recibe nada. Nunca por comentarios ni por tareas de otros proyectos. El aviso no trae contenido: el módulo vuelve a pedir lo suyo.
  - Lo que sostiene estas piezas (la barra, el panel y su filtro) se descarga la primera vez que se abre una vista del módulo, no con el trozo ni con el cargador: una página sin vistas del módulo no lo paga.

### Los externos

El navegador importa el trozo por su URL antes de llamar a `register`, así que `import { useState } from "react"` no puede llegar a la copia de Ocicat por sí solo. En la compilación del trozo (un alias de esbuild o de Vite con una entrada por externo, `react` y `react/jsx-runtime` por separado, o un plugin de esbuild con `onResolve`), cada externo apunta a un archivo propio del módulo cuyas exportaciones se llenan en `register`. Un esbozo:

```ts
// web/host-react.ts: adonde lleva "react"
// WebHost: los tipos de apps/web/src/extensions/registry.ts
import type { WebHost } from "./ocicat-types";
export let useState: WebHost["lib"]["React"]["useState"];
export let useEffect: WebHost["lib"]["React"]["useEffect"];
// …una por cada pieza que use el módulo
export function bindReact(lib: WebHost["lib"]) {
	({ useState, useEffect } = lib.React);
}

// web/host-jsx.ts: adonde lleva "react/jsx-runtime"
type Runtime = WebHost["lib"]["jsxRuntime"];
export let jsx: Runtime["jsx"];
export let jsxs: Runtime["jsxs"];
export let Fragment: Runtime["Fragment"];
export function bindJsx(lib: WebHost["lib"]) {
	({ jsx, jsxs, Fragment } = lib.jsxRuntime);
}

// web/main.tsx
export default async function register(host: WebHost) {
	bindReact(host.lib);
	bindJsx(host.lib);
	// lo mismo con lib.router y lib.query
	return { routes: [] };
}
```

Las exportaciones `let` son enlaces vivos: quien las importó ve el valor que puso `register`. Por eso nada del trozo puede usarlas **al cargarse** (un `createContext()` en la raíz del archivo, por ejemplo): eso va dentro de `register` o de un componente.

### El trozo no es un sandbox

El trozo corre en **el mismo origen** que Ocicat y con **la sesión de la persona**: puede llamar a toda la API como ella, leer la página y guardar en su navegador. Igual que en el servidor, nada está oculto. Solo se sirve a sesiones abiertas, pero lo que el módulo pinte con datos ajenos (HTML de un tercero, por ejemplo) lo tiene que limpiar él.

### `WebParts`

| Pieza                           | Dónde aparece                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `routes`                        | Páginas en `/w/:ws/ext/<id>/<path>`, dentro del marco.                                                                                                                                                             |
| `adminTabs`                     | Pestañas de Administración, en `/admin/ext/<id>/<path>` (solo administradores de la instalación).                                                                                                                  |
| `settingsTabs`                  | Pestañas de los ajustes del espacio, en `/w/:ws/settings/ext/<id>/<path>`. Las ve cualquiera que pueda abrir los ajustes, invitados incluidos: la página del módulo decide qué enseña y qué deja hacer a cada uno. |
| `projectTabs`                   | Pestañas del proyecto, en `/w/:ws/p/:key/ext/<id>/<path>`.                                                                                                                                                         |
| `layouts`                       | Vistas del proyecto `ext:<id>.<name>`, en `/w/:ws/p/:key/view/ext:<id>.<name>`. Su componente recibe `projectKey`.                                                                                                 |
| `taskSections`                  | Secciones de la tarea, justo después de "Desarrollo". Reciben `taskId` y `projectId`.                                                                                                                              |
| `messages`                      | `{ es, en }`, solo con claves `ext.<id>.…`: dos objetos, o dos funciones que traen cada idioma (ver «Las palabras, un idioma cada vez»).                                                                           |
| `invalidate(qc, { name, ids })` | Se llama con cada evento en vivo `ext` del módulo.                                                                                                                                                                 |

- Los `path` son segmentos simples (`audit`, `rules/new`). En `routes` también valen `:param` y un `*` al final. Los `name` de las vistas cumplen `^[a-z][a-z0-9-]{1,30}$`.
- Las etiquetas son funciones (`label: () => string`), para que sigan el idioma.
- Lo que no tiene la forma pedida, o repite otra ruta o nombre, se descarta con un aviso en la consola. Una palabra fuera de `ext.<id>.` también: las claves de Ocicat no se pueden pisar.
- Una vista guardada con `ext:<id>.<name>` se guarda tal cual. Si el módulo no está, o no trae esa vista, se abre como lista y la vista no aparece entre las del proyecto.
- Si el trozo no carga, o `register` lanza, tarda más de 10 s o no devuelve un objeto, la aplicación sigue entera y sin ranuras, con un aviso en la consola. Si una pieza lanza al pintarse, solo cae esa pieza.
- Una pestaña abierta no carga otro módulo. Si `/instance` (al reconectar el tiempo real, al volver a la ventana o tras un evento `theme`) nombra otra extensión, aparece un aviso fijo con **Recargar**.

### Las palabras, un idioma cada vez

Con `messages: { es: () => import("./words/es").then((m) => m.default), en: … }` cada idioma es un archivo propio del trozo y la entrada no lleva ninguno:

- Ocicat pide **solo el del idioma activo**, antes de pintar las piezas del módulo (sus pestañas nunca enseñan una clave). Cada idioma tiene su propio tope de 10 s, como el trozo. El otro no se pide mientras nadie cambie de idioma.
- Si falla o no contesta a tiempo, prueba una vez el otro idioma, avisa en la consola y el módulo carga igual (sus textos salen en ese idioma o como la clave).
- **El peor caso son 30 s:** el trozo, el idioma activo y el otro, cada uno agotando sus 10 s. Mientras tanto las pestañas del módulo no aparecen y una de sus páginas o vistas abierta muestra la pantalla de carga de Ocicat; el resto de Ocicat funciona.
- Al cambiar de idioma, Ocicat pide el nuevo una sola vez y lo espera junto con su propio diccionario: no hay un instante con claves ni con el idioma anterior. También si el módulo termina de cargarse mientras tanto (el idioma del perfil llega a la vez que el trozo): Ocicat y el módulo acaban los dos en el idioma nuevo. Si falla, Ocicat cambia igual (con un aviso) y las palabras del módulo quedan en el idioma que tenía. Un idioma que falló se vuelve a pedir la próxima vez que se muestre.
- Mientras el idioma nuevo llega (hasta 10 s si las palabras del módulo tardan), el selector de idioma ya muestra el elegido y dice «Cambiando el idioma…»; los textos cambian todos juntos al llegar.
- Cada función debe devolver un objeto `{ "ext.<id>.…": "texto" }`: se filtra igual que la forma con objetos (lo de fuera de `ext.<id>.`, o sin texto, se descarta con un aviso).

### Eventos en vivo

Desde el servidor, `announceExt` publica `{ type: "ext", ext, name, workspaceId, projectId?, ids }`, con 200 ids como mucho y **solo ids**. Con `projectId` lo recibe quien lee ese proyecto; sin él, quien lee el espacio. La web llama a `invalidate` y el módulo vuelve a pedir su API, que comprueba los permisos. Los eventos en vivo que llegan juntos (en 150 ms, o mientras el refresco anterior sigue en vuelo) se aplican en un solo refresco: lo que `invalidate` marca con `qc.invalidateQueries(filtros)` queda obsoleto en el momento y se vuelve a pedir una vez, al final, junto con lo de Ocicat. Una llamada con opciones propias o con un `refetchType` distinto de las consultas activas se aplica tal cual.

## Probar con la extensión neutra

`apps/server/src/extensions/testing/sampleExtension.ts` trae una pieza de cada clase y opciones para hacerla fallar en `setup`, `start`, `stop` o `dispose`.

- **Servidor:** `makeTestApp(…, { extension: sampleExtension() })` la activa (y lanza si no queda activa). `app.extensions` permite activarla y desactivarla en caliente.
- **Pruebas de core:** un oyente en `ctx.hooks` y `afterCommitIdle(ctx)` para esperar lo que corre tras el commit.
- **Web:** `setChunkImporterForTests` (en `apps/web/src/extensions/loader.ts`) inyecta un trozo falso. `apps/web/src/extensions/extensions.test.tsx` tiene ejemplos de cada ranura; `hostViews.test.tsx`, de `views` y `lib.reactDom` en una vista del proyecto; `words.test.tsx`, de las palabras por idioma.
- Corre también `pnpm --filter @ocicat/core test:pg` si el módulo tiene datos: las migraciones y los oyentes deben funcionar en los dos dialectos.

## Un módulo firmado de punta a punta

`e2e/fixtures/sample-module/` es un módulo completo, pequeño: un servidor (`server.ts`) con una migración por dialecto y el núcleo de drizzle de `host.dialect`, una ruta, una herramienta MCP y una pestaña de Administración (`web/main.tsx`, con los externos resueltos por un plugin de esbuild, como en "Los externos"). `e2e/license.mjs` lo compila en dos ESM sin imports desnudos y lo firma, con claves que crea en memoria para cada ejecución de `pnpm e2e`; `e2e/license.spec.ts` lo sube en un navegador real, con la CSP de Ocicat, lo usa, lo reemplaza, lo quita y lo encuentra activo tras reiniciar, en SQLite y en PostgreSQL.
