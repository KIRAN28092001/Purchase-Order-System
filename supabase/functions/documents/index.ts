// Supabase Edge Function: attach files and make PO PDFs. The logic is in core.js.
// Deployed with verify_jwt off: core.js checks the caller's token with Supabase Auth itself,
// so the browser's CORS preflight (which carries no token) gets through.
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";
import { handle } from "./core.js";

const env = {
  url: Deno.env.get("SUPABASE_URL")!,
  anonKey: Deno.env.get("SUPABASE_ANON_KEY")!,
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
};

Deno.serve((req) => handle(req, env, { PDFDocument, StandardFonts, rgb }));
