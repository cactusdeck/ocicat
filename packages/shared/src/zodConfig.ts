import { z } from "zod";

// The web app's Content Security Policy forbids `new Function`. zod probes for it when it
// builds a schema, and a blocked probe is reported as a violation even though zod catches
// the error. `jitless` skips the probe (and the JIT it enables).
// Import this file, alone and first, from the web entry point: it must run before any schema
// is built. The server does not import it and keeps the JIT.
z.config({ jitless: true });
