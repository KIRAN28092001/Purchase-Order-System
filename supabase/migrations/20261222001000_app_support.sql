-- MCA Procurement: read helpers for the web app.
-- These only report what the database already enforces. Every action function
-- still checks permissions itself, so a stale or edited screen can't bypass them.

-- Who am I and what can I do (any project)?
create or replace function public.my_access() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'user_id', p.id,
    'email', p.email,
    'full_name', p.full_name,
    'is_active', p.is_active,
    'company_wide', public.is_company_wide(),
    'roles', coalesce((select jsonb_agg(ur.role_id order by ur.role_id) from public.user_roles ur where ur.user_id = p.id), '[]'::jsonb),
    'permissions', case when p.is_active then coalesce((
        select jsonb_agg(distinct rp.permission_key) from public.user_roles ur
        join public.role_permissions rp on rp.role_id = ur.role_id where ur.user_id = p.id), '[]'::jsonb)
      else '[]'::jsonb end)
  from public.profiles p where p.id = auth.uid()
$$;

-- Which actions are open to me on this PO right now?
create or replace function public.po_actions(p_po uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  po public.purchase_orders;
  v_open public.po_revisions;
  v_step uuid;
begin
  select * into po from public.purchase_orders where id = p_po;
  if not found or not public.can_view_project(po.project_id) then return '{}'::jsonb; end if;
  select * into v_open from public.po_revisions where po_id = p_po and status in ('draft', 'under_review', 'revision_requested');
  if v_open.status = 'under_review' then
    select id into v_step from public.po_approval_steps
    where revision_id = v_open.id and round = v_open.approval_round and status = 'pending' order by level limit 1;
  end if;
  return jsonb_build_object(
    'edit', v_open.status in ('draft', 'revision_requested') and public.can_edit_po(p_po),
    'submit', v_open.status in ('draft', 'revision_requested') and public.can_edit_po(p_po)
              and public.has_permission('po.submit', po.project_id),
    'decide', v_step is not null and public.has_permission('po.approve', po.project_id)
              and public.can_decide_step(v_step, auth.uid()),
    'issue', po.status = 'approved' and public.has_permission('po.issue', po.project_id),
    'revise', po.status in ('approved', 'issued', 'partially_received', 'received') and v_open.id is null
              and public.has_permission('po.revise', po.project_id),
    'void', po.status not in ('voided', 'closed', 'partially_received', 'received')
            and public.has_permission('po.void', po.project_id),
    'close', po.status in ('approved', 'issued', 'partially_received', 'received') and v_open.id is null
             and public.has_permission('po.close', po.project_id));
end $$;

-- POs whose current approval step I can decide.
create or replace function public.my_approval_queue() returns setof uuid
language sql stable security definer set search_path = public as $$
  select po.id
  from public.purchase_orders po
  join public.po_revisions r on r.po_id = po.id and r.status = 'under_review'
  join lateral (select s.id from public.po_approval_steps s
                where s.revision_id = r.id and s.round = r.approval_round and s.status = 'pending'
                order by s.level limit 1) cur on true
  where public.is_active_user() and public.can_decide_step(cur.id, auth.uid())
$$;

-- PO history for anyone who can see the project (the audit log itself stays restricted).
create or replace function public.po_history(p_po uuid)
returns table (created_at timestamptz, action text, summary text, actor_name text, details jsonb)
language sql stable security definer set search_path = public as $$
  select a.created_at, a.action, a.summary, coalesce(nullif(pr.full_name, ''), pr.email), a.details
  from public.audit_logs a
  left join public.profiles pr on pr.id = a.actor_id
  where a.entity_type = 'purchase_order' and a.entity_id = p_po
    and exists (select 1 from public.purchase_orders po where po.id = p_po and public.can_view_project(po.project_id))
  order by a.created_at, a.id
$$;

-- Totals per project and per vendor. security_invoker: RLS on the base tables applies.
create view public.project_summary with (security_invoker = true) as
select p.id, p.job_number, p.name, p.client_name, p.location, p.status, p.contract_value, p.project_manager_id,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0) as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(s.id) filter (where s.status = 'draft') as draft_count,
       count(s.id) filter (where s.status = 'under_review' or s.open_revision_status = 'under_review') as review_count
from public.projects p
left join public.po_summary s on s.project_id = p.id
group by p.id;

create view public.vendor_summary with (security_invoker = true) as
select v.id, v.vendor_code, v.name, v.category, v.contact_name, v.phone, v.email, v.payment_terms, v.is_active,
       count(s.id) filter (where s.status <> 'voided') as po_count,
       coalesce(sum(s.committed_amount), 0) as committed_amount,
       coalesce(sum(s.pending_amount), 0) as pending_amount,
       count(distinct s.project_id) as project_count
from public.vendors v
left join public.po_summary s on s.vendor_id = v.id
group by v.id;

-- Grants for the new objects (same rules as 20261222000900_grants).
revoke all on public.project_summary, public.vendor_summary from anon, authenticated;
grant select on public.project_summary, public.vendor_summary to authenticated;
revoke all on function public.my_access(), public.po_actions(uuid), public.my_approval_queue(), public.po_history(uuid)
  from public, anon, authenticated;
grant execute on function public.my_access(), public.po_actions(uuid), public.my_approval_queue(), public.po_history(uuid)
  to authenticated;
