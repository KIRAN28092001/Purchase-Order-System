import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { arrivedByInvite, rpc, supabase } from "./supabase";

export type Access = {
  user_id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  company_wide: boolean;
  roles: string[];
  permissions: string[];
};

type AuthState = {
  session: Session | null;
  access: Access | null;
  loading: boolean;
  /** True after the user opens a password reset link, until they set a new password. */
  recovering: boolean;
  /** True when the user came from an invitation email: the password screen welcomes them. */
  invited: boolean;
  doneRecovering: () => void;
  /** True if the user holds the permission through any role. The server still checks per project. */
  can: (perm: string) => boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [loading, setLoading] = useState(true);
  const [recovering, setRecovering] = useState(arrivedByInvite);

  const load = useCallback(async (s: Session | null) => {
    setSession(s);
    if (!s) { setAccess(null); setLoading(false); return; }
    try { setAccess(await rpc<Access>("my_access")); } catch { setAccess(null); }
    setLoading(false);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") load(s);
      else setSession(s);
    });
    return () => sub.subscription.unsubscribe();
  }, [load]);

  const value: AuthState = {
    session, access, loading, recovering, invited: arrivedByInvite, doneRecovering: () => setRecovering(false),
    can: (perm) => Boolean(access?.is_active && access.permissions.includes(perm)),
    refresh: async () => { const { data } = await supabase.auth.getSession(); await load(data.session); },
    signOut: async () => { await supabase.auth.signOut(); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
