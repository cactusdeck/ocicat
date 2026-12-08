import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { Avatar } from "./Avatar";

describe("Avatar", () => {
	it("shows initials, labelled with the name", () => {
		render(<Avatar name="Ana Maria Lopez" />);
		const a = screen.getByRole("img", { name: "Ana Maria Lopez" });
		expect(a).toHaveTextContent("AM");
	});
	it("uses one initial for a single name", () => {
		render(<Avatar name="cher" />);
		expect(screen.getByRole("img")).toHaveTextContent("C");
	});
	it("renders the image when a src is given", () => {
		const { container } = render(<Avatar name="Ana" src="/a.png" />);
		expect(container.querySelector("img")).toHaveAttribute("src", "/a.png");
	});
	it("falls back to initials when the image fails", async () => {
		const { container } = render(<Avatar name="Ana" src="/broken.png" />);
		const img = container.querySelector("img");
		if (img) fireEvent.error(img);
		expect(await screen.findByText("A")).toBeInTheDocument();
	});
	it("tries a new src after a failed one", () => {
		const { container, rerender } = render(
			<Avatar name="Ana" src="/broken.png" />,
		);
		const img = container.querySelector("img");
		if (img) fireEvent.error(img);
		expect(container.querySelector("img")).toBeNull();
		rerender(<Avatar name="Ana" src="/fixed.png" />);
		expect(container.querySelector("img")).toHaveAttribute("src", "/fixed.png");
	});
	it("gives the same name the same colour", () => {
		render(
			<>
				<Avatar name="Ana" />
				<Avatar name="Ana" />
			</>,
		);
		const [a, b] = screen.getAllByRole("img");
		expect(a?.getAttribute("data-hue")).toBe(b?.getAttribute("data-hue"));
	});
	it("draws an agent as a bot icon in its colour, still labelled", async () => {
		await activateLocale("es");
		const { container } = render(<Avatar name="Robo" agent color="violet" />);
		const a = screen.getByRole("img", { name: /^Robo/ });
		expect(a).toHaveAttribute("data-agent");
		expect(a).not.toHaveTextContent("R");
		expect(container.querySelector("svg")).not.toBeNull();
	});
	it("an agent is announced as an agent, decorative or not", async () => {
		await activateLocale("es");
		const { rerender } = render(
			<Avatar name="Robo" agent color="violet" decorative />,
		);
		expect(screen.getByRole("img")).toHaveAccessibleName("Agente");
		rerender(<Avatar name="Robo" agent color="violet" />);
		expect(screen.getByRole("img")).toHaveAccessibleName("Robo (agente)");
	});
});
