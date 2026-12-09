[English](../../mcp/claude-code.md)

# Conectar Claude Code

Claude Code, el cliente de terminal, añade tu Ocicat con un solo comando.

## Requisitos

- Claude Code instalado.
- Un Ocicat accesible por **https**, o en `localhost` si Claude Code corre en la misma máquina.
- Tu cuenta de Ocicat. Un token es opcional.

## Pasos

1. Ejecuta este comando en tu terminal:

   ```sh
   claude mcp add --transport http ocicat https://{tu-dominio}/mcp
   ```

2. Inicia Claude Code y ejecuta `/mcp`: elige **ocicat** e inicia sesión. Claude Code abre el navegador; inicias sesión en Ocicat y eliges qué permiso das.
3. Pide algo, por ejemplo «¿qué tareas tengo asignadas?».

## Con un token

Si prefieres no iniciar sesión por el navegador, crea un [token personal](README.md#iniciar-sesión-o-usar-un-token) y añade la cabecera:

```sh
claude mcp add --transport http ocicat https://{tu-dominio}/mcp --header "Authorization: Bearer <TU_TOKEN>"
```

Cambia `<TU_TOKEN>` por tu token. Para cambiar la conexión, quítala primero con `claude mcp remove ocicat` y añádela de nuevo.

## Si no funciona

- `claude mcp list` muestra si el servidor está conectado.
- Pulsa **Probar conexión** en Ocicat, en **Ajustes → Agentes y MCP**.
