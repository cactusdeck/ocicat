[English](../../integrations/webhooks.md)

# Webhooks

Un webhook avisa a otra aplicación cuando pasa algo en las tareas de tu espacio: Ocicat hace un `POST` con un cuerpo JSON, firmado, a la dirección que tú elijas. Sirve para publicar en un chat, lanzar una automatización o mantener sincronizado otro sistema.

Esta guía cubre cómo crearlos, qué reciben tus servidores y cómo comprobar que el aviso viene de tu Ocicat. Los webhooks de **agentes** (el aviso que despierta a un agente al asignarle una tarea) son otra cosa y se explican en Ajustes → Agentes.

## Crear un webhook

Solo lo hace un administrador del espacio, desde el navegador (Ajustes → Integraciones → Webhooks → **Añadir webhook**). Un token de acceso no puede: los tokens no administran.

1. **Dirección (URL).** Tiene que empezar por `https://`. Para pruebas en tu red puedes usar `http://` o una dirección privada, pero solo si un administrador de la instalación marca el webhook como **Red local**. La marca solo abre las redes privadas: Ocicat nunca llama a sí mismo ni a direcciones bloqueadas (como las de metadatos de la nube), esté o no marcado el webhook.
2. **Eventos.** Marca los que quieras recibir (más abajo).
3. **Proyectos.** Todos (también los que crees más adelante) o solo algunos.
4. Pulsa **Crear webhook**. Verás el **secreto** (`whsec_…`) **una sola vez**: cópialo ahora. Con él compruebas la firma. Si lo pierdes, usa **Rotar secreto**: el anterior deja de valer al momento y también las entregas pendientes se firman con el nuevo.

Un espacio puede tener hasta **20** webhooks.

**Redes solo IPv6 detrás de NAT64.** El filtro de direcciones también juzga una dirección IPv6 por la dirección IPv4 a la que la traduciría una pasarela NAT64, cuando tiene la forma exacta de RFC 6052: el prefijo conocido `64:ff9b::/96`, cualquier prefijo `/96` y las direcciones que sintetiza un servidor DNS64 (los bits 64-71 y los bytes que siguen a la dirección IPv4 a cero). Las direcciones de `64:ff9b:1::/48` se rechazan siempre. Una pasarela con su propio prefijo de `/32` a `/64` puede traducir también direcciones cuyos bits 64-71 o bytes finales no son cero, y Ocicat no puede distinguirlas de equipos públicos corrientes. Si Ocicat funciona en una red solo IPv6 detrás de una pasarela así, no confíes solo en el filtro: bloquea los rangos privados, de bucle local, de enlace local y de metadatos de la nube a nivel de red (en la pasarela o en un cortafuegos) para el tráfico que sale de Ocicat.

## Eventos

| Evento                | Cuándo                                                                      |
| --------------------- | --------------------------------------------------------------------------- |
| `task.created`        | Alguien crea una tarea, también por la API o un agente.                     |
| `task.updated`        | Cambia algo de una tarea; el aviso trae `changes` con los campos.           |
| `task.status_changed` | Una tarea pasa a otro estado (además llega un `task.updated` con `status`). |
| `task.deleted`        | Una tarea va a la papelera.                                                 |
| `task.restored`       | Una tarea vuelve de la papelera.                                            |
| `comment.created`     | Alguien comenta una tarea; el aviso no lleva el texto.                      |

Además hay `ping`, que solo sale cuando pulsas **Probar**.

Una tarea nueva solo manda `task.created` (no un `task.updated` al lado). Un cambio de varias cosas a la vez manda **un** `task.updated` que las nombra todas. Los nombres posibles de `changes` son: `title`, `description`, `status`, `priority`, `estimate`, `start_date`, `due_date`, `parent`, `type`, `epic`, `cycle`, `milestone`, `assignees`, `labels`, `relations`, `attachments`, `fields` y `links`.

`links` aparece cuando una pull request o un commit de GitHub se enlaza a la tarea, o cuando uno de esos enlaces cambia de estado (por ejemplo de abierta a fusionada). Mira la guía de [GitHub](github.md).

## Qué recibes

Una petición `POST` con `Content-Type: application/json` y estas cabeceras:

| Cabecera           | Qué dice                                                             |
| ------------------ | -------------------------------------------------------------------- |
| `ocicat-signature` | La firma, con la forma `t=<segundos>,v1=<firma>`.                    |
| `ocicat-event`     | El evento: `task.created`, `comment.created`, `ping`…                |
| `ocicat-delivery`  | El identificador de **esta entrega**. Cambia si pulsas **Reenviar**. |
| `user-agent`       | `Ocicat-Webhook`.                                                    |

El cuerpo lleva solo referencias, nunca descripciones ni textos de comentarios:

```json
{
	"id": "0001c9f0-example",
	"event": "task.updated",
	"at": 1790000000000,
	"workspaceId": "ws_1",
	"projectId": "prj_1",
	"actor": { "id": "usr_1", "name": "Ana", "kind": "person" },
	"task": {
		"id": "tsk_1",
		"ref": "OCI-12",
		"title": "Arreglar el login",
		"url": "https://tablero.miempresa.com/w/acme/t/OCI-12",
		"status": { "id": "sts_1", "name": "En curso", "category": "started" },
		"priority": "high",
		"assigneeIds": ["usr_2"]
	},
	"changes": ["status", "assignees"]
}
```

- `id` identifica el **suceso**: es el mismo si reenvías la entrega. Úsalo para no procesar dos veces lo mismo.
- `at` son milisegundos desde 1970.
- `actor` es quien hizo el cambio; es `null` cuando lo hizo el sistema.
- `comment.created` añade `comment: { "id", "url" }`.
- `ping` no lleva `task` y su `projectId` es `null`.
- Para leer la tarea completa, abre `task.url` o consúltala con la API.

Ocicat construye el cuerpo **al enviarlo**, con los permisos de quien creó el webhook. Si esa persona ya no existe, está desactivada o ya no puede ver la tarea, la entrega se marca como **Omitida** y no se manda nada.

## Comprobar la firma

Comprueba siempre la firma: sin ella cualquiera que conozca tu dirección podría fingir avisos.

La firma es un HMAC-SHA256, en hexadecimal, del texto `t.cuerpo` (los segundos, un punto y el cuerpo **tal como llegó**) con el secreto del webhook.

1. Lee el cuerpo **crudo** antes de interpretarlo como JSON. Si lo conviertes y lo vuelves a escribir, los bytes cambian y la firma no coincide.
2. Calcula la firma con tu secreto y compárala con `v1` **en tiempo constante**.
3. Rechaza los avisos con más de 5 minutos de diferencia en `t`: así nadie puede reenviar uno viejo.

### Node

Este ejemplo funciona tal cual con Node 18 o más reciente, sin dependencias. `verifyOcicatSignature` comprueba la firma; `receiver` es un servidor completo que la usa y evita procesar dos veces el mismo suceso.

```js
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

/** `header` es el valor de ocicat-signature; `rawBody`, el cuerpo sin tocar (Buffer o texto). */
export function verifyOcicatSignature(
	secret,
	header,
	rawBody,
	nowMs = Date.now(),
) {
	const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header ?? ""));
	if (!m) return false;
	if (Math.abs(nowMs / 1000 - Number(m[1])) > 300) return false;
	const expected = createHmac("sha256", secret)
		.update(`${m[1]}.`)
		.update(rawBody)
		.digest();
	return timingSafeEqual(Buffer.from(m[2], "hex"), expected);
}

/** Un servidor que acepta avisos firmados y llama a `onEvent(cuerpo)` una vez por suceso. */
export function receiver(secret, onEvent) {
	const seen = new Set(); // en producción, guarda los ids en tu base de datos
	return createServer((req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks);
			if (
				!verifyOcicatSignature(secret, req.headers["ocicat-signature"], raw)
			) {
				res.writeHead(401).end();
				return;
			}
			const body = JSON.parse(raw.toString("utf8"));
			if (!seen.has(body.id)) {
				seen.add(body.id);
				onEvent(body, req.headers["ocicat-event"]);
			}
			res.writeHead(204).end(); // cualquier 2xx cuenta como entregado
		});
	});
}
```

### Python

Este ejemplo usa solo la biblioteca estándar. Necesita Python 3.10 o más reciente. Con Flask, Django o FastAPI, pásale los bytes crudos del cuerpo (`request.get_data()`, `request.body`, `await request.body()`).

```python
import hashlib
import hmac
import re
import time


def verify_ocicat_signature(secret: str, header: str, raw_body: bytes, now: float | None = None) -> bool:
    """`header` es el valor de ocicat-signature; `raw_body`, el cuerpo sin tocar."""
    m = re.fullmatch(r"t=(\d+),v1=([0-9a-f]{64})", header or "")
    if not m:
        return False
    if abs((time.time() if now is None else now) - int(m.group(1))) > 300:
        return False
    expected = hmac.new(
        secret.encode(), m.group(1).encode() + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, m.group(2))
```

## Entrega, reintentos y pausa

- Ocicat envía en pasadas de unos 15 segundos. Responde con cualquier código `2xx` en menos de **5 segundos**: eso es una entrega correcta. Procesa el aviso después, no antes de contestar.
- Si falla (otro código, sin respuesta o fuera de tiempo), Ocicat lo reintenta hasta **5 intentos** en total, esperando 1 minuto, 5 minutos, 30 minutos y 2 horas entre ellos. Cada intento fallido, también un reintento, cuenta para la pausa de más abajo. Después la entrega queda como **Fallida**.
- Tras **10 intentos fallidos seguidos** Ocicat **pausa** el webhook y deja de enviar. Verás «En pausa por fallos»: arregla tu receptor y pulsa **Reanudar**. Las entregas que esperan más de 24 horas en la pausa se descartan (quedan como Fallidas), para que no te lleguen de golpe avisos viejos; las más recientes salen al reanudar.
- Si la instalación cambia de clave de secretos y el secreto ya no se puede leer, el webhook se pausa con «En pausa: rota el secreto». Rota el secreto y copia el nuevo en tu receptor.
- Un administrador también puede **Pausar** y **Reanudar** a mano.

El historial de cada webhook (**Historial**) muestra las **50** entregas más recientes con su estado (Pendiente, Entregada, Fallida u Omitida), el código de respuesta y la duración. Ocicat no guarda el cuerpo enviado ni la respuesta, y borra las entregas terminadas pasados 7 días.

**Probar** manda un `ping` al momento y te dice qué respondió tu servidor, incluso con el webhook en pausa. Probar y Reenviar no se reintentan, pero un intento fallido suma al contador de fallos como cualquier otro (y puede pausar el webhook); uno correcto lo pone a cero. **Reenviar** vuelve a mandar una entrega del historial con el mismo `id` de suceso.

No dependas del orden de llegada: dos avisos seguidos pueden llegar al revés tras un reintento. Usa `at` para ordenarlos.

## Problemas frecuentes

- **«Usa una dirección https».** La dirección empieza por `http://` o apunta a la red local y el webhook no está marcado como «Red local». Pídele a un administrador de la instalación que lo marque, o usa una dirección pública con `https://`.
- **Mi receptor dice que la firma no coincide.** Casi siempre es el cuerpo: comprueba que lo lees crudo (sin que tu framework lo convierta antes) y que usas el secreto de **este** webhook, no el de otro.
- **No llega nada de un proyecto.** Mira que el webhook incluya ese proyecto y ese evento, y que quien creó el webhook pueda ver el proyecto.
