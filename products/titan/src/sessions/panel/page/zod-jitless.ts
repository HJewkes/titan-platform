import { z } from "zod";

// zod otherwise probes for eval, which the page's content security policy reports as a violation.
z.config({ jitless: true });
