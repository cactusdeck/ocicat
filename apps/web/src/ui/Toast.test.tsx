import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { ToastProvider, useToast } from "./Toast";

beforeAll(() => activateLocale("es"));

function Trigger({ tone }: { tone?: "success" | "error" | "info" }) {
	const toast = useToast();
	return (
		<button
			type="button"
			onClick={() =>
				toast.show({ title: "Saved", description: "All good", tone })
			}
		>
			fire
		</button>
	);
}

describe("Toast", () => {
	it("shows a toast with title and description", async () => {
		render(
			<ToastProvider>
				<Trigger tone="success" />
			</ToastProvider>,
		);
		await userEvent.click(screen.getByRole("button", { name: "fire" }));
		expect(await screen.findByText("Saved")).toBeInTheDocument();
		expect(screen.getByText("All good")).toBeInTheDocument();
	});

	it("is announced politely and dismissible with a translated button", async () => {
		render(
			<ToastProvider>
				<Trigger />
			</ToastProvider>,
		);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "fire" }));
		await waitFor(() => {
			const live = screen.getAllByRole("status");
			expect(live.some((s) => s.textContent?.includes("Saved"))).toBe(true);
		});
		await user.click(screen.getByRole("button", { name: "Cerrar" }));
		await act(async () => {});
		expect(screen.queryByText("Saved")).not.toBeInTheDocument();
	});

	it("keeps error toasts until dismissed", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		render(
			<ToastProvider>
				<Trigger tone="error" />
			</ToastProvider>,
		);
		await userEvent.click(screen.getByRole("button", { name: "fire" }));
		expect(await screen.findByText("Saved")).toBeInTheDocument();
		await act(async () => {
			vi.advanceTimersByTime(30_000);
		});
		expect(screen.getByText("Saved")).toBeInTheDocument();
		vi.useRealTimers();
	});

	it("keeps a toast with an action open for at least ten seconds", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		function WithAction() {
			const toast = useToast();
			return (
				<button
					type="button"
					onClick={() =>
						toast.show({
							title: "Gone",
							action: { label: "Undo", onSelect: () => {} },
						})
					}
				>
					fire
				</button>
			);
		}
		render(
			<ToastProvider>
				<WithAction />
			</ToastProvider>,
		);
		await userEvent.click(screen.getByRole("button", { name: "fire" }));
		expect(await screen.findByText("Gone")).toBeInTheDocument();
		await act(async () => {
			vi.advanceTimersByTime(9_000);
		});
		expect(screen.getByText("Gone")).toBeInTheDocument();
		await act(async () => {
			vi.advanceTimersByTime(3_000);
		});
		await waitFor(() =>
			expect(screen.queryByText("Gone")).not.toBeInTheDocument(),
		);
		vi.useRealTimers();
	});

	it("throws a clear error outside the provider", () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => render(<Trigger />)).toThrow(/ToastProvider/);
		quiet.mockRestore();
	});
});
