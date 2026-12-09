[English](../license.md)

# Licencia y módulo

En **Administración → Licencia** (solo administradores de la instalación) se guarda una clave de licencia y se sube un módulo firmado. Ocicat no llama a ningún servidor para nada de esto: comprueba las firmas aquí, con las claves públicas que trae cada compilación. Una compilación sin claves de confianza rechaza cualquier clave y cualquier módulo con "Esta compilación todavía no acepta licencias", y ninguna variable de entorno añade claves.

Esta guía es para quien administra la instalación y para quien escribe el módulo. Lo que el módulo puede hacer dentro de Ocicat está en [extensions.md](extensions.md).

## La clave

- Se pega entera, tal como llegó. Ocicat comprueba su firma y muestra el comprador, la edición, hasta cuándo tiene actualizaciones y los **últimos 6 caracteres**. La clave entera no vuelve a mostrarse: no sale en la pantalla, en las respuestas de la API, en el registro (tampoco cuando falla al guardarse: el error dice solo que no se pudo), en los eventos de administración ni en las exportaciones.
- Se guarda **cifrada** con la clave de la instalación (`secret.key`, como la contraseña del correo) en los ajustes de la instalación, dentro de la base de datos: va con la base en las copias (`ocicat backup` en SQLite; `pg_dump` en PostgreSQL), y ni la base ni su copia la llevan en claro. Una clave guardada en claro por una versión anterior se cifra sola al arrancar.
- Para leerla hace falta **el mismo `secret.key`**: guárdalo con las copias (`ocicat backup` y `ocicat backup --files-only` lo llevan). Si restauras la base sin el suyo, Ocicat arranca sin clave (lo dice en el registro y el módulo queda inactivo): vuelve a pegarla en Administración → Licencia.
- Cuando terminan las actualizaciones, **lo instalado sigue funcionando**. Lo que cambia es qué módulos se aceptan: uno publicado después de esa fecha no se activa.
- Quitar la clave desactiva el módulo y conserva su archivo y sus datos: vuelve a activarse al poner otra vez una clave válida.

## El módulo

Un archivo `.ocicatmod` de **10 MB** como mucho. Antes de cambiar nada, Ocicat comprueba, en este orden:

1. la firma del archivo;
2. que lleve exactamente los archivos firmados, ni uno más ni uno menos;
3. que sea para esta versión de Ocicat (mayor.menor) y para su contrato de extensiones;
4. que haya una clave de licencia válida;
5. que el módulo haya salido dentro del periodo de actualizaciones de la clave.

Después lo importa desde esos bytes en memoria y lo activa **al momento**, sin reiniciar ni reinstalar. Un archivo rechazado no toca el módulo activo, y la pantalla dice por qué no se aceptó.

- Se guarda en `<carpeta de datos>/extensions/module.ocicatmod` (también con S3: el módulo va al disco de datos, como `secret.key`) y entra en `ocicat backup`, en `ocicat backup --files-only` y en `ocicat restore`.
- Sin clave, o fuera del periodo de actualizaciones, el módulo se guarda **inactivo** solo si no hay otro activo; la clave, después, lo activa. Con uno activo, se rechaza y el activo sigue.
- **Quitar el módulo** lo desactiva y borra su archivo. Sus tablas y sus datos se quedan: si vuelve, los encuentra.
- Al actualizar Ocicat a otra versión menor, el módulo instalado queda inactivo (con sus datos) hasta que subas el de esa versión.
- `OCICAT_EXTENSION_DISABLED=1` arranca Ocicat sin cargar el módulo, para salir de uno que no deja trabajar ([configuración](install/configuration.md#módulo-y-licencia)).
- El módulo corre **dentro** del proceso de Ocicat, con acceso a todo: la firma dice de dónde viene, no lo encierra.

### Reemplazar el módulo

Subir otra versión con un módulo activo lo cambia **sin hueco**: el nuevo se prepara mientras el anterior sigue funcionando y, si no llega a activarse, el anterior se queda como estaba (con su archivo). Los pasos están en [extensions.md → Reemplazar un módulo](extensions.md#reemplazar-un-módulo).

- Las migraciones del nuevo se aplican **mientras el anterior sigue atendiendo**: durante unos segundos, el código viejo trabaja sobre el esquema nuevo. Por eso las migraciones de un módulo deben ser **aditivas** (tablas, columnas que admiten nulos o tienen valor por defecto, índices); borrar o renombrar va en una versión posterior.
- Si el nuevo llegó a migrar y luego falló, el anterior sigue activo hasta que Ocicat se reinicie. Al arrancar, la base tiene migraciones que el anterior no conoce y queda **inactivo** ("datos de una versión más nueva"): sube una versión que funcione. Las migraciones no se deshacen.

### Memoria

Cada versión **distinta** que se carga se queda en la memoria del proceso hasta reiniciar Ocicat: Node no descarga un módulo ya importado. Volver a activar el mismo archivo no suma nada.

- Con un módulo pequeño es poco. El de muestra de las pruebas (unos 9 KB) sube la memoria residente unos 6 MB al instalarlo y menos de 0,5 MB más por cada uno de tres reemplazos (medido en la imagen de Ocicat, en SQLite y en PostgreSQL).
- Un módulo grande pesa más: varias decenas de MB por versión con un módulo de varios MB.
- Si se suben muchas versiones seguidas sin reiniciar, **reinicia Ocicat** para devolver esa memoria.

## Para quien escribe el módulo

- El archivo del servidor es **un solo ESM** cuya exportación por defecto es la extensión. **Sin imports desnudos** (`import "hono"` no carga): todo lo compartido llega por `host` (`host.lib`, `host.core`, `host.shared`), y `node:*` sí se puede importar. Compílalo con todo dentro.
- El `id`, la `version` y el `apiVersion` de la extensión deben ser los del manifiesto firmado.
- Guarda el estado **dentro de `setup`**: si el mismo archivo se activa otra vez sin reiniciar, `setup` se llama de nuevo sobre el mismo módulo y lo que viva fuera de `setup` sigue ahí.
- El trozo web se sirve desde los archivos firmados bajo la carpeta de `manifest.web`; el archivo del servidor nunca se sirve.
- `e2e/fixtures/sample-module/` es un ejemplo completo y pequeño (servidor, migración por dialecto, ruta, herramienta MCP y pestaña de Administración).

## Arranque y comprobación de salud

Ocicat activa el módulo guardado **antes** de empezar a escuchar, para que ninguna petición vea los permisos sin él. Mientras tanto, `/api/v1/health` no responde.

- `setup` y `start` del módulo tienen **15 s** cada uno. Si fallan o se pasan, Ocicat arranca sin el módulo y la pantalla de la licencia dice por qué.
- Las **migraciones** del módulo no tienen tope: no se pueden cortar a medias. Con una migración larga, el arranque tarda lo que tarde.
- La imagen da **30 s** al arrancar antes de contar la comprobación de salud (`HEALTHCHECK --start-period=30s`; `start_period` en Compose). Un arranque más largo puede marcar el contenedor como **no sano**, y un orquestador estricto puede reiniciarlo mientras migra. Si una versión del módulo trae una migración larga, amplía ese margen para esa actualización.
- Un apagado en mitad de una subida del módulo puede salir con código 1: la subida se espera, y su activación puede no caber en los 10 s del apagado ([extensions.md → Apagado](extensions.md#apagado)).
