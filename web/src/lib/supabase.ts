import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configured = Boolean(url && key);

// Someone arriving from an invitation email. The link carries their session after #, with
// type=invite. Read it before the client consumes and clears it, so they're asked to choose
// a password before anything else.
export const arrivedByInvite = typeof window !== "undefined" && /(^#|&)type=invite(&|$)/.test(window.location.hash);

// The anon (publishable) key is meant to be public. Access is controlled by the
// database's row level security and permission checks, never by this key.
export const supabase = createClient(url || "http://localhost", key || "missing", {
  auth: { persistSession: true, autoRefreshToken: true },
});

/** Turn a Supabase/Postgres error into a sentence for the user. */
export function errText(e: unknown): string {
  if (!e) return "Something went wrong.";
  if (typeof e === "string") return e;
  const m = (e as { message?: string }).message || String(e);
  if (/JWT expired|invalid JWT/i.test(m)) return "Your session expired. Sign in again.";
  if (/Failed to fetch|NetworkError/i.test(m)) return "Can't reach the server. Check your connection and try again.";
  return m;
}

/** Call an RPC and throw a readable error on failure. */
export async function rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(errText(error));
  return data as T;
}

/** Call the documents Edge Function with the signed-in user's token. */
export function docsFn<T = unknown>(body: FormData | Record<string, unknown>): Promise<T> {
  return edgeFn<T>("documents", body);
}

/** Call an Edge Function that checks the signed-in user's token. */
export async function edgeFn<T = unknown>(name: string, body: FormData | Record<string, unknown>): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Your session expired. Sign in again.");
  let r: Response;
  try {
    r = await fetch(`${url}/functions/v1/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${session.access_token}`, apikey: key || "",
        ...(body instanceof FormData ? {} : { "content-type": "application/json" }) },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch (e) { throw new Error(errText(e)); }
  const out = await r.json().catch(() => ({ message: `The server answered ${r.status}` }));
  if (!r.ok) throw new Error(errText(out));
  return out as T;
}
