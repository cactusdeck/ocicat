import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

beforeAll(() => activateLocale("es"));

function Harness({ onChange }: { onChange?: (o: boolean) => void }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button onClick={() => setOpen(true)}>Open</Button>
			<Dialog
				open={open}
				onOpenChange={(o) => {
					setOpen(o);
					onChange?.(o);
				}}
				title="Invite"
				description="Send an invitation"
				footer={<Button>Send</Button>}
			>
				<input aria-label="email" />
			</Dialog>
		</>
	);
}

describe("Dialog", () => {
	it("is named by its title and described by its description", async () => {
		render(<Harness />);
		await userEvent.click(screen.getByRole("button", { name: "Open" }));
		const d = screen.getByRole("dialog", { name: "Invite" });
		expect(d).toHaveAccessibleDescription("Send an invitation");
	});

	it("traps focus: Tab cycles inside the dialog", async () => {
		render(<Harness />);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Open" }));
		const dialog = screen.getByRole("dialog");
		for (let i = 0; i < 6; i++) {
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);
		}
		for (let i = 0; i < 6; i++) {
			await user.tab({ shift: true });
			expect(dialog.contains(document.activeElement)).toBe(true);
		}
	});

	it("closes on Escape and returns focus to the trigger", async () => {
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);
		const user = userEvent.setup();
		const trigger = screen.getByRole("button", { name: "Open" });
		await user.click(trigger);
		await user.keyboard("{Escape}");
		expect(onChange).toHaveBeenLastCalledWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		await waitFor(() => expect(trigger).toHaveFocus());
	});

	it("has a translated close button", async () => {
		render(<Harness />);
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Open" }));
		await user.click(screen.getByRole("button", { name: "Cerrar" }));
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
});
