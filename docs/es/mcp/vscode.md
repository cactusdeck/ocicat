[English](../../mcp/vscode.md)

# Conectar VS Code

VS Code lee sus servidores MCP de un archivo `mcp.json`.

## Requisitos

- VS Code con soporte de MCP (modo agente de Copilot Chat).
- Un Ocicat accesible por **https**, o en `localhost` si VS Code corre en la misma máquina.
- Tu cuenta de Ocicat. Un token es opcional.

## Pasos

1. En Ocicat, abre **Ajustes → Agentes y MCP**, elige la pestaña **VS Code** y pulsa **Instalar en VS Code**: VS Code se abre y ofrece añadir el servidor. Si prefieres hacerlo a mano, sigue con los pasos siguientes.
2. Abre la paleta de comandos y ejecuta **MCP: Open User Configuration**, o crea `.vscode/mcp.json` en un proyecto.
3. Añade el servidor:

   ```json
   {
     "servers": {
       "ocicat": {
         "type": "http",
         "url": "https://{tu-dominio}/mcp"
       }
     }
   }
   ```

4. Guarda, arranca el servidor **ocicat** desde el enlace que aparece sobre él e inicia sesión cuando lo pida.

## Con un token

Si no puedes iniciar sesión, crea un [token personal](README.md#iniciar-sesión-o-usar-un-token) y añade la cabecera:

```json
{
	"servers": {
		"ocicat": {
			"type": "http",
			"url": "https://{tu-dominio}/mcp",
			"headers": {
				"Authorization": "Bearer <TU_TOKEN>"
			}
		}
	}
}
```

Cambia `<TU_TOKEN>` por tu token.

## Si no funciona

- Pulsa **Probar conexión** en Ocicat, en **Ajustes → Agentes y MCP**.
- En VS Code, ejecuta **MCP: List Servers** para ver el estado y el registro del servidor.
