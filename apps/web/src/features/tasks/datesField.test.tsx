import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import { DatesField } from "./DatesField";

const THIS_YEAR = new Date().getFullYear();

function renderField(
	start: string | null,
	due: string | null,
	onChange = vi.fn(),
) {
	const view = render(
		<DatesField start={start} due={due} readOnly={false} onChange={onChange} />,
	);
	return { ...view, onChange };
}

describe("DatesField", () => {
	beforeEach(async () => {
		await activateLocale("es");
	});

	it("shows «Sin fechas», then the range once set", () => {
		const { rerender, onChange } = renderField(null, null);
		const trigger = screen.getByRole("button", { name: "Fechas" });
		expect(trigger).toHaveTextContent("Sin fechas");
		expect(trigger).toHaveAttribute("aria-keyshortcuts", "D");
		rerender(
			<DatesField
				start={`${THIS_YEAR}-03-02`}
				due={`${THIS_YEAR}-03-10`}
				readOnly={false}
				onChange={onChange}
			/>,
		);
		expect(trigger).toHaveTextContent("2 mar → 10 mar");
		expect(trigger).toHaveAccessibleDescription("2 mar → 10 mar");
	});

	it("changing the due date sends only dueDate", async () => {
		const user = userEvent.setup();
		const { onChange } = renderField(
			`${THIS_YEAR}-03-02`,
			`${THIS_YEAR}-03-10`,
		);
		await user.click(screen.getByRole("button", { name: "Fechas" }));
		const dialog = await screen.findByRole("dialog", { name: "Fechas" });
		// A click lands on the first date; the keyboard goes to the due date.
		expect(screen.getByLabelText("Inicio")).toHaveFocus();
		expect(dialog).toContainElement(screen.getByLabelText("Fecha límite"));
		fireEvent.change(screen.getByLabelText("Fecha límite"), {
			target: { value: `${THIS_YEAR}-03-12` },
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith({ dueDate: `${THIS_YEAR}-03-12` });
		fireEvent.change(screen.getByLabelText("Fecha límite"), {
			target: { value: "" },
		});
		expect(onChange).toHaveBeenLastCalledWith({ dueDate: null });
	});

	it("a start after the due is refused with a message", async () => {
		const user = userEvent.setup();
		const { onChange } = renderField(
			`${THIS_YEAR}-03-02`,
			`${THIS_YEAR}-03-10`,
		);
		await user.click(screen.getByRole("button", { name: "Fechas" }));
		fireEvent.change(await screen.findByLabelText("Inicio"), {
			target: { value: `${THIS_YEAR}-03-20` },
		});
		expect(screen.getByRole("alert")).toHaveTextContent(
			"La fecha límite no puede ser anterior al inicio",
		);
		expect(onChange).not.toHaveBeenCalled();
		// Moving the due date past it sends both: the start was never sent.
		fireEvent.change(screen.getByLabelText(/^Fecha límite/), {
			target: { value: `${THIS_YEAR}-03-25` },
		});
		expect(screen.queryByRole("alert")).toBeNull();
		expect(onChange).toHaveBeenCalledWith({
			startDate: `${THIS_YEAR}-03-20`,
			dueDate: `${THIS_YEAR}-03-25`,
		});
	});

	it("opens on the due date from the keyboard, and not at all when read only", async () => {
		const user = userEvent.setup();
		const { rerender, onChange } = renderField(null, null);
		screen.getByRole("button", { name: "Fechas" }).focus();
		await user.keyboard("{ArrowDown}");
		expect(await screen.findByLabelText("Fecha límite")).toHaveFocus();
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();
		rerender(
			<DatesField start={null} due={null} readOnly onChange={onChange} />,
		);
		expect(screen.getByRole("button", { name: "Fechas" })).toBeDisabled();
	});
});
