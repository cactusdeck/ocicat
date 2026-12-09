[English](../../integrations/github.md)

# GitHub

Conecta un repositorio de GitHub y las pull requests y los commits que nombran una tarea (por ejemplo `OCI-12`) se enlazan en su ficha. Si quieres, abrir o fusionar la pull request también mueve la tarea.

No hace falta instalar nada en GitHub ni dar acceso a tu código: GitHub manda sus avisos a una dirección de tu Ocicat, firmados con un secreto que solo conocéis los dos. Ocicat no llama a GitHub y no guarda el código ni el contenido de los commits, solo el título, el estado, el autor y el enlace.

## Conectar un repositorio

Lo hace un administrador del espacio, desde el navegador.

1. En Ocicat, abre Ajustes → Integraciones → GitHub y pulsa **Conectar un repositorio**. Ponle un nombre para reconocerlo, por ejemplo `acme/web`.
2. Ocicat te enseña la **dirección de eventos** y un **secreto**. El secreto se muestra **una sola vez**: copia los dos ahora. La dirección tiene esta forma, y empieza por la dirección pública de tu Ocicat (`OCICAT_PUBLIC_URL`):

   ```
   https://tablero.miempresa.com/api/v1/integrations/github/<id>/events
   ```

3. En GitHub, abre el repositorio y ve a **Settings → Webhooks → Add webhook**.
4. En **Payload URL** pega la dirección de eventos.
5. En **Content type** elige **application/json**.
6. En **Secret** pega el secreto.
7. En «Which events would you like to trigger this webhook?» elige **Let me select individual events** y marca **Pull requests** y **Pushes**.
8. Pulsa **Add webhook**. GitHub manda una prueba (`ping`): en Ocicat verás la hora del **último evento recibido**.

La dirección de Ocicat tiene que ser alcanzable desde internet (GitHub llama a tu servidor). Un espacio puede conectar hasta **20** repositorios.

Para cambiar el secreto, usa **Rotar secreto** en Ocicat: el anterior deja de valer al momento y GitHub no podrá entregar hasta que pegues el nuevo en el webhook del repositorio (Settings → Webhooks → editar → **Update webhook**).

## Cómo se enlazan las tareas

Ocicat busca claves de tarea, como `OCI-12`, en:

- el **título** y la **descripción** de la pull request;
- el nombre de su **rama**;
- el **mensaje** de cada commit que se sube.

Reglas:

- La clave puede ir en mayúsculas o minúsculas (`pul-12` vale) y tiene que ser de un proyecto del espacio que no esté archivado. Valen también las claves anteriores de un proyecto al que le cambiaste la clave.
- `OCI-123` no cuenta como `OCI-12`, y `XOCI-1` no cuenta como `OCI-1`.
- Una dirección como `https://ejemplo.com/OCI-12` no nombra la tarea.
- Cada evento enlaza como mucho **20** tareas distintas.
- Si nombras una tarea que no existe, o de otro espacio, no pasa nada: se ignora.

Cada pull request o commit enlazado aparece en la ficha de la tarea con su título, su autor y su estado (abierta, fusionada o cerrada) y queda anotado en el historial. Un asistente conectado por MCP también los ve: `get_issue` los incluye en su respuesta.

Un commit se considera **fusionado** cuando llega a la rama por defecto del repositorio. Si luego fusionas esa rama en otra, el commit no vuelve a «abierto».

Si reenvías una entrega desde GitHub (Settings → Webhooks → Recent Deliveries → Redeliver), Ocicat lo reconoce por su identificador (`X-GitHub-Delivery`) y no lo aplica dos veces durante 7 días.

## Mover las tareas

En la pantalla de la integración hay dos opciones, activadas al conectar:

- **Mover al abrir la PR.** Al abrir una pull request (que no sea un borrador) o al marcarla como lista para revisión, las tareas que nombra pasan al primer estado «en curso» del proyecto, si todavía no habían empezado.
- **Mover al fusionar.** Al fusionar una pull request, las tareas que nombra pasan al primer estado «hecho» del proyecto, si no estaban ya hechas ni canceladas.

Detalles que conviene saber:

- Solo se mueven las tareas que el **texto actual** de la pull request nombra. Si quitas una clave del título, el enlace que ya existía se queda, pero esa tarea deja de moverse.
- Reabrir una pull request, editarla o cerrarla sin fusionar **no** mueve nada.
- Una tarea que ya está en curso, hecha o cancelada no se mueve hacia atrás.
- Si el proyecto no tiene ningún estado de la categoría a la que habría que mover, la tarea no se mueve y el enlace lo anota.
- Los commits enlazan pero **no mueven** tareas, ni siquiera al llegar a la rama por defecto.
- El cambio queda en el historial como hecho por **GitHub**, con el detalle de la pull request, y avisa a quien sigue la tarea y a los webhooks del espacio. Un cambio de estado hecho por la integración llega como `task.status_changed` y un enlace nuevo o que cambia de estado llega como `task.updated` con `links` en `changes` (mira [Webhooks](webhooks.md)).
- **Deshacer.** Los movimientos de GitHub los puede deshacer un administrador del espacio, en el bloque **Actividad** de la tarea, con el botón **Deshacer** de esa línea, igual que los de un agente. Otros cambios hechos desde la web no se deshacen.

## Seguridad

- La dirección de eventos es pública, pero solo acepta avisos con la firma correcta: Ocicat comprueba la cabecera `X-Hub-Signature-256` (HMAC-SHA256 del cuerpo con tu secreto) **antes** de leer el contenido.
- Una firma mala y una integración que no existe reciben la misma respuesta (`404`), para que nadie descubra qué identificadores existen. Los rechazos repetidos desde una misma dirección se limitan; los avisos firmados nunca.
- Ocicat acepta cuerpos de hasta **1 MB** y solo mira los eventos `pull_request`, `push` y `ping`; el resto responde `204` sin hacer nada.
- Desconectar un repositorio (**Desconectar**) hace que Ocicat deje de recibir sus eventos. Los enlaces que ya tienen las tareas se quedan. Borra también el webhook en GitHub.
- Los tokens de acceso (los de los agentes) no pueden conectar ni administrar integraciones.

## Problemas frecuentes

- **GitHub muestra un error rojo en «Recent Deliveries».** Abre la entrega y mira la respuesta. `404` casi siempre es un secreto equivocado o una integración borrada: rota el secreto y pégalo de nuevo. `400` con «The body is not JSON» es que el tipo de contenido no es `application/json`.
- **No aparece el «último evento recibido».** GitHub no llega a tu Ocicat: comprueba que la dirección pública es alcanzable desde internet y que `OCICAT_PUBLIC_URL` es la que usas en el navegador.
- **La pull request no se enlazó.** Revisa que la clave esté escrita bien y que sea de un proyecto activo del espacio. Los cambios en el texto de una pull request ya abierta se leen cuando GitHub manda un nuevo evento (editarla, subir un commit, etc.).
