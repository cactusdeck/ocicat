(() => {
	var theme = "light";
	var pref = "system";
	try {
		pref = localStorage.getItem("ocicat.theme");
	} catch {}
	if (pref !== "light" && pref !== "dark") {
		try {
			theme = window.matchMedia("(prefers-color-scheme: dark)").matches
				? "dark"
				: "light";
		} catch {}
	} else {
		theme = pref;
	}
	document.documentElement.dataset.theme = theme;
	// The density goes on before the first paint too, so rows do not jump when the app starts.
	var density = "comfortable";
	try {
		if (localStorage.getItem("ocicat.density") === "compact")
			density = "compact";
	} catch {}
	document.documentElement.dataset.density = density;
	// So does the content width: pages do not change width when the app starts.
	var contentWidth = "contained";
	try {
		if (localStorage.getItem("ocicat.contentWidth") === "full")
			contentWidth = "full";
	} catch {}
	document.documentElement.dataset.contentWidth = contentWidth;
	// And how a task opens: a side panel or a centered window.
	var taskView = "drawer";
	try {
		if (localStorage.getItem("ocicat.taskView") === "modal") taskView = "modal";
	} catch {}
	document.documentElement.dataset.taskView = taskView;
})();
