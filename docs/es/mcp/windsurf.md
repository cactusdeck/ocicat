[English](../../mcp/windsurf.md)

# Conectar Windsurf

Windsurf lee sus servidores MCP de un archivo `mcp_config.json`.

## Requisitos

- Windsurf instalado.
- Un Ocicat accesible por **https**, o en `localhost` si Windsurf corre en la misma máquina.
- Tu cuenta de Ocicat. Un token es opcional.

## Pasos

1. Abre tu archivo `mcp_config.json`: en Windsurf, abre el panel de Cascade y sus ajustes de MCP, que tienen un botón para editar el archivo (está en `~/.codeium/windsurf/`).
2. Añade el servidor:

   ```json
   {
     "mcpServers": {
       "ocicat": {
         "serverUrl": "https://{tu-dominio}/mcp"
       }
     }
   }
   ```

3. Guarda y actualiza la lista de MCP en Windsurf. Inicia sesión cuando lo pida.

## Con un token

Si no puedes iniciar sesión, crea un [token personal](README.md#iniciar-sesión-o-usar-un-token) y añade la cabecera:

```json
{
	"mcpServers": {
		"ocicat": {
			"serverUrl": "https://{tu-dominio}/mcp",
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
- Comprueba que el JSON sea válido.
