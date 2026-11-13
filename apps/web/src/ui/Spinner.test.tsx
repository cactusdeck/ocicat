import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n";
import { Spinner } from "./Spinner";

beforeAll(() => activateLocale("es"));

describe("Spinner", () => {
	it("is a labelled status", () => {
		render(<Spinner />);
		expect(
			screen.getByRole("status", { name: "Cargando" }),
		).toBeInTheDocument();
	});
	it("has text a screen reader announces", () => {
		render(<Spinner />);
		expect(screen.getByRole("status")).toHaveTextContent("Cargando");
	});
	it("can be decorative", () => {
		const { container } = render(<Spinner decorative />);
		expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
	});
});
