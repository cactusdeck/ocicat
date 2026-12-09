[Español](../es/integrations/export.md)

# Export

Download your data to keep it or to take it to another tool. There are two formats and two scopes:

|          | Whole workspace                   | One project                     |
| -------- | --------------------------------- | ------------------------------- |
| **JSON** | everything in the workspace       | one project and its tasks       |
| **CSV**  | one row per task of every project | one row per task of the project |

- **Whole workspace:** Settings → Integrations → **Export**. Workspace admins only.
- **One project:** the **Export** button in the project header. For anyone who can see the project.

Exporting needs the browser: an access token cannot (an assistant does not download the whole workspace). Only the data **you** can see comes out: private projects you have no access to do not appear.

Each person can have **up to 2 downloads at once**; a third is rejected (code 429) until one finishes. A download open for more than **10 minutes** is cut and the file is left incomplete, and it is also cut if you lose access while it downloads: ask for it again.

This is not a backup of the installation (that is what `ocicat backup` is for: it saves the database, the files and the secrets key). It is an export of the work data.

## JSON (`ocicat-export`, version 1)

The file is called `ocicat-<workspace or key>-<YYYY-MM-DD>.json` and holds a single document:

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

- `format` and `version` identify the format. If the schema changes in an incompatible way, `version` goes up; check it before reading the rest.
- `scope` is `workspace` or `project`.
- **Members and teams** (`members`, `teams`) only come out in the workspace export, and members carry their email. A project export carries no emails.
- **Projects:** the **archived** ones too (with `archivedAt`), each with its statuses, custom fields with their options, templates, cycles and cycle settings. **Deleted** tasks (in the trash) do not come out.
- **Tasks:** their reference (`OCI-12`), their address, all their fields (title, description, status, priority, dates, estimate, type, parent, epic, cycle…), their assignees, labels, custom field values, relations, **GitHub links** (`links`), **comments** and **attachments**.
- **Attachments:** only their data (name, size, type) and a download address. The files are not inside: the address works with your Ocicat session.
- **Milestones:** they come out in the workspace export and, in a project's, only those its tasks use. A **guest** does not see them: there is no `milestones` or `milestoneId` key.
- `people`: the people the document names by id, with name and kind, never with email.
- No secrets, no passwords and no keys of any kind.

All references between pieces are by stable `id`, so you can join them again in another tool. In the JSON, dates with a time are numbers: milliseconds since 1970 (UTC); the CSV writes them in ISO 8601. Calendar dates, as `YYYY-MM-DD`.

## CSV

The CSV holds one row per task, with these columns, in this order. The names come out in your profile's language (Spanish or English):

| Spanish       | English    |
| ------------- | ---------- |
| `Proyecto`    | Project    |
| `Ref`         | Ref        |
| `Título`      | Title      |
| `Tipo`        | Type       |
| `Estado`      | Status     |
| `Categoría`   | Category   |
| `Prioridad`   | Priority   |
| `Asignadas`   | Assignees  |
| `Responsable` | Owner      |
| `Etiquetas`   | Labels     |
| `Épica`       | Epic       |
| `Padre`       | Parent     |
| `Ciclo`       | Cycle      |
| `Hito`        | Milestone  |
| `Inicio`      | Start      |
| `Fin`         | Due        |
| `Estimación`  | Estimate   |
| `Creada`      | Created    |
| `Actualizada` | Updated    |
| `Completada`  | Completed  |
| `Creada por`  | Created by |
| `URL`         | URL        |

- It follows RFC 4180 (double quotes, commas, line breaks inside a cell), with every row ending in CRLF and a BOM at the start so that Excel reads accented characters correctly.
- Assignees and labels are names separated by commas. Epic and parent are references (`OCI-3`).
- Guests do not get the milestone column.
- **Formula protection.** A cell that a spreadsheet would run as a formula is written with a single quote in front (`'=1+1`): one that starts with `=`, `+`, `-`, `@` (also their full-width forms such as `＝`, and the minus sign `−`, even after blanks or quotes), a tab or a carriage return. A spreadsheet whose list separator is `;` (Excel in Spanish, for one) splits a line at every `;`, a tab or a line break, quotes or not; so each part of a cell after one of those gets the same quote (`x;=1+1` is written `"x;'=1+1"`), and a cell with a `;` or a tab is quoted. If you process the CSV with a program, remove those added quotes.

## If something is missing

- **A project is missing.** It is probably private and you have no access. Ask a workspace admin to export it.
- **It will not let me export the workspace.** You need to be a workspace admin and sign in from the browser, not with a token.
- **I want to import it into another Ocicat.** Ocicat's import does not read this format yet; the JSON is for keeping your data and processing it with your own programs.
