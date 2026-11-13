import type es from "./es";

const en: Record<keyof typeof es, string> = {
	"app.name": "Pulso",
	"common.loading": "Loading",
	"common.cancel": "Cancel",
	"common.close": "Close",
	"common.save": "Save",
	"common.retry": "Retry",
	"errors.network": "Could not reach the server",
	"errors.generic": "Something went wrong. Please try again.",
	"home.greeting": "Hello, {name}",
	"auth.login.title": "Sign in",
	"auth.login.subtitle": "Enter your workspace",
	"auth.login.email": "Email",
	"auth.login.password": "Password",
	"auth.login.submit": "Sign in",
	"theme.system": "System",
	"theme.light": "Light",
	"theme.dark": "Dark",
	"ui.dialog.close": "Close",
	"ui.toast.close": "Close",
	"ui.toast.region": "Notifications",
	"ui.spinner.label": "Loading",
	"ui.select.placeholder": "Select an option",
};

export default en;
