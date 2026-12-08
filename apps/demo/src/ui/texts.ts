// Every word the demo adds to the app, in both languages.
import type { Text } from "@cactusdeck/pulso-shared";
import { PRODUCT } from "../../../../scripts/product.mjs";

export const TEXTS = {
	region: { es: "Controles de la demo", en: "Demo controls" },
	badge: { es: "Demo", en: "Demo" },
	lives: {
		es: "tus datos viven en tu navegador",
		en: "your data lives in your browser",
	},
	lost: {
		es: "Tus cambios se perderán al cerrar: este navegador ya no guarda la demo.",
		en: "Your changes will be lost when you close: this browser no longer keeps the demo.",
	},
	agent: { es: "Agente", en: "Agent" },
	teammate: { es: "Simular compañero", en: "Simulate a teammate" },
	teammateBusy: {
		es: "Tu compañero está en ello…",
		en: "Your teammate is on it…",
	},
	teammateDone: {
		es: "{name} movió {ref} a «{status}» y dejó un comentario.",
		en: "{name} moved {ref} to “{status}” and left a comment.",
	},
	mail: { es: "Correo enviado", en: "Sent mail" },
	webhooks: { es: "Webhooks", en: "Webhooks" },
	language: { es: "Idioma", en: "Language" },
	reset: { es: "Reiniciar", en: "Reset" },
	resetConfirm: {
		es: "¿Volver a los datos de ejemplo? Se borran tus cambios.",
		en: "Go back to the sample data? Your changes are deleted.",
	},
	install: {
		es: `Instalar ${PRODUCT.name}`,
		en: `Install ${PRODUCT.name}`,
	},
	close: { es: "Cerrar", en: "Close" },
	failed: {
		es: "No se pudo hacer. Recarga la página e inténtalo otra vez.",
		en: "That did not work. Reload the page and try again.",
	},
	mailSimulated: {
		es: "Simulado: la demo no envía correo",
		en: "Simulated: the demo sends no mail",
	},
	mailEmpty: {
		es: "Todavía no hay correo. Menciona a Bruno en un comentario y aparecerá aquí.",
		en: "No mail yet. Mention Bruno in a comment and it shows up here.",
	},
	mailMany: { es: "{n} avisos nuevos", en: "{n} new notifications" },
	mailTo: { es: "Para", en: "To" },
	hooksSimulated: {
		es: "Simulado: la demo no envía webhooks. Estas son las entregas que habría hecho.",
		en: "Simulated: the demo sends no webhooks. These are the deliveries it would have made.",
	},
	hooksNone: {
		es: "No hay webhooks. Crea uno en Ajustes → Integraciones y cambia una tarea.",
		en: "No webhooks. Add one in Settings → Integrations and change a task.",
	},
	hooksQuiet: {
		es: "Sin entregas todavía. Mueve una tarea.",
		en: "No deliveries yet. Move a task.",
	},
	hooksPending: { es: "simulada", en: "simulated" },
	agentTitle: { es: "Agente con MCP", en: "Agent over MCP" },
	agentIntro: {
		es: "Una conversación escrita de antemano, sin modelo de lenguaje. Cada llamada es real: usa las herramientas MCP sobre tus datos y el tablero cambia en vivo.",
		en: "A conversation written in advance, with no language model. Every call is real: it uses the MCP tools on your data, and the board changes live.",
	},
	agentRun: { es: "Ejecutar el guion", en: "Run the script" },
	agentAgain: { es: "Ejecutar otra vez", en: "Run again" },
	agentRunning: { es: "Trabajando…", en: "Working…" },
	agentDone: { es: "Guion terminado", en: "Script finished" },
	person: { es: "Persona", en: "Person" },
	assistant: { es: "Asistente", en: "Assistant" },
	tool: { es: "Herramienta", en: "Tool" },
	args: { es: "Argumentos", en: "Arguments" },
	result: { es: "Resultado", en: "Result" },
	mailPage: {
		es: "No disponible en la demo: no hay servidor de correo y no se envía nada. Lo que se habría enviado está en «Correo enviado».",
		en: "Not available in the demo: there is no mail server and nothing is sent. What would have gone out is under “Sent mail”.",
	},
	githubPage: {
		es: "No disponible en la demo: GitHub no puede avisar a un tablero que vive en tu navegador.",
		en: "Not available in the demo: GitHub cannot reach a board that lives in your browser.",
	},
} satisfies Record<string, Text>;
