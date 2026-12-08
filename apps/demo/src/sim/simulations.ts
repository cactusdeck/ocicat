// The demo's own requests, answered next to the app inside the worker: what
// would have been sent, the simulated teammate, and the scripted agent's tool
// calls. They live under `/__demo/`, which the real server does not have.
import type { DemoApp } from "../demoApp";
import { AGENT_PATH, MAIL_PATH, TEAMMATE_PATH } from "../paths";
import { type AgentSession, openAgentSession } from "./agentSession";
import { listSentMail } from "./mail";
import { createTeammate, type TeammateOptions } from "./teammate";

export type Simulations = {
	handle(req: Request, body: ArrayBuffer | undefined): Promise<Response>;
	close(): void;
};

function parse(body: ArrayBuffer | undefined): Record<string, unknown> {
	if (!body || body.byteLength === 0) return {};
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(body));
		return typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

export function createSimulations(
	app: DemoApp,
	publicUrl: string,
	options: TeammateOptions = {},
): Simulations {
	const teammate = createTeammate(app, publicUrl, options);
	/** The connection of the script's run under way; the next run makes its own. */
	let agent: { run: string; session: Promise<AgentSession> } | null = null;
	const dropAgent = () => {
		void agent?.session.then(
			(session) => session.close(),
			() => undefined,
		);
		agent = null;
	};
	const agentSession = (run: string) => {
		if (agent?.run !== run) {
			dropAgent();
			const opening = { run, session: openAgentSession(app) };
			agent = opening;
			opening.session.catch(() => {
				if (agent === opening) agent = null;
			});
		}
		return agent.session;
	};

	return {
		async handle(req, body) {
			const { pathname } = new URL(req.url);
			if (req.method === "GET" && pathname === MAIL_PATH)
				return Response.json({ items: await listSentMail(app.ctx) });
			if (req.method === "POST" && pathname === TEAMMATE_PATH) {
				const input = parse(body);
				return Response.json(
					await teammate.act(
						typeof input.projectKey === "string" ? input.projectKey : null,
					),
				);
			}
			if (req.method === "POST" && pathname === AGENT_PATH) {
				const { tool, args, run } = parse(body);
				const session = await agentSession(String(run));
				return Response.json(
					await session.call(
						String(tool),
						(args ?? {}) as Record<string, unknown>,
					),
				);
			}
			return new Response(null, { status: 404 });
		},
		close() {
			teammate.close();
			dropAgent();
		},
	};
}
