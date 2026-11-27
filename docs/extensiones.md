# Extensiones

Pulso acepta **un módulo externo** (una extensión) que se activa y se desactiva con Pulso en marcha. El módulo suma permisos, rutas, herramientas MCP, oyentes, trabajos, tablas propias, eventos en vivo, marca y piezas de la interfaz. Pulso no sabe qué trae: solo ofrece costuras.

Esta guía es para quien escribe un módulo. Desactivar quita todo lo que el módulo enchufó y **conserva sus datos**. Sin módulo, Pulso responde igual que siempre.

## El contrato del servidor

El servidor recibe un objeto `Extension` ya importado: `{ id, version, apiVersion: 1, setup(host) }`. Los tipos están en `apps/server/src/extensions/types.ts`.

- `id` cumple `^[a-z][a-z0-9]{1,30}$` (sin guiones: así `ext_<id>_` nunca es el prefijo de las tablas de otro id) y es el **prefijo de todo**: rutas `/api/v1/ext/<id>/…`, herramientas MCP `<id>_<nombre>`, acciones `ext.<id>.…`, tablas `ext_<id>_*`, archivos `ext/<id>/…`, claves de texto `ext.<id>.…` y eventos en vivo.
- Otro `apiVersion` deja la extensión `incompatible`, sin llamar a `setup`.
- Si `setup` lanza, un nombre choca o una pieza no tiene la forma pedida, se deshace lo registrado y el estado queda `failed` con el mensaje (sin pila).

### `HostApi`, lo que recibe `setup`

- `ctx`: **el mismo** objeto del proceso, con su cola de escritura. Nada está oculto: el módulo corre en el mismo proceso.
- `core`, `shared` y `lib` (`z`, `Hono`, `drizzle`): las copias del anfitrión. El módulo no trae las suyas. Sus rutas se crean con `host.lib.Hono`.
- `files`: sus archivos, con claves UUID guardadas como `ext/<id>/<clave>`. **Nunca** uses `ctx.files` con una clave UUID: la limpieza de huérfanos la borraría.
- `log`: líneas con el prefijo `[ext:<id>]`.
- `auth.signIn(c, userId, { next })`: abre sesión y redirige (ver "Inicio de sesión").
- `mcp.run(name, input, actor)`: ejecuta una herramienta tal como la pidieron (ver "MCP").
- `pulsoVersion` y `dialect` (`sqlite` o `postgres`).

### `ExtensionParts`, lo que devuelve `setup`

Todas las piezas son opcionales.

| Pieza                                  | Qué hace                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `migrations`                           | Por dialecto, de la más vieja a la más nueva (ver "Tablas propias").               |
| `policy`                               | Decide las acciones `ext.*`; para el resto llama a `next()`.                       |
| `hooks`                                | `taskEvents` y `adminEvents` (dentro de la transacción) y `afterCommit` (después). |
| `tokenActions`                         | Acciones `ext.<id>.*` que un token puede hacer, `read` y `write`.                  |
| `maintenance`                          | Pasos que corren con los de Pulso. Un fallo se registra y no tumba nada.           |
| `start` / `stop`                       | Bucles propios. El módulo ya está activo **durante** `start`.                      |
| `routes`, `bearerRules`, `publicPosts` | Su API bajo `/api/v1/ext/<id>/` (ver "HTTP").                                      |
| `loginMethods`                         | Botones de inicio de sesión, públicos, servidos desde `/instance`.                 |
| `web`                                  | El trozo de la interfaz: `{ entry, asset(path) }`.                                 |
| `tools`, `beforeTool`                  | Herramientas MCP y el paso previo a cada llamada.                                  |
| `brand`                                | Marca blanca (ver "Marca").                                                        |
| `dispose`                              | Lo último: libera lo que tomó `setup`.                                             |

`host.onChange` avisa justo después de cada cambio de la extensión activa: tras enchufarla (antes de `start`) y tras quitarla (antes de `dispose`).

## Reglas

- **Prefijos.** Lo que no lleve el prefijo del módulo se descarta con un aviso, o hace fallar la activación.
- **Nada de `runTx` dentro de `runTx`.** Los oyentes de la transacción reciben `tx` y escriben con él. Lo que necesite otra transacción va en `afterCommit`, que corre tras el commit, fuera de la cola y en orden. Un `runTx` anidado se rechaza con un error, no se cuelga.
- **Los oyentes abortan.** Una política o un oyente de la transacción que lanza hace fallar esa petición entera, también en PostgreSQL: la auditoría y las reglas quedan iguales que el dato. Mientras el módulo falle, esa escritura no se puede hacer.
- **Los datos quedan.** Desactivar no borra las tablas del módulo ni su tabla de control. Pulso arranca y migra igual con ellas o sin ellas.
- **Los tokens nunca administran.** La política del módulo no puede dar `instance.manage` a quien no lo tiene, ni nada a un token fuera de sus límites o a un usuario deshabilitado. Pulso lo comprueba **después** de la política.
- **Tokens limitados a proyectos.** Las lecturas `ext.*` de un espacio pasan. Lo que el módulo devuelve a esos tokens lo filtra él mismo con `project.read`.
- **Una acción en `read` y en `write`** de `tokenActions` cuenta solo como escritura.
- **`tokenActions` sin administración.** No pongas ahí las acciones con las que el módulo se administra a sí mismo (roles, licencia, auditoría, ajustes): un token las haría a través del módulo, y los tokens no administran. Esas acciones son solo para la sesión de una persona.
- **Lo síncrono no se puede cortar.** Un callback síncrono que no termina (un `mailFooter`, por ejemplo) bloquea el proceso entero.
- **Una llamada colgada dentro de `runTx`** retiene la cola y retrasa la desactivación.

## Tablas propias

- Una sentencia por `--> statement-breakpoint`, como las genera drizzle-kit.
- Solo se admiten:
  - `CREATE TABLE (…)` y `CREATE [UNIQUE] INDEX`;
  - `ALTER TABLE` con `ADD`, `DROP`, `ALTER` o `RENAME`;
  - `DROP TABLE` o `DROP INDEX`;
  - `INSERT`, `UPDATE` y `DELETE` (y `REPLACE INTO` en SQLite).
- Solo sobre nombres `ext_<id>_*`. En PostgreSQL, también los nombres de restricciones `UNIQUE` o de clave primaria y las secuencias llevan el prefijo.
- **Sin** vistas, disparadores, funciones, tipos, esquemas, `TEMP`/`UNLOGGED`, `CREATE TABLE AS`, `SELECT` suelto, literales `E'…'`/`U&"…"` ni parámetros.
- **Sin `REFERENCES` a tablas de Pulso.** Las claves foráneas solo entre tablas del módulo.
- En SQLite, una migración no puede crear una tabla y además borrar un padre que tenga hijos en cascada: dentro de la transacción `PRAGMA foreign_keys=OFF` no hace nada, y se perderían filas. Esa migración se rechaza entera. **Borrar ese padre en una migración posterior sí borra las filas hijas.**
- `migrations` ausente es una lista vacía. Si la base ya tiene migraciones de ese módulo, se toma como datos de una versión más nueva y la activación queda `failed`.
- Antes de migrar, en SQLite, Pulso hace una copia de la base. En PostgreSQL no hay copia: avisa en el registro.

## HTTP

- Las rutas del módulo pasan antes por la comprobación de origen de Pulso y por la sesión o el token. Quién llama está en `c.env.actor` (una copia; `null` es nadie) y su IP en `c.env.clientIp` (según `PULSO_TRUST_PROXY`). El módulo **nunca** recibe la cookie de sesión ni un `Bearer`.
- Un token solo entra en las rutas de `bearerRules`, como `["GET", "/items/:"]`.
- `publicPosts` son rutas `POST` exactas que otro sitio puede llamar (un ACS de SAML, un `form_post`). Llegan **siempre como anónimas**: sin actor, cookie ni `Authorization`. El `state` o el `RelayState` se guardan en el servidor; para atarlos al navegador hace falta un paso `GET` antes de `signIn`.
- Un cuerpo de más de **10 MB** se corta (413). La CSP de las respuestas del módulo y su límite por IP son cosa del módulo.
- `c.req.url` lleva el `Host` que escribió quien llama. Las URL de vuelta se arman con `host.ctx.publicUrl`.
- Una app anidada con `fetch` necesita su propio `onError`: si no, un rechazo de `signIn` sale como un 500 en texto.

### Inicio de sesión

- `host.auth.signIn(c, userId, { next })` crea la sesión, pone la cookie, cierra la sesión anterior del navegador y redirige a `next` (una ruta de la aplicación; si no, `/`).
- Solo funciona **dentro del contexto asíncrono del manejador que recibió la petición**, con sus `await`. Otro contexto, trabajo sacado de él, una petición reconstruida o clonada, o una que llegó con token: `forbidden`.
- `createSession` y `signInPerson` de core no pasan por estas guardas: el inicio de sesión va siempre por `host.auth.signIn`.
- Sus rechazos traen texto de Pulso, para el módulo: no se los reenvíes tal cual a una persona.
- **No lleves trabajo de una llamada a otra.** Ni `c`, ni un callback que llame a `signIn`, ni la respuesta de `signIn` deben pasar de una petición a otra (una cola, un emisor, una caché). Pulso no lo puede impedir: si lo hace el módulo, la respuesta a una llamada con token, o a otra persona, puede acabar abriendo una sesión.

## MCP

- Cada herramienta se llama `<id>_<nombre>` y aparece y desaparece en vivo en todas las sesiones (`tools/list_changed`).
- Un rechazo esperado se **devuelve** con `isError`. Lo que se lanza, un `PulsoError` incluido, llega como un error genérico.
- `beforeTool` corre antes de cada llamada **por MCP** (de Pulso y del módulo), después del límite de llamadas. Por la API REST no corre. Sin módulo activo no existe.
- Si `beforeTool` espera, el token se mira otra vez antes de ejecutar: revocado o caducado entretanto, no se ejecuta nada.
- `host.mcp.run` ejecuta después lo que `beforeTool` detuvo, con la misma entrada y el mismo actor, y revalida token, alcance, permisos y argumentos. Nunca lo llames dentro de `runTx`.

## Marca

- `brand` se lee una vez al activar. Un valor no válido se ignora con un aviso.
- `appName` (o `"instance"`, el nombre de la instalación) llega a los textos de la interfaz, a los correos, a los errores que lee una persona y al MCP. Con `"instance"`, un cambio de nombre hecho por otra vía (restaurar una copia, SQL a mano) se ve en la próxima activación. Un `appName` con un salto de línea o con caracteres de control, de formato o bidireccionales se rechaza entero. Los de formato (`\p{Cf}`) incluyen ZWNJ (U+200C) y ZWJ (U+200D): un nombre en persa o en una escritura índica que los necesite no se acepta. Si el nombre no tiene letras latinas, las exportaciones salen sin prefijo.
- `showPoweredBy: false` quita "Funciona con Pulso" de las pantallas de entrada y "Enviado con Pulso" del pie de los correos, salvo que `mailFooter` dé su propia línea. `appName` solo no quita ninguno de los dos.
- `mailFooter(locale)` es texto de 4.000 caracteres como mucho (`core.MAIL_FOOTER_MAX`); `null` es sin pie. Si lanza, se pasa del tope o no devuelve texto, queda la línea de Pulso (ninguna con `showPoweredBy: false`).
- `/theme.css` es **público**: tiene que ser rápido y sin secretos. Pulso pide `css()` como mucho una vez por minuto en cada activación y sirve esa respuesta mientras tanto (también un fallo). Pasados 2 s, o si falla, se sirve solo el tema; un cambio tarda hasta un minuto en verse.
- `mail` tiene 2 s. Si lanza, tarda o no devuelve un correo, sale el correo de Pulso. Sus `vars` llevan enlaces de un solo uso: no las registres.
- Una pestaña abierta ve el nombre nuevo al volver a pedir `/instance`, y el CSS al recargar. Una sesión MCP abierta conserva su nombre: el nuevo vale para las sesiones nuevas.
- Al reemplazar un módulo hay un instante con la marca de Pulso. Un correo de ese instante, o uno que sale pasado el drenaje del apagado, lleva la plantilla de Pulso.

## Apagado

Durante todo el apagado la extensión sigue **activa**: su política, sus oyentes, su marca y `mcp.run` valen hasta el final. El orden es:

1. Desde el primer paso, todo lo nuevo recibe **503** (REST, MCP y tiempo real, también `/api/v1/health`), y los webhooks no empiezan pasadas nuevas.
2. Se paran los trabajos, el tiempo real y el MCP.
3. Termina lo que estaba en curso. A los **5 s** se abandonan las llamadas del módulo que sigan: una respuesta en streaming se corta, y `host.mcp.run` responde "Pulso se está cerrando" (con `isError`).
4. A los **6 s** se cortan las conexiones que queden: un cliente lento puede perder la respuesta.
5. Se cierra el servidor y se llama a `stop`, que **no** debe esperar ninguna petición.
6. Se espera a los `host.mcp.run` en curso y al trabajo de `afterCommit`. Un oyente `afterCommit` nunca debe llamar a `deactivate`.
7. Se desenchufa el módulo, se llama a `dispose` y se cierra la base.

`stop` y `dispose` tienen **5 s** cada uno, también al desactivar fuera de un apagado: pasado ese tiempo Pulso sigue sin esperarlos, con un aviso en el registro (lo que hagan después corre sin la base asegurada). A los **10 s** el proceso sale con código 1 si algo más sigue colgado (un oyente `afterCommit`, un `mcp.run`); si todo termina antes, sale con 0.

## La interfaz web

El servidor sirve el trozo solo a sesiones abiertas, en `/ext/<id>/<hash>/<entry>`, y `/instance` dice dónde está. La web lo pide solo si `/instance.extension.web` no es `null`. Exporta:

```ts
export default async function register(host: WebHost): Promise<WebParts>;
```

Los tipos están en `apps/web/src/extensions/registry.ts`.

### `WebHost`

- `lib.React`, `lib.jsxRuntime`, `lib.router` y `lib.query`. El trozo se compila con `react`, `react/jsx-runtime`, `react-router` y `@tanstack/react-query` como **externos**, y los toma de aquí. Un import desnudo no funciona en un archivo cargado por URL (ver "Los externos").
- De React Router y TanStack Query solo llegan las partes que Pulso ya usa (`HostRouter` y `HostQuery`): la librería entera agrandaría el JavaScript inicial de todos. La lista completa:
  - `lib.router`: `createSearchParams`, `generatePath`, `Link`, `matchPath`, `Navigate`, `NavLink`, `Outlet`, `Route`, `Routes`, `useLocation`, `useMatch`, `useNavigate`, `useOutletContext`, `useParams` y `useSearchParams`.
  - `lib.query`: `keepPreviousData`, `skipToken`, `useInfiniteQuery`, `useIsFetching`, `useMutation`, `useQueries`, `useQuery` y `useQueryClient`.
  - **Lo demás llega `undefined`** (por ejemplo `useSuspenseQuery` o `useFetcher`), y falla al usarlo. Si un módulo necesita otra pieza, se pedirá en una versión nueva de `apiVersion`.
- `ui`: los componentes de Pulso.
- `api.get(path)` y `api.send(method, path, body)`: el cliente de Pulso, relativo a `/api/v1` (las rutas del módulo son `/ext/<id>/…`).
- `t(key, vars)`: las palabras del módulo, en el idioma activo; si falta, en el otro; si no, la clave. `{app}` es el nombre de la aplicación. Los `element` son nodos fijos y no se vuelven a pintar solos al cambiar de idioma: dentro de un componente usa `useT()`, que devuelve el mismo `t` y lo vuelve a pintar.
- `useInstance`.

### Los externos

El navegador importa el trozo por su URL antes de llamar a `register`, así que `import { useState } from "react"` no puede llegar a la copia de Pulso por sí solo. En la compilación del trozo (un alias de esbuild o de Vite), cada externo apunta a un archivo propio del módulo cuyas exportaciones se llenan en `register`. Un esbozo:

```ts
// web/host-react.ts: el destino del alias "react"
// WebHost: los tipos de apps/web/src/extensions/registry.ts
import type { WebHost } from "./pulso-types";
export let useState: WebHost["lib"]["React"]["useState"];
export let useEffect: WebHost["lib"]["React"]["useEffect"];
// …una por cada pieza que use el módulo
export function bindReact(lib: WebHost["lib"]) {
	({ useState, useEffect } = lib.React);
}

// web/host-jsx.ts: el destino del alias "react/jsx-runtime"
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

El trozo corre en **el mismo origen** que Pulso y con **la sesión de la persona**: puede llamar a toda la API como ella, leer la página y guardar en su navegador. Igual que en el servidor, nada está oculto. Solo se sirve a sesiones abiertas, pero lo que el módulo pinte con datos ajenos (HTML de un tercero, por ejemplo) lo tiene que limpiar él.

### `WebParts`

| Pieza                           | Dónde aparece                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `routes`                        | Páginas en `/w/:ws/ext/<id>/<path>`, dentro del marco.                                                                                                                                                             |
| `adminTabs`                     | Pestañas de Administración, en `/admin/ext/<id>/<path>` (solo administradores de la instalación).                                                                                                                  |
| `settingsTabs`                  | Pestañas de los ajustes del espacio, en `/w/:ws/settings/ext/<id>/<path>`. Las ve cualquiera que pueda abrir los ajustes, invitados incluidos: la página del módulo decide qué enseña y qué deja hacer a cada uno. |
| `projectTabs`                   | Pestañas del proyecto, en `/w/:ws/p/:key/ext/<id>/<path>`.                                                                                                                                                         |
| `layouts`                       | Vistas del proyecto `ext:<id>.<name>`, en `/w/:ws/p/:key/view/ext:<id>.<name>`. Su componente recibe `projectKey`.                                                                                                 |
| `taskSections`                  | Secciones de la tarea, justo después de "Desarrollo". Reciben `taskId` y `projectId`.                                                                                                                              |
| `messages`                      | `{ es, en }`, solo con claves `ext.<id>.…`.                                                                                                                                                                        |
| `invalidate(qc, { name, ids })` | Se llama con cada evento en vivo `ext` del módulo.                                                                                                                                                                 |

- Los `path` son segmentos simples (`audit`, `rules/new`). En `routes` también valen `:param` y un `*` al final. Los `name` de las vistas cumplen `^[a-z][a-z0-9-]{1,30}$`.
- Las etiquetas son funciones (`label: () => string`), para que sigan el idioma.
- Lo que no tiene la forma pedida, o repite otra ruta o nombre, se descarta con un aviso en la consola. Una palabra fuera de `ext.<id>.` también: las claves de Pulso no se pueden pisar.
- Una vista guardada con `ext:<id>.<name>` se guarda tal cual. Si el módulo no está, o no trae esa vista, se abre como lista y la vista no aparece entre las del proyecto.
- Si el trozo no carga, o `register` lanza, tarda más de 10 s o no devuelve un objeto, la aplicación sigue entera y sin ranuras, con un aviso en la consola. Si una pieza lanza al pintarse, solo cae esa pieza.
- Una pestaña abierta no carga otro módulo. Si `/instance` (al reconectar el tiempo real, al volver a la ventana o tras un evento `theme`) nombra otra extensión, aparece un aviso fijo con **Recargar**.

### Eventos en vivo

Desde el servidor, `announceExt` publica `{ type: "ext", ext, name, workspaceId, projectId?, ids }`, con 200 ids como mucho y **solo ids**. Con `projectId` lo recibe quien lee ese proyecto; sin él, quien lee el espacio. La web llama a `invalidate` y el módulo vuelve a pedir su API, que comprueba los permisos.

## Probar con la extensión neutra

`apps/server/src/extensions/testing/sampleExtension.ts` trae una pieza de cada clase y opciones para hacerla fallar en `setup`, `start`, `stop` o `dispose`.

- **Servidor:** `makeTestApp(…, { extension: sampleExtension() })` la activa (y lanza si no queda activa). `app.extensions` permite activarla y desactivarla en caliente.
- **Pruebas de core:** un oyente en `ctx.hooks` y `afterCommitIdle(ctx)` para esperar lo que corre tras el commit.
- **Web:** `setChunkImporterForTests` (en `apps/web/src/extensions/loader.ts`) inyecta un trozo falso. `apps/web/src/extensions/extensions.test.tsx` tiene ejemplos de cada ranura.
- Corre también `pnpm --filter @cactusdeck/pulso-core test:pg` si el módulo tiene datos: las migraciones y los oyentes deben funcionar en los dos dialectos.
