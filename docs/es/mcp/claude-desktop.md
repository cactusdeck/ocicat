[English](../../mcp/claude-desktop.md)

# Conectar Claude Desktop

Claude Desktop se conecta a tu Ocicat igual que claude.ai. Si prefieres un puente local, hay una segunda forma con un token.

## Requisitos

- Un Ocicat accesible por **https**.
- Claude Desktop, con la opción de añadir conectores personalizados.
- Tu cuenta de Ocicat. La primera forma no necesita token. La segunda necesita un [token personal](README.md#iniciar-sesión-o-usar-un-token) y Node 22 o superior.

## Pasos

1. En Claude Desktop abre **Ajustes → Conectores → Añadir conector personalizado**.
2. Pega la dirección del MCP de tu instalación:

   ```
   https://{tu-dominio}/mcp
   ```

3. Confirma, inicia sesión en Ocicat en el navegador cuando lo pida y elige qué permiso das.

## Con el puente stdio

Si no puedes añadir un conector, Claude Desktop puede arrancar el puente de Ocicat por sí mismo. Edita su `claude_desktop_config.json` (en macOS en `~/Library/Application Support/Claude/`, en Windows en `%APPDATA%\Claude\`) y añade el servidor:

```json
{
	"mcpServers": {
		"ocicat": {
			"command": "npx",
			"args": ["-y", "ocicat-mcp", "--url", "https://{tu-dominio}/mcp"],
			"env": { "OCICAT_TOKEN": "<TU_TOKEN>" }
		}
	}
}
```

Cambia `<TU_TOKEN>` por tu token y reinicia Claude Desktop. El token va en el entorno para que nunca aparezca en la lista de procesos.

## Si no funciona

- Pulsa **Probar conexión** en Ocicat, en **Ajustes → Agentes y MCP**.
- Con el puente, ejecuta `npx ocicat-mcp --help` en una terminal para comprobar que Node y el puente arrancan.
