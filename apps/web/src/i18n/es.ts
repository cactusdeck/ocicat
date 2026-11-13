/** Source dictionary. `MessageKey` is derived from it; `en.ts` must have the same keys. */
const es = {
	"app.name": "Pulso",
	"common.loading": "Cargando",
	"common.cancel": "Cancelar",
	"common.close": "Cerrar",
	"common.save": "Guardar",
	"common.retry": "Reintentar",
	"errors.network": "No se pudo conectar con el servidor",
	"errors.generic": "Algo salió mal. Inténtalo de nuevo.",
	"home.greeting": "Hola, {name}",
	"auth.login.title": "Inicia sesión",
	"auth.login.subtitle": "Entra a tu espacio de trabajo",
	"auth.login.email": "Correo electrónico",
	"auth.login.password": "Contraseña",
	"auth.login.submit": "Entrar",
	"theme.system": "Sistema",
	"theme.light": "Claro",
	"theme.dark": "Oscuro",
	"ui.dialog.close": "Cerrar",
	"ui.toast.close": "Cerrar",
	"ui.toast.region": "Notificaciones",
	"ui.spinner.label": "Cargando",
	"ui.select.placeholder": "Selecciona una opción",
} as const;

export type MessageKey = keyof typeof es;
export default es satisfies Record<MessageKey, string>;
