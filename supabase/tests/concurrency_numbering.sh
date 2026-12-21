#!/bin/bash
# 40 separate connections create a PO on the same job at the same moment.
# Every PO must get a different number, with no gaps. Run after run_local.sh.
set -euo pipefail
export PGUSER=postgres
DB=mca_test
read -r UID_ PROJ VEND CC < <(psql -X -tA -F' ' -d $DB -c "select (select id from auth.users where email='coord@mca.test'),
  (select id from public.projects where job_number='25-112'), (select id from public.vendors limit 1),
  (select id from public.cost_codes where code='08')")
BEFORE=$(psql -X -tA -d $DB -c "select last_value from public.po_sequences where scope_key='job:25-112'")
for i in $(seq 1 40); do
  psql -X -q -tA -d $DB -v ON_ERROR_STOP=1 >/dev/null <<SQL &
select set_config('request.jwt.claims', '{"sub":"$UID_","role":"authenticated"}', false);
set role authenticated;
select public.create_po(gen_random_uuid(), '$PROJ', '$VEND', null, '{"description":"Concurrency $i"}',
  '[{"description":"x","quantity":"1","unit_price":"1","cost_code_id":"$CC"}]');
SQL
done
wait
psql -X -tA -d $DB -v ON_ERROR_STOP=1 <<SQL
do \$\$
declare n int; d int; lo int; hi int;
begin
  select count(*), count(distinct po_number), min(right(po_number,4)::int), max(right(po_number,4)::int)
    into n, d, lo, hi from public.purchase_orders po join public.po_revisions r on r.po_id = po.id and r.revision_no = 0
   where r.description like 'Concurrency %';
  if n <> 40 or d <> 40 or hi - lo <> 39 or lo <> $BEFORE + 1 then
    raise exception 'numbering under concurrency failed: % rows, % distinct, range % to %', n, d, lo, hi;
  end if;
  raise notice 'concurrency ok: 40 POs, 40 distinct numbers, % to %, no gaps', lo, hi;
end \$\$;
SQL
