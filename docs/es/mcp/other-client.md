[English](../../mcp/other-client.md)

# Conectar otro cliente

Cualquier cliente que hable MCP puede usar tu Ocicat: directamente por HTTP, o con el puente stdio cuando solo habla stdio.

## Requisitos

- Un Ocicat accesible por **https**.
- Tu cuenta de Ocicat y un [token personal](README.md#iniciar-sesión-o-usar-un-token), salvo que tu cliente pueda iniciar sesión por sí solo.

## Por HTTP

Un cliente que habla MCP por HTTP necesita la dirección:

```
https://{tu-dominio}/mcp
```

y, si no usa inicio de sesión, esta cabecera con tu token:

```
Authorization: Bearer <TU_TOKEN>
```

Cambia `<TU_TOKEN>` por tu token.

## Con el puente stdio

Un cliente que solo habla stdio puede ejecutar el puente, `ocicat-mcp`, que necesita Node 22 o superior. La forma más simple, sin token:

```sh
npx ocicat-mcp --url https://{tu-dominio}/mcp
```

Con un token, pásalo por el entorno: así nunca aparece en la lista de procesos.

```sh
OCICAT_TOKEN=<TU_TOKEN> npx ocicat-mcp --url https://{tu-dominio}/mcp
```

El puente acepta `http://` solo para `localhost`; para otro host pide `--allow-http` y avisa de que el token viaja sin cifrar. Ejecuta `npx ocicat-mcp --help` para ver todas las opciones.

## Tokens con límites

Para un agente que corre por su cuenta, crea un token que solo pueda hacer lo que necesita, en **Ajustes → Agentes y MCP → Crear token**:

- **Solo lectura** para un agente que informa y no cambia nada.
- **Solo algunos proyectos**, para que nunca vea el resto.
- Una **caducidad**: una tarea de CI rara vez necesita un token que no caduque.

Un token por agente o máquina: cuando dejes de confiar en uno, lo revocas y los demás siguen funcionando.

## Si no funciona

- Pulsa **Probar conexión** en Ocicat, en **Ajustes → Agentes y MCP**.
- Una respuesta `401` significa que el token es incorrecto, está revocado o caducó. Un token de solo lectura no puede crear ni cambiar nada: el agente recibe un error cuando lo intenta.
