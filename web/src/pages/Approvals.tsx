import { Shell } from "../components/Shell";
import { POTable } from "../components/POTable";
import { ErrorBox, Loading } from "../components/ui";
import { db, q, useLoad, type PoSummary } from "../lib/data";
import { rpc } from "../lib/supabase";

export function ApprovalsPage() {
  const { data, error, loading, reload } = useLoad(async () => {
    const ids = await rpc<string[]>("my_approval_queue");
    if (ids.length === 0) return [];
    return q<PoSummary[]>(db.from("po_summary").select("*").in("id", ids).order("created_at"));
  }, []);
  return (
    <Shell crumbs={[["Approvals"]]}>
      <div className="ph"><div><h1>Approvals</h1><p>POs whose current approval level is yours to decide. Oldest first.</p></div></div>
      <div className="card">
        {loading && !data ? <Loading /> : error ? <div className="card-b"><ErrorBox msg={error} retry={reload} /></div>
          : <POTable rows={data || []} empty="Nothing is waiting for your approval." />}
      </div>
    </Shell>
  );
}
