import type { Locale, MessageKey } from "../i18n";

/**
 * Every text that names the app through `{app}`, as Community shows it: word
 * for word what each said before an extension could rename the app. Changing
 * one of these texts means changing it here too.
 */
export const APP_NAME_TEXTS: Record<
	Locale,
	Partial<Record<MessageKey, string>>
> = {
	es: {
		"app.name": "Ocicat",
		"agentMembers.unattributed.body":
			"{count} tokens de agentes se crearon antes de que Ocicat registrara quién los hizo. Si alguno lo hizo una persona que desactivaste, revócalo.",
		"agentMembers.unattributed.body.one":
			"1 token de agente se creó antes de que Ocicat registrara quién lo hizo. Si lo hizo una persona que desactivaste, revócalo.",
		"activity.system": "Ocicat",
		"auth.login.error.forbidden":
			"Esta cuenta no puede entrar. Habla con quien administra tu Ocicat.",
		"auth.setup.title": "Te damos la bienvenida a Ocicat",
		"auth.setup.instance": "Tu Ocicat",
		"auth.setup.token.body":
			"Para que nadie más configure este Ocicat antes que tú, hace falta el enlace que el servidor muestra al arrancar. Búscalo en la consola o en los registros del servidor: empieza por «To set up Ocicat, open:». Ábrelo desde ahí.",
		"auth.reset.noMail":
			"Este Ocicat no puede enviar correos. Pide un enlace nuevo a quien administra tu Ocicat.",
		"shell.noWorkspace.description":
			"Pide a quien administra tu Ocicat que te invite a uno.",
		"invitations.noMail":
			"Este Ocicat no tiene correo configurado: comparte tú el enlace.",
		"admin.mail.description":
			"El servidor SMTP con el que Ocicat envía invitaciones, avisos y enlaces para cambiar la contraseña.",
		"admin.mail.none":
			"Este Ocicat todavía no envía correos. Configura un servidor para enviar invitaciones, avisos y enlaces para cambiar la contraseña.",
		"admin.mail.env.help":
			"Lo fija OCICAT_SMTP_URL en el entorno del servidor, que manda sobre esta pantalla. Para cambiarlo, edita esa variable y reinicia Ocicat.",
		"admin.mail.clearHelp":
			"Ocicat dejará de enviar correos hasta que vuelvas a configurarlo.",
		"admin.mail.clearDescription":
			"Ocicat dejará de enviar correos: las invitaciones se compartirán por enlace y no saldrán avisos ni enlaces para cambiar la contraseña.",
		"admin.license.description":
			"La clave de licencia y el módulo instalados en este Ocicat.",
		"admin.license.module.disabledHelp":
			"OCICAT_EXTENSION_DISABLED=1 en el entorno del servidor: Ocicat arranca sin cargar el módulo. Quita esa variable y reinicia Ocicat para activarlo.",
		"admin.license.problem.unknown_key":
			"Está firmado con una clave que esta versión de Ocicat no conoce.",
		"admin.license.problem.other_api":
			"Este módulo usa otra versión del contrato de módulos de Ocicat.",
		"agents.connect.description":
			"Ocicat habla MCP: un agente de IA puede leer y crear tareas con tus mismos permisos.",
		"agents.claude.oauth":
			"Te pedirá iniciar sesión en Ocicat y elegir qué permiso das. No necesitas un token.",
		"webhook.description":
			"Cuando se le asigna una tarea, Ocicat hace un POST firmado a esta dirección.",
		"webhook.refused.self": "Esa dirección es el propio Ocicat.",
		"webhooks.description":
			"Ocicat hace un POST firmado a cada dirección cuando pasa algo en las tareas del espacio. El aviso lleva referencias (tarea, estado, quién), nunca descripciones ni textos de comentarios.",
		"webhooks.pausedFailures":
			"Ocicat lo pausó tras 10 fallos seguidos. Revisa la dirección y reanúdalo.",
		"webhooks.pausedSecret":
			"Ocicat lo pausó: el secreto ya no se puede leer con la clave de esta instalación. Rota el secreto para reanudarlo.",
		"webhooks.result.pending": "Aún pendiente: Ocicat lo volverá a intentar.",
		"webhooks.deliveries.help":
			"Las 50 más recientes. Ocicat no guarda el cuerpo enviado ni la respuesta.",
		"github.disconnectHelp":
			"Ocicat dejará de recibir los eventos de {label}. Los enlaces que ya tienen las tareas se quedan. Borra también el webhook en GitHub.",
		"github.step.edit":
			"En GitHub, abre el repositorio, ve a Settings → Webhooks y edita el webhook de Ocicat.",
		"import.description":
			"Trae tus proyectos de Jira, Linear o Trello. Cada proyecto del archivo se convierte en un proyecto nuevo de Ocicat; lo que ya tienes no cambia.",
		"import.steps.jira.1":
			"Pon tu perfil de Jira en inglés: Ocicat lee la exportación de Jira con las columnas en inglés.",
		"import.file.tooBig":
			"El archivo pesa más de 25 MB, el máximo que Ocicat importa.",
		"import.reading.help":
			"Ocicat está leyendo el archivo para proponerte cómo importarlo. Con archivos grandes puede tardar un poco.",
		"import.review.statuses.help":
			"Cada estado del archivo pasa a una categoría de Ocicat. Una categoría que falte se completa con el estado de Ocicat.",
		"notify.description":
			"Tu bandeja de Ocicat recibe siempre todos los avisos. Aquí eliges cuáles te llegan también por correo.",
		"auth.unsubscribe.subtitle":
			"Confirma y dejarás de recibir los correos de este tipo. Tu bandeja de Ocicat seguirá recibiendo todos los avisos.",
	},
	en: {
		"app.name": "Ocicat",
		"agentMembers.unattributed.body":
			"{count} agent tokens were created before Ocicat recorded who made them. If any of them was made by someone you have disabled, revoke it.",
		"agentMembers.unattributed.body.one":
			"1 agent token was created before Ocicat recorded who made it. If it was made by someone you have disabled, revoke it.",
		"activity.system": "Ocicat",
		"auth.login.error.forbidden":
			"This account cannot sign in. Talk to whoever administers your Ocicat.",
		"auth.setup.title": "Welcome to Ocicat",
		"auth.setup.instance": "Your Ocicat",
		"auth.setup.token.body":
			"Setup needs the link the server prints when it starts, so nobody else can configure this Ocicat before you. Look for it in the console or logs of the server: it starts with “To set up Ocicat, open:”. Open that link.",
		"auth.reset.noMail":
			"This Ocicat cannot send email. Ask whoever administers your Ocicat for a new link.",
		"shell.noWorkspace.description":
			"Ask whoever administers your Ocicat to invite you to one.",
		"invitations.noMail":
			"This Ocicat has no email set up: share the link yourself.",
		"admin.mail.description":
			"The SMTP server Ocicat uses to send invitations, notices and password reset links.",
		"admin.mail.none":
			"This Ocicat does not send email yet. Set up a server to send invitations, notices and password reset links.",
		"admin.mail.env.help":
			"OCICAT_SMTP_URL in the server's environment sets it and wins over this screen. To change it, edit that variable and restart Ocicat.",
		"admin.mail.clearHelp":
			"Ocicat stops sending email until you set it up again.",
		"admin.mail.clearDescription":
			"Ocicat will stop sending email: invitations will be shared by link, and no notices or password reset links will go out.",
		"admin.license.description":
			"The license key and the module installed in this Ocicat.",
		"admin.license.module.disabledHelp":
			"OCICAT_EXTENSION_DISABLED=1 is set in the server's environment: Ocicat starts without loading the module. Remove that variable and restart Ocicat to turn it on.",
		"admin.license.problem.unknown_key":
			"It is signed with a key this version of Ocicat does not know.",
		"admin.license.problem.other_api":
			"This module uses another version of Ocicat's module contract.",
		"agents.connect.description":
			"Ocicat speaks MCP: an AI agent can read and create tasks with your own permissions.",
		"agents.claude.oauth":
			"It will ask you to sign in to Ocicat and pick what access to give. You do not need a token.",
		"webhook.description":
			"When a task is assigned to it, Ocicat sends a signed POST to this address.",
		"webhook.refused.self": "That address is Ocicat itself.",
		"webhooks.description":
			"Ocicat sends a signed POST to each address when something happens to the workspace's tasks. It carries references (task, status, who), never descriptions or comment text.",
		"webhooks.pausedFailures":
			"Ocicat paused it after 10 failures in a row. Check the address and resume it.",
		"webhooks.pausedSecret":
			"Ocicat paused it: the secret can no longer be read with this installation's key. Rotate the secret to resume it.",
		"webhooks.result.pending": "Still pending: Ocicat will try again.",
		"webhooks.deliveries.help":
			"The 50 most recent. Ocicat keeps neither the body sent nor the response.",
		"github.disconnectHelp":
			"Ocicat stops receiving the events of {label}. The links tasks already have stay. Delete the webhook in GitHub too.",
		"github.step.edit":
			"In GitHub, open the repository, go to Settings → Webhooks and edit Ocicat's webhook.",
		"import.description":
			"Bring your projects from Jira, Linear or Trello. Each project in the file becomes a new Ocicat project; what you already have stays as it is.",
		"import.steps.jira.1":
			"Switch your Jira profile to English: Ocicat reads the Jira export with English column names.",
		"import.file.tooBig": "The file is over 25 MB, the most Ocicat imports.",
		"import.reading.help":
			"Ocicat is reading the file to suggest how to import it. Large files can take a moment.",
		"import.review.statuses.help":
			"Each status in the file goes to a category in Ocicat. A missing category is filled with Ocicat's own status.",
		"notify.description":
			"Your Ocicat inbox always gets every notice. Here you choose which ones also reach you by email.",
		"auth.unsubscribe.subtitle":
			"Confirm and you'll stop getting emails of this kind. Your Ocicat inbox will keep getting every notice.",
	},
};
