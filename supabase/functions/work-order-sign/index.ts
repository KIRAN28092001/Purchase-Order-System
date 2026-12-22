// Supabase Edge Function: the work order signing page's server side. The logic is in core.js.
// Deployed with verify_jwt off: the signer has no account. The one-time token in the emailed
// link is checked by the database (as a hash), and every call uses the service key.
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";
import { handle } from "./core.js";

const env = {
  url: Deno.env.get("SUPABASE_URL")!,
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
};

Deno.serve((req) => handle(req, env, { PDFDocument, StandardFonts, rgb }));
