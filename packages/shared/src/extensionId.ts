/**
 * An extension's id: the prefix of everything it brings (its routes, tools,
 * `ext.<id>.*` actions, `ext_<id with _>_*` tables, live events and files).
 */
export const EXTENSION_ID = /^[a-z][a-z0-9-]{1,30}$/;
