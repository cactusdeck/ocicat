<p align="center">
  <img src="docs/images/ocicat-mark.svg" alt="Ocicat" width="96" height="96">
</p>

# Ocicat

[English](README.md) · [Página del producto](https://cactusdeck.com/es/ocicat/) · [Demo en vivo](https://ocicat.cactusdeck.com)

Ocicat es un tablero autoalojado para planificar y seguir el trabajo, en el espíritu de Jira y Linear. Es de código abierto (AGPL-3.0) y está pensado para correr en un servidor pequeño: un contenedor, tu propio dominio, tus datos.

Estado: versión 1.0. La imagen se publica como `ghcr.io/cactusdeck/ocicat:1.0` (amd64 y arm64). Las novedades y todo lo demás sobre el producto: [cactusdeck.com/es/ocicat](https://cactusdeck.com/es/ocicat/).

![El tablero de un proyecto en Ocicat: tareas en columnas, con etiquetas, responsables y fechas límite](docs/images/demo-board-es.png)

## Qué hace

- **Planifica y da seguimiento.** Espacios y proyectos con tablero, lista, backlog, línea de tiempo y calendario; ciclos, hitos y hoja de ruta; etiquetas, prioridades, épicas, comentarios y una bandeja.
- **Trabaja con agentes de IA.** Ocicat habla MCP: un agente como Claude puede buscar, crear, mover y comentar tareas, con tus mismos permisos. [Conecta uno](docs/es/mcp/README.md).
- **Encaja con tus herramientas.** Webhooks firmados, integración con GitHub, importación desde Jira, Linear y Trello, y una exportación completa.
- **Pequeño y rápido.** Unos 90 MB de memoria en reposo, medidos dentro del contenedor. Los presupuestos se prueban: una primera carga de menos de 250 KB de JavaScript, un tablero de mil tareas en menos de un segundo.
- **SQLite o PostgreSQL.** SQLite de fábrica; PostgreSQL 16 cuando quieras.
- Interfaz en **inglés y español**, con temas claro y oscuro.

Puedes probarlo sin instalar nada: la [demo en vivo](https://ocicat.cactusdeck.com) corre entera en tu navegador y guarda ahí sus datos.

## Instalar en 5 minutos

Necesitas un servidor Linux pequeño (1 GB de memoria), un dominio con un registro A que apunte a él y Docker. En el servidor:

```sh
git clone https://github.com/cactusdeck/ocicat.git
cd ocicat/deploy
sh install.sh
```

El asistente te pide el dominio, escribe la configuración, arranca Ocicat detrás de Caddy (https automático) y te muestra el enlace de configuración. Para Coolify, Easypanel o Railway, que ponen su propio https delante, usa `deploy/docker-compose.platform.yml`. Las guías paso a paso están en [docs/es/install/](docs/es/install/README.md).

## Conectar un agente de IA

La dirección del MCP de Ocicat es `https://{tu-dominio}/mcp`. La mayoría de los clientes te hacen iniciar sesión la primera vez; el token es para los que no pueden.

![El agente guionizado de la demo creando tres tareas por MCP](docs/images/demo-agent-es.png)

Una guía por cliente: [claude.ai](docs/es/mcp/claude-ai.md), [Claude Desktop](docs/es/mcp/claude-desktop.md), [Claude Code](docs/es/mcp/claude-code.md), [Cursor](docs/es/mcp/cursor.md), [VS Code](docs/es/mcp/vscode.md), [Windsurf](docs/es/mcp/windsurf.md) y [cualquier otro cliente](docs/es/mcp/other-client.md), con el puente stdio `npx ocicat-mcp --url https://{tu-dominio}/mcp`.

## Documentación

- [Instalación](docs/es/install/README.md): instalar, configuración, copias y actualizaciones, PostgreSQL, plataformas y problemas frecuentes; también [sin Docker](docs/es/install/without-docker.md).
- [Guías de MCP](docs/es/mcp/README.md): conectar un agente de IA, una guía por cliente.
- [Integraciones](docs/es/integrations/webhooks.md): [webhooks](docs/es/integrations/webhooks.md), [GitHub](docs/es/integrations/github.md), [importación](docs/es/integrations/import.md) y [exportación](docs/es/integrations/export.md).
- [Licencia y módulo](docs/es/license.md), y [extensiones](docs/es/extensions.md) para quien escribe módulos.

Documentación en inglés: [docs/](docs/install/README.md).

## Desarrollo

Requisitos: Node 22 y pnpm 10.

```sh
pnpm install
pnpm dev        # servidor de la API y servidor de desarrollo web juntos
pnpm test       # pruebas unitarias y de integración
pnpm start      # compila todo y sirve la web desde el servidor (necesita OCICAT_PUBLIC_URL)
pnpm exec playwright install chromium   # una vez, para las pruebas de extremo a extremo
pnpm e2e        # compila y luego corre las pruebas de extremo a extremo (cadenas en SQLite y la cadena light-es-pg en PostgreSQL)
pnpm check:bundle && pnpm check:rss     # presupuestos de tamaño (250 KB gzip) y de memoria (300 MB)
pnpm check:rss --docker   # el presupuesto de memoria en la imagen Linux (antes docker build -t ocicat:check --build-arg OCICAT_VERSION=local .); en macOS check:rss a secas solo informa
pnpm check:perf    # mil tareas: tablero < 1 s, un movimiento < 100 ms (necesita la compilación; corre aparte de e2e)
pnpm check:docker  # construye la imagen como ocicat:check y la comprueba, sola y detrás de Caddy (necesita Docker)
```

PostgreSQL en las pruebas. Las comprobaciones que necesitan uno real usan `OCICAT_TEST_PG_URL` (la URL de un superusuario de un PostgreSQL de pruebas) o, sin ella, arrancan un `postgres:16` desechable en Docker y lo quitan al final:

```sh
pnpm --filter @ocicat/core test:pg        # pruebas del core en PostgreSQL con PGlite (sin servidor; igual para el paquete del servidor)
pnpm --filter @ocicat/core test:postgres  # con postgres-js contra OCICAT_TEST_PG_URL (el trabajo postgres de CI)
OCICAT_E2E_DB=sqlite pnpm e2e        # sqlite | postgres | all (sin definir: all cuando hay Docker u OCICAT_TEST_PG_URL)
OCICAT_E2E_IMAGE=ghcr.io/cactusdeck/ocicat@sha256:… pnpm e2e  # sobre la imagen publicada, descargada antes (todas menos license.spec.ts); una construida aquí (Id o etiqueta, con la etiqueta de este commit) necesita OCICAT_E2E_IMAGE_LOCAL=1
OCICAT_PERF_DB=postgres pnpm check:perf
pnpm check:rss --postgres           # también --docker --postgres: la imagen y un postgres:16 en una red de Docker
pnpm check:docker --postgres        # también deploy/docker-compose.postgres.yml
```

## Notas de configuración

- `OCICAT_TRUST_PROXY` decide si la dirección del cliente sale del salto más a la derecha de `X-Forwarded-For` (se usa para los límites de peticiones). **Defínela en toda instalación**: `0` si la gente llega a Ocicat directamente (también en una red privada), `1` si un proxy es la única entrada. Sin definir (el valor por defecto) se fía de la cabecera siempre que la conexión viene de una dirección de loopback o privada, que es como un proxy inverso en el mismo equipo o red (Caddy, Coolify, Easypanel) llega a Ocicat, pero también como llega cualquier otro equipo o contenedor de esa red: ese puede entonces elegir la dirección a la que cuentan sus peticiones, saltarse los límites por dirección o agotar los de otra persona. Ver [Configuración](docs/es/install/configuration.md#ocicat_trust_proxy).
- `OCICAT_MIN_FREE_MB` (512 por defecto) es el espacio libre que debe dejar en el volumen una subida a disco; bájalo solo en volúmenes pequeños.
- En una instalación nueva con un `OCICAT_PUBLIC_URL` público, Ocicat imprime una línea al arrancar, `To set up Ocicat, open: <OCICAT_PUBLIC_URL>/setup?token=<token>`, y la configuración solo funciona por ese enlace. El token vive en memoria y cambia en cada reinicio. Con una URL `localhost` (desarrollo) no hace falta token, y Ocicat escucha solo en `127.0.0.1` (en la imagen de Docker, en el puerto que publica el contenedor).

## Contribuir

Los informes de errores, las ideas y los pull requests son bienvenidos: lee [CONTRIBUTING.md](CONTRIBUTING.md) (en inglés). El código solo se fusiona de quienes han firmado el [acuerdo de licencia de contribuidores](CLA.es.md) ([versión en inglés](CLA.md)); se firma una vez, con un comentario en tu primer pull request.

## Licencia

GNU Affero General Public License v3.0 únicamente. Consulta [LICENSE](LICENSE).
