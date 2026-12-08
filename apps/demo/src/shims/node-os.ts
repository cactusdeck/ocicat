// The one thing of `node:os` the server asks for while it checks a webhook's
// address ("is this the server itself?"). A browser has no network interfaces.
export const networkInterfaces = (): Record<string, never> => ({});
