(() => {
	var theme = "light";
	var pref = "system";
	try {
		pref = localStorage.getItem("pulso.theme");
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
})();
