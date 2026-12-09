[Español](../es/integrations/import.md)

# Import from Jira, Linear and Trello

Bring your projects from another tool into Ocicat with the file that tool lets you export. You do not have to give Ocicat access to your Jira, Linear or Trello account: Ocicat only reads the file you upload and calls no external service.

What you already have in Ocicat **does not change**: each project in the file becomes a **new** project.

## Before you start

- Only a **workspace admin**, from the browser, can import (Settings → Integrations → Import). An access token cannot.
- The file weighs at most **25 MB** and holds at most **20,000 tasks**. If it holds more, Ocicat rejects it and says how many there are: split it by project at the source.
- There is only **one active import** per workspace. Uploading a new file before starting discards the previous one.
- Try with a small file first: the import creates projects, and removing them afterwards is work.

## How to get the file

### Jira (CSV)

1. Set your Jira profile to **English**: Ocicat reads the Jira export with English column names (`Summary`, `Issue key`, `Status`…). In another language the columns are named differently and Ocicat will not recognize the file.
2. In Jira, open **Filters → View all issues** and choose the project (or leave them all).
3. Press **Export → Export Excel CSV (all fields)** and save the `.csv` file.

The file needs at least the `Summary` and `Status` columns, and `Issue key` or `Issue id`.

### Linear (CSV)

1. In Linear, open the workspace settings → **Import / Export**.
2. Press **Export CSV**. Linear emails you the file when it is ready.

### Trello (JSON)

1. In Trello, open the board and its menu (…) → **Print, export, and share → Export as JSON**.
2. Save the page that opens as a `.json` file. One board per file.

## Import step by step

1. In Ocicat, open Settings → Integrations → **Import**, choose where the file comes from, upload it and press **Upload and review**. Ocicat reads it and proposes how to import it; it creates nothing yet.
2. **Review** the proposal:
   - **Projects.** Each project in the file will be a new project. Choose its name and its **key**, the prefix of its tasks (`OCI` in `OCI-12`). The key has to be free in the workspace and not repeat among the projects of the import.
   - **Statuses.** Each status in the file goes to an Ocicat category (not started, in progress, done, canceled). Ocicat proposes it by name (“Done”, “Hecho” or “Closed” are “done”; “In Progress”, “in progress”…) and, with Jira, by the category the file brings. Change it if you do not like it. If a category is missing, Ocicat adds its own status.
   - **People.** Choose which member of your workspace gets the tasks of each person in the file. Ocicat proposes the match by **email** and, if the file does not have it (Jira and Trello almost never do), by **exact name** when only one member has that name.
   - **Warnings.** What Ocicat could not read or is going to adjust.
3. Press **Import**. The import runs in the background and you can leave the page: when you come back you will see the progress (“N of M tasks”). You can **Cancel** while it runs: what has already been imported stays.
4. When it finishes you will see how many tasks and comments came in, the projects created and the **skipped** tasks with their reason.

If you get the names or keys wrong, discard the file before pressing Import: nothing has been created yet.

## What is imported

| Ocicat       | Jira                                     | Linear                                 | Trello                                  |
| ------------ | ---------------------------------------- | -------------------------------------- | --------------------------------------- |
| Project      | each `Project key`                       | each team (`Team`)                     | the board                               |
| Statuses     | `Status`                                 | `Status`                               | the open lists                          |
| Task         | each issue                               | each issue                             | each card                               |
| Type         | Bug, Story and Epic; the rest are a task | task                                   | task                                    |
| Priority     | Highest, High, Medium, Low…              | Urgent, High, Medium, Low, No priority | no priority                             |
| Labels       | `Labels`                                 | `Labels`                               | labels (the color if they have no name) |
| Assigned to  | `Assignee`                               | `Assignee`                             | the first member                        |
| Parent, epic | `Parent`, `Epic Link`                    | `Parent issue`                         | not applicable                          |
| Due date     | `Due Date`                               | `Due Date`                             | the card's date                         |
| Estimate     | `Story Points`                           | `Estimate`                             | not applicable                          |
| Comments     | `Comment`                                | not in the CSV                         | comment actions                         |
| Checklists   | not applicable                           | not applicable                         | become text inside the description      |
| Attachments  | as links in the description              | not applicable                         | as links in the description             |

How the tasks end up:

- **Original dates.** They keep their creation and resolution dates. The numbers (`OCI-1`, `OCI-2`…) are given in order of creation date at the source: they are not the source's.
- **Origin.** At the end of the description there is a line “Imported from Jira: ABC-12” with the original reference.
- **People without a match.** The task is left unassigned and the description says “Originally assigned to …”. A comment by someone without a match is imported without an author and starts with “**Name** wrote:”.
- **Parents.** They are linked even if the parent appears after the child. A parent that is not in the file, is in another project or would close a cycle is left out and the task is imported without a parent.
- **Archived Trello cards** go to an “Archived” status, as canceled, which you can change on review.
- **Visibility.** The new projects are visible to the whole workspace. Change it afterwards in each project's settings.
- **History.** Each task has a single record, “created”, made by the source's name (Jira, Linear or Trello).

## What is not imported

- Jira **sprints** and Linear **cycles**: Ocicat warns you. Plan the cycles again in Ocicat.
- **Linear comments**: its CSV does not carry them.
- **Attached files** as files: only their links, which keep pointing at the source service.
- Custom fields, workflows, permissions, boards, saved views, change history, time logs and watchers.
- Mentions: an `@name` in imported comments notifies nobody.
- Trello exports at most **1,000 actions** per board; if the file reaches that cap, the oldest comments may be missing and Ocicat warns you.

While importing, Ocicat sends **no** emails or notifications, fires no webhooks and wakes no agent: importing 5,000 tasks does not fill your team with messages.

Texts are fitted to Ocicat's limits: titles are cut at 200 characters, tasks keep 20 labels at most and comments 10,000 characters. The review view counts how many cases there are.

## Troubleshooting

- **“We don't recognise the columns. Ocicat reads the Jira export with English column names…”.** The Jira CSV is in another language. Switch your Jira profile language to English and export again.
- **“This file does not look like a Jira export”.** You chose a different source from the file's (for example a Linear CSV as if it were from Jira).
- **“The file has N tasks; the maximum is 20,000.”** Export by project or by filter.
- **“That key is already in use in this workspace.”** Choose another key for that project on review.
- **The import stayed “Queued”.** It starts within a few seconds. If it does not move and you restarted the server, Ocicat picks it up again at startup.
- **A canceled import left projects half done.** They stay; archive or delete them from their settings.
