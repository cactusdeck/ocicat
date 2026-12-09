[English](../../integrations/export.md)

# Exportar

Descarga tus datos para guardarlos o llevarlos a otra herramienta. Hay dos formatos y dos alcances:

|          | Espacio entero                            | Un proyecto                     |
| -------- | ----------------------------------------- | ------------------------------- |
| **JSON** | todo lo del espacio                       | un proyecto y sus tareas        |
| **CSV**  | una fila por tarea de todos los proyectos | una fila por tarea del proyecto |

- **Espacio entero:** Ajustes → Integraciones → **Exportar**. Solo para administradores del espacio.
- **Un proyecto:** botón **Exportar** en la cabecera del proyecto. Para cualquier persona que pueda ver el proyecto.

Exportar necesita el navegador: un token de acceso no puede (un asistente no baja el espacio entero). Solo salen los datos que **tú** puedes ver: los proyectos privados a los que no tienes acceso no aparecen.

Cada persona puede tener **hasta 2 descargas a la vez**; una tercera se rechaza (código 429) hasta que termine alguna. Una descarga abierta más de **10 minutos** se corta y el archivo queda incompleto, y también se corta si pierdes el acceso mientras baja: vuelve a pedirla.

Esto no es una copia de seguridad de la instalación (para eso está `ocicat backup`, que guarda la base de datos, los archivos y la clave de secretos). Es una exportación de los datos de trabajo.

## JSON (`ocicat-export`, versión 1)

El archivo se llama `ocicat-<espacio o clave>-<AAAA-MM-DD>.json` y trae un solo documento:

```json
{
	"format": "ocicat-export",
	"version": 1,
	"scope": "workspace",
	"generatedAt": 1790000000000,
	"workspace": {
		"id": "…",
		"slug": "acme",
		"name": "Acme",
		"createdAt": 1700000000000
	},
	"members": [],
	"teams": [],
	"labels": [],
	"milestones": [],
	"projects": [],
	"tasks": [],
	"people": []
}
```

- `format` y `version` identifican el formato. Si el esquema cambia de forma incompatible, `version` sube; compruébala antes de leer el resto.
- `scope` es `workspace` o `project`.
- **Miembros y equipos** (`members`, `teams`) solo salen en la exportación del espacio, y los miembros llevan su correo. La exportación de un proyecto no lleva correos.
- **Proyectos:** también los **archivados** (con `archivedAt`), cada uno con sus estados, campos personalizados con sus opciones, plantillas, ciclos y la configuración de ciclos. Las tareas **borradas** (en la papelera) no salen.
- **Tareas:** su referencia (`OCI-12`), su dirección, todos sus campos (título, descripción, estado, prioridad, fechas, estimación, tipo, padre, épica, ciclo…), sus asignadas, etiquetas, valores de campos personalizados, relaciones, **enlaces de GitHub** (`links`), **comentarios** y **adjuntos**.
- **Adjuntos:** solo sus datos (nombre, tamaño, tipo) y una dirección de descarga. Los archivos no van dentro: la dirección funciona con tu sesión de Ocicat.
- **Hitos:** salen en la exportación del espacio y, en la de un proyecto, solo los que usan sus tareas. Un **invitado** no los ve: no hay clave `milestones` ni `milestoneId`.
- `people`: las personas que el documento nombra por su id, con nombre y tipo, nunca con correo.
- Sin secretos, sin contraseñas ni claves de ningún tipo.

Todas las referencias entre piezas son por `id` estable, así que puedes volver a unirlas en otra herramienta. En el JSON, las fechas con hora son números: milisegundos desde 1970 (UTC); el CSV las escribe en ISO 8601. Las fechas de calendario, como `AAAA-MM-DD`.

## CSV

El CSV trae una fila por tarea, con estas columnas, en este orden. Los nombres salen en el idioma de tu perfil (español o inglés):

| Español     | Inglés     |
| ----------- | ---------- |
| Proyecto    | Project    |
| Ref         | Ref        |
| Título      | Title      |
| Tipo        | Type       |
| Estado      | Status     |
| Categoría   | Category   |
| Prioridad   | Priority   |
| Asignadas   | Assignees  |
| Responsable | Owner      |
| Etiquetas   | Labels     |
| Épica       | Epic       |
| Padre       | Parent     |
| Ciclo       | Cycle      |
| Hito        | Milestone  |
| Inicio      | Start      |
| Fin         | Due        |
| Estimación  | Estimate   |
| Creada      | Created    |
| Actualizada | Updated    |
| Completada  | Completed  |
| Creada por  | Created by |
| URL         | URL        |

- Sigue el formato RFC 4180 (comillas dobles, comas, saltos de línea dentro de una celda), con cada fila terminada en CRLF y una marca BOM al principio para que Excel lea bien los acentos.
- Asignadas y etiquetas son nombres separados por coma. Épica y padre son referencias (`OCI-3`).
- Los invitados no tienen la columna de hitos.
- **Protección contra fórmulas.** Una celda que una hoja de cálculo ejecutaría como fórmula se escribe con una comilla simple delante (`'=1+1`): la que empieza por `=`, `+`, `-`, `@` (también sus formas de ancho completo como `＝`, y el signo menos `−`, aunque vayan tras espacios o comillas), un tabulador o un retorno de carro. Una hoja de cálculo cuyo separador de listas es `;` (Excel en español, por ejemplo) corta la línea en cada `;`, tabulador o salto de línea, con comillas o sin ellas; por eso cada parte de una celda que sigue a uno de ellos lleva la misma comilla (`x;=1+1` se escribe `"x;'=1+1"`) y una celda con `;` o tabulador va entre comillas. Si procesas el CSV con un programa, quita esas comillas añadidas.

## Si algo no sale

- **Falta un proyecto.** Probablemente es privado y no tienes acceso. Pídele a un administrador del espacio que lo exporte.
- **No me deja exportar el espacio.** Hace falta ser administrador del espacio y entrar desde el navegador, no con un token.
- **Quiero importarlo en otro Ocicat.** La importación de Ocicat todavía no lee este formato; el JSON sirve para guardar tus datos y para procesarlos con tus propios programas.
