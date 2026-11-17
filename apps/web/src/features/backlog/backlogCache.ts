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

/**
 * Puts `task` back right after `prevId` (null: first) wherever the list has that task now; when the
 * neighbour is gone it goes back to `index` of the loaded list. A task the list had lost comes back
 * with one more in every `total` (the undo of `withoutTask`); one it still has only changes place.
 * Each move undoes only itself this way, whatever other moves did to the list in the meantime.
 */
export function withTaskAfter(
	data: Pages,
	task: SearchTasksDTO["items"][number],
	prevId: string | null,
	index: number,
): Pages {
	const had = flat(data).some((x) => x.id === task.id);
	const order = flat(data).filter((x) => x.id !== task.id);
	const at =
		prevId === null
			? 0
			: order.findIndex((x) => x.id === prevId) + 1 ||
				Math.min(index, order.length);
	order.splice(at, 0, task);
	// The page that held the task grows by one; the others keep their size.
	const sizes = data.pages.map((page) => page.items.length);
	if (!had) {
		let seen = 0;
		const page = sizes.findIndex((size) => {
			seen += size;
			return at < seen;
		});
		const grown = page === -1 ? sizes.length - 1 : page;
		sizes[grown] = (sizes[grown] ?? 0) + 1;
	}
	let from = 0;
	return {
		...data,
		pages: data.pages.map((page, i) => {
			const size = sizes[i] ?? 0;
			const items = order.slice(from, from + size);
			from += size;
			return had
				? { ...page, items }
				: { ...page, items, total: page.total + 1 };
		}),
	};
}
