[English](../../mcp/README.md)

# Conectar un agente de IA (MCP)

Ocicat habla MCP (el Model Context Protocol): un agente de IA puede buscar, leer y crear tareas, moverlas y comentarlas, con **tus mismos permisos** y nada más. Estas guías muestran cómo conectar cada cliente a tu instalación.

Términos que usan estas guías: espacio, proyecto, tarea, ciclo, hito.

## Qué necesitas

- Un Ocicat en marcha al que se llegue por **https**. Servicios como claude.ai llaman a tu instalación desde internet, así que `localhost` no les sirve. Sí sirve para Claude Code, Cursor y otros clientes en la misma máquina.
- Tu propia cuenta de Ocicat.
- La **dirección del MCP** de tu instalación: `https://{tu-dominio}/mcp`. Cambia `{tu-dominio}` por el dominio en el que instalaste Ocicat. La pantalla de Ocicat **Ajustes → Agentes y MCP** muestra la dirección exacta y, por cliente, los mismos bloques que dan estas guías.

## Elige tu cliente

| Cliente                     | Guía                                |
| --------------------------- | ----------------------------------- |
| claude.ai (en el navegador) | [claude.ai](claude-ai.md)           |
| Claude Desktop              | [Claude Desktop](claude-desktop.md) |
| Claude Code (terminal)      | [Claude Code](claude-code.md)       |
| Cursor                      | [Cursor](cursor.md)                 |
| VS Code                     | [VS Code](vscode.md)                |
| Windsurf                    | [Windsurf](windsurf.md)             |
| Cualquier otro cliente      | [Otro cliente](other-client.md)     |

## Iniciar sesión o usar un token

La mayoría de los clientes **te hacen iniciar sesión** la primera vez: abren Ocicat en el navegador, inicias sesión, eliges qué permiso das y no hace falta nada más. Es la forma más fácil y la que las guías usan primero.

Un cliente que no puede iniciar sesión por sí solo necesita un **token personal**. Crea uno en **Ajustes → Agentes y MCP → Crear token**:

- **Permiso.** _Solo lectura_ puede buscar y leer tareas y no cambia nada. _Lectura y escritura_ también crea y edita tareas y comentarios.
- **Proyectos.** Todos los proyectos que puedes ver, o solo los que elijas.
- **Caduca.** Tras unos días, tras un año o nunca.

El token se muestra **una sola vez**, al terminar: cópialo entonces. Puedes revocarlo cuando quieras desde la misma pantalla, y cualquier agente que lo use deja de funcionar al instante. Trátalo como una contraseña.

Cuando restableces o cambias tu contraseña, o un administrador desactiva tu cuenta, tus tokens y los accesos de tus agentes terminan para siempre: crea tokens nuevos y vuelve a conectar los agentes.

Desactivar una cuenta también revoca, para siempre, los tokens que esa persona creó para los miembros agente de un espacio de trabajo (los agentes siguen activos y conservan los tokens que crearon otros). Un token creado con Ocicat 1.0.0 no tiene registrado quién lo creó y no se revoca así. Mientras quede alguno activo, **Ajustes → Miembros agente** muestra un aviso que los lista, con su agente y cuándo se creó y se usó por última vez cada uno: si alguno lo hizo una persona que desactivaste, revócalo ahí (uno a uno o todos a la vez).

## Comprueba que funciona

En **Ajustes → Agentes y MCP**, pulsa **Probar conexión** y usa el cliente: aparece en la lista como conectado, y «Funciona» aparece tras la primera herramienta que usa.
