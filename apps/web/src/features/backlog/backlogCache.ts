import type { SearchTasksDTO } from "@cactusdeck/pulso-shared";
import type { InfiniteData } from "@tanstack/react-query";

type Pages = InfiniteData<SearchTasksDTO, string | null>;

/** The loaded tasks of the list, page after page. */
export const flat = (data: { pages: SearchTasksDTO[] } | undefined) =>
	data?.pages.flatMap((page) => page.items) ?? [];

/**
 * The same pages with the tasks in `order` (ids): each page keeps its size, so a task that moves
 * from one page to another does not change what "Cargar más" asks for.
 */
export function withOrder(data: Pages, order: readonly string[]): Pages {
	const byId = new Map(flat(data).map((task) => [task.id, task]));
	let at = 0;
	return {
		...data,
		pages: data.pages.map((page) => {
			const size = page.items.length;
			const items = order
				.slice(at, at + size)
				.flatMap((id) => byId.get(id) ?? []);
			at += size;
			return { ...page, items };
		}),
	};
}

/** The pages without `taskId`, one fewer in every `total`. */
export function withoutTask(data: Pages, taskId: string): Pages {
	if (!flat(data).some((task) => task.id === taskId)) return data;
	return {
		...data,
		pages: data.pages.map((page) => ({
			...page,
			items: page.items.filter((task) => task.id !== taskId),
			total: Math.max(0, page.total - 1),
		})),
	};
}
