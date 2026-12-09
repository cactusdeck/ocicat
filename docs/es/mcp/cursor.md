[English](../../mcp/cursor.md)

# Conectar Cursor

Cursor lee sus servidores MCP de un archivo `mcp.json`.

## Requisitos

- Cursor instalado.
- Un Ocicat accesible por **https**, o en `localhost` si Cursor corre en la misma máquina.
- Tu cuenta de Ocicat. Un token es opcional.

## Pasos

1. En Ocicat, abre **Ajustes → Agentes y MCP**, elige la pestaña **Cursor** y pulsa **Instalar en Cursor**: Cursor se abre y añade el servidor. Si prefieres hacerlo a mano, sigue con los pasos siguientes.
2. Abre tu archivo `mcp.json`: `~/.cursor/mcp.json` para todos los proyectos, o `.cursor/mcp.json` dentro de uno.
3. Añade el servidor:

   ```json
   {
     "mcpServers": {
       "ocicat": {
         "url": "https://{tu-dominio}/mcp"
       }
     }
   }
   ```

4. Guarda. En los ajustes de Cursor, en MCP, aparece el servidor **ocicat**: actívalo e inicia sesión cuando lo pida.

## Con un token

Si tu Cursor no puede iniciar sesión, crea un [token personal](README.md#iniciar-sesión-o-usar-un-token) y añade la cabecera:

```json
{
	"mcpServers": {
		"ocicat": {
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
- Comprueba que el JSON sea válido: una coma de más basta para que Cursor ignore el archivo.
