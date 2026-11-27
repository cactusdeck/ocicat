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
		"app.name": "Pulso",
		"activity.system": "Pulso",
		"auth.login.error.forbidden":
			"Esta cuenta no puede entrar. Habla con quien administra tu Pulso.",
		"auth.setup.title": "Te damos la bienvenida a Pulso",
		"auth.setup.instance": "Tu Pulso",
		"auth.setup.token.body":
			"Para que nadie más configure este Pulso antes que tú, hace falta el enlace que el servidor muestra al arrancar. Búscalo en la consola o en los registros del servidor: empieza por «Para configurar Pulso abre:». Ábrelo desde ahí.",
		"auth.reset.noMail":
			"Este Pulso no puede enviar correos. Pide un enlace nuevo a quien administra tu Pulso.",
		"shell.noWorkspace.description":
			"Pide a quien administra tu Pulso que te invite a uno.",
		"invitations.noMail":
			"Este Pulso no tiene correo configurado: comparte tú el enlace.",
		"admin.mail.description":
			"El servidor SMTP con el que Pulso envía invitaciones, avisos y enlaces para cambiar la contraseña.",
		"admin.mail.none":
			"Este Pulso todavía no envía correos. Configura un servidor para enviar invitaciones, avisos y enlaces para cambiar la contraseña.",
		"admin.mail.env.help":
			"Lo fija PULSO_SMTP_URL en el entorno del servidor, que manda sobre esta pantalla. Para cambiarlo, edita esa variable y reinicia Pulso.",
		"admin.mail.clearHelp":
			"Pulso dejará de enviar correos hasta que vuelvas a configurarlo.",
		"admin.mail.clearDescription":
			"Pulso dejará de enviar correos: las invitaciones se compartirán por enlace y no saldrán avisos ni enlaces para cambiar la contraseña.",
		"admin.license.description":
			"La clave de licencia y el módulo instalados en este Pulso.",
		"admin.license.module.disabledHelp":
			"PULSO_EXTENSION_DISABLED=1 en el entorno del servidor: Pulso arranca sin cargar el módulo. Quita esa variable y reinicia Pulso para activarlo.",
		"admin.license.problem.unknown_key":
			"Está firmado con una clave que esta versión de Pulso no conoce.",
		"admin.license.problem.other_api":
			"Este módulo usa otra versión del contrato de módulos de Pulso.",
		"agents.connect.description":
			"Pulso habla MCP: un agente de IA puede leer y crear tareas con tus mismos permisos.",
		"agents.claude.oauth":
			"Te pedirá iniciar sesión en Pulso y elegir qué permiso das. No necesitas un token.",
		"webhook.description":
			"Cuando se le asigna una tarea, Pulso hace un POST firmado a esta dirección.",
		"webhook.refused.self": "Esa dirección es el propio Pulso.",
		"webhooks.description":
			"Pulso hace un POST firmado a cada dirección cuando pasa algo en las tareas del espacio. El aviso lleva referencias (tarea, estado, quién), nunca descripciones ni textos de comentarios.",
		"webhooks.pausedFailures":
			"Pulso lo pausó tras 10 fallos seguidos. Revisa la dirección y reanúdalo.",
		"webhooks.pausedSecret":
			"Pulso lo pausó: el secreto ya no se puede leer con la clave de esta instalación. Rota el secreto para reanudarlo.",
		"webhooks.result.pending": "Aún pendiente: Pulso lo volverá a intentar.",
		"webhooks.deliveries.help":
			"Las 50 más recientes. Pulso no guarda el cuerpo enviado ni la respuesta.",
		"github.disconnectHelp":
			"Pulso dejará de recibir los eventos de {label}. Los enlaces que ya tienen las tareas se quedan. Borra también el webhook en GitHub.",
		"github.step.edit":
			"En GitHub, abre el repositorio, ve a Settings → Webhooks y edita el webhook de Pulso.",
		"import.description":
			"Trae tus proyectos de Jira, Linear o Trello. Cada proyecto del archivo se convierte en un proyecto nuevo de Pulso; lo que ya tienes no cambia.",
		"import.steps.jira.1":
			"Pon tu perfil de Jira en inglés: Pulso lee la exportación de Jira con las columnas en inglés.",
		"import.file.tooBig":
			"El archivo pesa más de 25 MB, el máximo que Pulso importa.",
		"import.reading.help":
			"Pulso está leyendo el archivo para proponerte cómo importarlo. Con archivos grandes puede tardar un poco.",
		"import.review.statuses.help":
			"Cada estado del archivo pasa a una categoría de Pulso. Una categoría que falte se completa con el estado de Pulso.",
		"notify.description":
			"Tu bandeja de Pulso recibe siempre todos los avisos. Aquí eliges cuáles te llegan también por correo.",
		"auth.unsubscribe.subtitle":
			"Confirma y dejarás de recibir los correos de este tipo. Tu bandeja de Pulso seguirá recibiendo todos los avisos.",
	},
	en: {
		"app.name": "Pulso",
		"activity.system": "Pulso",
		"auth.login.error.forbidden":
			"This account cannot sign in. Talk to whoever administers your Pulso.",
		"auth.setup.title": "Welcome to Pulso",
		"auth.setup.instance": "Your Pulso",
		"auth.setup.token.body":
			"Setup needs the link the server prints when it starts, so nobody else can configure this Pulso before you. Look for it in the console or logs of the server: it starts with “Para configurar Pulso abre:”. Open that link.",
		"auth.reset.noMail":
			"This Pulso cannot send email. Ask whoever administers your Pulso for a new link.",
		"shell.noWorkspace.description":
			"Ask whoever administers your Pulso to invite you to one.",
		"invitations.noMail":
			"This Pulso has no email set up: share the link yourself.",
		"admin.mail.description":
			"The SMTP server Pulso uses to send invitations, notices and password reset links.",
		"admin.mail.none":
			"This Pulso does not send email yet. Set up a server to send invitations, notices and password reset links.",
		"admin.mail.env.help":
			"PULSO_SMTP_URL in the server's environment sets it and wins over this screen. To change it, edit that variable and restart Pulso.",
		"admin.mail.clearHelp":
			"Pulso stops sending email until you set it up again.",
		"admin.mail.clearDescription":
			"Pulso will stop sending email: invitations will be shared by link, and no notices or password reset links will go out.",
		"admin.license.description":
			"The license key and the module installed in this Pulso.",
		"admin.license.module.disabledHelp":
			"PULSO_EXTENSION_DISABLED=1 is set in the server's environment: Pulso starts without loading the module. Remove that variable and restart Pulso to turn it on.",
		"admin.license.problem.unknown_key":
			"It is signed with a key this version of Pulso does not know.",
		"admin.license.problem.other_api":
			"This module uses another version of Pulso's module contract.",
		"agents.connect.description":
			"Pulso speaks MCP: an AI agent can read and create tasks with your own permissions.",
		"agents.claude.oauth":
			"It will ask you to sign in to Pulso and pick what access to give. You do not need a token.",
		"webhook.description":
			"When a task is assigned to it, Pulso sends a signed POST to this address.",
		"webhook.refused.self": "That address is Pulso itself.",
		"webhooks.description":
			"Pulso sends a signed POST to each address when something happens to the workspace's tasks. It carries references (task, status, who), never descriptions or comment text.",
		"webhooks.pausedFailures":
			"Pulso paused it after 10 failures in a row. Check the address and resume it.",
		"webhooks.pausedSecret":
			"Pulso paused it: the secret can no longer be read with this installation's key. Rotate the secret to resume it.",
		"webhooks.result.pending": "Still pending: Pulso will try again.",
		"webhooks.deliveries.help":
			"The 50 most recent. Pulso keeps neither the body sent nor the response.",
		"github.disconnectHelp":
			"Pulso stops receiving the events of {label}. The links tasks already have stay. Delete the webhook in GitHub too.",
		"github.step.edit":
			"In GitHub, open the repository, go to Settings → Webhooks and edit Pulso's webhook.",
		"import.description":
			"Bring your projects from Jira, Linear or Trello. Each project in the file becomes a new Pulso project; what you already have stays as it is.",
		"import.steps.jira.1":
			"Switch your Jira profile to English: Pulso reads the Jira export with English column names.",
		"import.file.tooBig": "The file is over 25 MB, the most Pulso imports.",
		"import.reading.help":
			"Pulso is reading the file to suggest how to import it. Large files can take a moment.",
		"import.review.statuses.help":
			"Each status in the file goes to a Pulso category. A missing category is filled with Pulso's own status.",
		"notify.description":
			"Your Pulso inbox always gets every notice. Here you choose which ones also reach you by email.",
		"auth.unsubscribe.subtitle":
			"Confirm and you'll stop getting emails of this kind. Your Pulso inbox will keep getting every notice.",
	},
};
