import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../app/providers";
import { makeTask } from "../../testing/fixtures";
import { installFakeApi, server } from "../../testing/server";
import { usePendingTaskEdits } from "./usePendingTaskEdits";

const wrapper = ({ children }: { children: ReactNode }) => (
	<Providers>{children}</Providers>
);

type Due = { day: string };
const toPatch = (change: Due) => ({ dueDate: change.day });
const task = makeTask({ number: 1, dueDate: "2026-03-10" });
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");

describe("usePendingTaskEdits", () => {
	it("holds the change until the server has it and the tasks were read again, sending what toPatch says", async () => {
		const db = installFakeApi({ tasks: [task], latency: 200 });
		const { result } = renderHook(
			() => usePendingTaskEdits<Due>("p1", toPatch),
			{ wrapper },
		);
		const change = { day: "2026-03-05" };
		let saved: Promise<boolean> | undefined;
		act(() => {
			saved = result.current.save(task, change);
		});
		expect(result.current.pending.get("t1")).toBe(change);
		await act(async () => {
			expect(await saved).toBe(true);
		});
		expect(patches(db)[0]?.body).toEqual({ dueDate: "2026-03-05" });
		expect(result.current.pending.size).toBe(0);
	});

	it("a refusal says why in a toast, lets the change go and answers false", async () => {
		installFakeApi({
			tasks: [task],
			failures: {
				"PATCH /tasks/t1": {
					status: 500,
					code: "internal",
					message: "No se pudo guardar",
				},
			},
		});
		const { result } = renderHook(
			() => usePendingTaskEdits<Due>("p1", toPatch),
			{ wrapper },
		);
		let ok: boolean | undefined;
		await act(async () => {
			ok = await result.current.save(task, { day: "2026-03-05" });
		});
		expect(ok).toBe(false);
		expect(result.current.pending.size).toBe(0);
		expect(await screen.findByText("No se pudo guardar")).toBeInTheDocument();
	});

	it("a newer change of the same task keeps its own value when the older one finishes", async () => {
		const db = installFakeApi({ tasks: [task] });
		// Each PATCH waits for its gate, then goes on to the fake server.
		const gates: (() => void)[] = [];
		server.use(
			http.patch("/api/v1/tasks/:id", async () => {
				await new Promise<void>((release) => gates.push(release));
			}),
		);
		const { result } = renderHook(
			() => usePendingTaskEdits<Due>("p1", toPatch),
			{ wrapper },
		);
		const first = { day: "2026-03-05" };
		const second = { day: "2026-03-06" };
		let a: Promise<boolean> | undefined;
		act(() => {
			a = result.current.save(task, first);
		});
		await waitFor(() => expect(gates).toHaveLength(1));
		let b: Promise<boolean> | undefined;
		act(() => {
			b = result.current.save(task, second);
		});
		await waitFor(() => expect(gates).toHaveLength(2));
		await act(async () => {
			gates[0]?.();
			await a;
		});
		expect(result.current.pending.get("t1")).toBe(second);
		await act(async () => {
			gates[1]?.();
			await b;
		});
		expect(result.current.pending.size).toBe(0);
		expect(patches(db).map((c) => c.body)).toEqual([
			{ dueDate: "2026-03-05" },
			{ dueDate: "2026-03-06" },
		]);
	});
});
