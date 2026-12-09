[English](../../integrations/import.md)

# Importar desde Jira, Linear y Trello

Trae tus proyectos de otra herramienta a Ocicat con el archivo que esa herramienta te deja exportar. No hace falta darle a Ocicat acceso a tu cuenta de Jira, Linear o Trello: Ocicat solo lee el archivo que subes y no llama a ningún servicio externo.

Lo que ya tienes en Ocicat **no cambia**: cada proyecto del archivo se convierte en un proyecto **nuevo**.

## Antes de empezar

- Solo un **administrador del espacio**, desde el navegador, puede importar (Ajustes → Integraciones → Importar). Un token de acceso no puede.
- El archivo pesa como máximo **25 MB** y trae como máximo **20.000 tareas**. Si trae más, Ocicat lo rechaza y dice cuántas hay: divídelo por proyecto en el origen.
- Solo hay **una importación activa** por espacio. Subir un archivo nuevo antes de empezar descarta el anterior.
- Prueba primero con un archivo pequeño: la importación crea proyectos, y quitarlos después da trabajo.

## Cómo sacar el archivo

### Jira (CSV)

1. Pon tu perfil de Jira en **inglés**: Ocicat lee la exportación de Jira con las columnas en inglés (`Summary`, `Issue key`, `Status`…). En otro idioma las columnas se llaman distinto y Ocicat no reconocerá el archivo.
2. En Jira, abre **Filters → View all issues** y elige el proyecto (o déjalos todos).
3. Pulsa **Export → Export Excel CSV (all fields)** y guarda el archivo `.csv`.

Hace falta que el archivo traiga al menos las columnas `Summary` y `Status`, y `Issue key` o `Issue id`.

### Linear (CSV)

1. En Linear, abre los ajustes del espacio → **Import / Export**.
2. Pulsa **Export CSV**. Linear te manda el archivo por correo cuando está listo.

### Trello (JSON)

1. En Trello, abre el tablero y su menú (…) → **Imprimir, exportar y compartir → Exportar como JSON**.
2. Guarda como archivo `.json` la página que se abre. Un tablero por archivo.

## Importar paso a paso

1. En Ocicat, abre Ajustes → Integraciones → **Importar**, elige de dónde viene el archivo, súbelo y pulsa **Subir y revisar**. Ocicat lo lee y te propone cómo importarlo; todavía no crea nada.
2. **Revisa** la propuesta:
   - **Proyectos.** Cada proyecto del archivo será un proyecto nuevo. Elige su nombre y su **clave**, el prefijo de sus tareas (`OCI` en `OCI-12`). La clave tiene que estar libre en el espacio y no repetirse entre los proyectos de la importación.
   - **Estados.** Cada estado del archivo pasa a una categoría de Ocicat (por hacer, en curso, hecho, cancelado). Ocicat la propone por el nombre («Done», «Hecho» o «Closed» son «hecho»; «In Progress», «en curso»…) y, en Jira, por la categoría que traiga el archivo. Cámbiala si no te gusta. Si falta alguna categoría, Ocicat añade su propio estado.
   - **Personas.** Elige qué miembro de tu espacio recibe las tareas de cada persona del archivo. Ocicat propone la pareja por **correo** y, si el archivo no lo trae (Jira y Trello casi nunca), por **nombre exacto** cuando solo hay un miembro con ese nombre.
   - **Avisos.** Lo que Ocicat no pudo leer o va a ajustar.
3. Pulsa **Importar**. La importación corre en segundo plano y puedes salir de la página: al volver verás el progreso («N de M tareas»). Puedes **Cancelar** mientras corre: lo ya importado se queda.
4. Al terminar verás cuántas tareas y comentarios entraron, los proyectos creados y las tareas **omitidas** con su motivo.

Si te equivocas con los nombres o las claves, descarta el archivo antes de pulsar Importar: aún no se ha creado nada.

## Qué se importa

| Ocicat                 | Jira                                 | Linear                                 | Trello                                    |
| ---------------------- | ------------------------------------ | -------------------------------------- | ----------------------------------------- |
| Proyecto               | cada `Project key`                   | cada equipo (`Team`)                   | el tablero                                |
| Estados                | `Status`                             | `Status`                               | las listas abiertas                       |
| Tarea                  | cada incidencia                      | cada incidencia                        | cada tarjeta                              |
| Tipo                   | Bug, Story y Epic; el resto es tarea | tarea                                  | tarea                                     |
| Prioridad              | Highest, High, Medium, Low…          | Urgent, High, Medium, Low, No priority | sin prioridad                             |
| Etiquetas              | `Labels`                             | `Labels`                               | etiquetas (si no tienen nombre, el color) |
| Asignada a             | `Assignee`                           | `Assignee`                             | el primer miembro                         |
| Padre y épica          | `Parent`, `Epic Link`                | `Parent issue`                         | no aplica                                 |
| Fecha límite           | `Due Date`                           | `Due Date`                             | fecha de la tarjeta                       |
| Estimación             | `Story Points`                       | `Estimate`                             | no aplica                                 |
| Comentarios            | `Comment`                            | no vienen en el CSV                    | acciones de comentario                    |
| Listas de comprobación | no aplica                            | no aplica                              | pasan a texto dentro de la descripción    |
| Adjuntos               | como enlaces en la descripción       | no aplica                              | como enlaces en la descripción            |

Cómo quedan las tareas:

- **Fechas originales.** Conservan su fecha de creación y de resolución. Los números (`OCI-1`, `OCI-2`…) se dan por orden de la fecha de creación en el origen: no son los del origen.
- **Origen.** Al final de la descripción hay una línea «Importado de Jira: ABC-12» con la referencia original.
- **Personas sin pareja.** La tarea queda sin asignar y la descripción dice «Asignada originalmente a …». Un comentario de alguien sin pareja se importa sin autor y empieza por «**Nombre** escribió:».
- **Padres.** Se enlazan aunque el padre aparezca después del hijo. Un padre que no está en el archivo, que está en otro proyecto o que cerraría un ciclo se omite y la tarea se importa sin padre.
- **Tarjetas archivadas de Trello** van a un estado «Archivadas», como canceladas, que puedes cambiar al revisar.
- **Visibilidad.** Los proyectos nuevos son visibles para todo el espacio. Cámbialo después en los ajustes de cada proyecto.
- **Historial.** Cada tarea tiene un solo registro, «creada», hecho por el nombre del origen (Jira, Linear o Trello).

## Qué no se importa

- **Sprints** de Jira y **ciclos** de Linear: Ocicat lo avisa. Planifica los ciclos de nuevo en Ocicat.
- **Los comentarios de Linear**: su CSV no los trae.
- **Los archivos adjuntos** como archivos: solo sus enlaces, que siguen apuntando al servicio de origen.
- Campos personalizados, flujos de trabajo, permisos, tableros, vistas guardadas, historial de cambios, registros de tiempo y observadores.
- Menciones: un `@nombre` de los comentarios importados no avisa a nadie.
- Trello exporta como mucho **1.000 acciones** por tablero; si el archivo llega a ese tope, los comentarios más antiguos pueden faltar y Ocicat lo avisa.

Mientras importa, Ocicat **no** manda correos ni avisos, no dispara webhooks y no despierta a ningún agente: importar 5.000 tareas no llena de mensajes a tu equipo.

Los textos se ajustan a los límites de Ocicat: los títulos se cortan a 200 caracteres, las tareas se quedan con 20 etiquetas como mucho y los comentarios con 10.000 caracteres. La vista de revisión cuenta cuántos casos hay.

## Problemas frecuentes

- **«No reconocemos las columnas. Ocicat lee la exportación de Jira con las columnas en inglés…».** El CSV de Jira está en otro idioma. Cambia el idioma de tu perfil de Jira a inglés y vuelve a exportar.
- **«Este archivo no parece una exportación de Jira».** Elegiste otro origen que el del archivo (por ejemplo un CSV de Linear como si fuera de Jira).
- **«El archivo tiene N tareas; el máximo es 20.000».** Exporta por proyecto o por filtro.
- **«Esa clave ya está en uso en este espacio».** Elige otra clave para ese proyecto en la revisión.
- **La importación se quedó «En cola».** Empieza en unos segundos. Si no se mueve y reiniciaste el servidor, Ocicat la retoma al arrancar.
- **Una importación cancelada dejó proyectos a medias.** Se quedan; archívalos o bórralos desde sus ajustes.
