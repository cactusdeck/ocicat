[English](../../mcp/claude-ai.md)

# Conectar claude.ai

Añade tu Ocicat a claude.ai como conector personalizado y Claude podrá trabajar sobre tus tareas en una conversación.

## Requisitos

- Un Ocicat accesible desde internet por **https**. claude.ai no llega a `localhost` ni a una red privada.
- Un plan de claude.ai que permita conectores personalizados. Si no ves la opción, revisa tu plan o pregunta al dueño de tu organización.
- Tu cuenta de Ocicat. No necesitas un token.

## Pasos

1. En claude.ai abre **Ajustes → Conectores → Añadir conector personalizado**.
2. Pega la dirección del MCP de tu instalación:

   ```
   https://{tu-dominio}/mcp
   ```

3. Confirma. claude.ai abre Ocicat en el navegador: inicia sesión y elige qué permiso das.
4. De vuelta en claude.ai, activa el conector en tu conversación y pide algo, por ejemplo «lista las tareas abiertas de mi proyecto».

## Si no funciona

- Abre la dirección en un navegador: debe responder desde internet y usar un certificado https válido.
- Pulsa **Probar conexión** en Ocicat, en **Ajustes → Agentes y MCP**, para ver si la conexión llegó.
- Para limitar lo que Claude puede hacer, dale solo lectura cuando Ocicat pregunte qué permiso das.
