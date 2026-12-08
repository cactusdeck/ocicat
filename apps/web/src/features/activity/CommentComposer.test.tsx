import type { PersonDTO } from "@cactusdeck/pulso-shared";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import { CommentComposer } from "./CommentComposer";
import { fromWire, mentionLabels } from "./mentionInput";

const person = (id: string): PersonDTO => ({
	id,
	name: "Ana Perez",
	avatarUrl: null,
	kind: "person",
	disabled: false,
	role: "member",
	hasAccess: true,
});

describe("CommentComposer labels while open", () => {
	beforeAll(() => activateLocale("es"));

	it("keeps each label with its person when someone with a lower id appears", async () => {
		const user = userEvent.setup();
		const before = [person("u2"), person("u3")];
		const labels = mentionLabels(before);
		const { text, mentions } = fromWire("<@u2> and <@u3>", before, labels);
		const onSubmit = vi.fn().mockResolvedValue(true);
		const props = {
			label: "Editar",
			submitLabel: "Guardar",
			initialText: text,
			initialMentions: mentions,
			initialLabels: labels,
			onSubmit,
		};
		const { rerender } = render(<CommentComposer people={before} {...props} />);
		expect(text).toBe("@Ana Perez and @Ana Perez (2)");
		// Someone with a lower id joins while the editor is open.
		rerender(<CommentComposer people={[person("u1"), ...before]} {...props} />);
		const box = screen.getByRole("textbox", { name: "Editar" });
		await user.click(box);
		await user.type(box, " ok");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
		expect(onSubmit).toHaveBeenCalledWith("<@u2> and <@u3> ok");
	});

	it("offers the newcomer a free label, never one already in use", async () => {
		const user = userEvent.setup();
		const before = [person("u2"), person("u3")];
		const labels = mentionLabels(before);
		const { text, mentions } = fromWire("<@u2> and <@u3>", before, labels);
		const onSubmit = vi.fn().mockResolvedValue(true);
		const props = {
			label: "Editar",
			submitLabel: "Guardar",
			initialText: text,
			initialMentions: mentions,
			initialLabels: labels,
			onSubmit,
		};
		const { rerender } = render(<CommentComposer people={before} {...props} />);
		rerender(<CommentComposer people={[person("u1"), ...before]} {...props} />);
		const box = screen.getByRole("textbox", { name: "Editar" });
		await user.click(box);
		await user.type(box, " @");
		const options = await screen.findAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual([
			"Ana Perez (3)",
			"Ana Perez",
			"Ana Perez (2)",
		]);
		await user.keyboard("{Enter}");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
		expect(onSubmit).toHaveBeenCalledWith("<@u2> and <@u3> <@u1>");
	});
});
