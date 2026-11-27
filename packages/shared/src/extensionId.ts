/**
 * An extension's id: the prefix of everything it brings (its routes, tools,
 * `ext.<id>.*` actions, `ext_<id>_*` tables, live events and files). No
 * hyphen: with `_` as the separator, `ext_<id>_` is never the prefix of
 * another id's tables.
 */
export const EXTENSION_ID = /^[a-z][a-z0-9]{1,30}$/;
