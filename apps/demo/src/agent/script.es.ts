import type { Script } from "./script";

export const SCRIPT_ES: Script = [
	{
		kind: "person",
		text: "Revisa el ciclo actual del sitio web y agrega las tareas de lanzamiento que faltan.",
	},
	{
		kind: "assistant",
		text: "Empiezo por lo que ya tiene el ciclo actual.",
	},
	{
		kind: "call",
		tool: "search_issues",
		args: { project: "WEB", cycle: "current", limit: 20 },
	},
	{
		kind: "assistant",
		text: "El ciclo actual tiene {total} tareas. Voy a agregar tres para el lanzamiento: el conteo de visitas, el mapa del sitio y el anuncio.",
	},
	{
		kind: "call",
		tool: "create_issue",
		args: {
			issues: [
				{
					project: "WEB",
					title: "Configurar el conteo de visitas sin cookies",
					priority: "high",
					cycle: "current",
				},
				{
					project: "WEB",
					title: "Publicar el mapa del sitio y revisar la indexación",
					priority: "medium",
					cycle: "current",
				},
				{
					project: "WEB",
					title: "Escribir el anuncio del lanzamiento",
					priority: "medium",
					cycle: "current",
				},
			],
		},
	},
	{
		kind: "assistant",
		text: "Creé {ref1}, {ref2} y {ref3}. Bruno se queda con las dos técnicas y Ana con el anuncio.",
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref1}", addAssignees: ["bruno@example.com"] },
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref2}", addAssignees: ["bruno@example.com"] },
	},
	{
		kind: "call",
		tool: "update_issue",
		args: { issue: "{ref3}", addAssignees: ["ana@example.com"] },
	},
	{
		kind: "assistant",
		text: "Necesitamos cifras de antes del lanzamiento, así que {ref1} empieza ya.",
	},
	{
		kind: "call",
		tool: "move_issue",
		args: { issue: "{ref1}", status: "{started}", position: "top" },
	},
	{
		kind: "call",
		tool: "add_comment",
		args: {
			issue: "{ref1}",
			body: "Anota las visitas de esta semana antes del lanzamiento, para tener con qué comparar.",
		},
	},
	{
		kind: "assistant",
		text: "Listo: tres tareas creadas y asignadas, y {ref1} está en «{started}» con una nota.",
	},
];
