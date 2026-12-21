-- MCA Procurement: grants. Safe to re-run; later migrations should end by repeating this.
--
-- Supabase grants every new table and function in public to anon and authenticated.
-- Undo that: anon gets nothing, authenticated may SELECT (RLS filters rows) and may
-- call only the API functions listed below.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

grant select on all tables in schema public to authenticated;
revoke select on public.po_sequences from authenticated;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

do $$
declare
  f text;
  -- Called by the app through /rest/v1/rpc/...
  api text[] := array[
    'mark_notifications_read', 'admin_set_user', 'admin_set_user_roles',
    'save_project', 'set_project_members', 'save_cost_code', 'save_vendor', 'save_vendor_tax_info',
    'set_numbering_scheme', 'create_po', 'save_po_draft', 'submit_po', 'decide_po', 'start_po_revision',
    'issue_po', 'void_po', 'close_po', 'save_approval_rule', 'remove_approval_rule',
    -- Read-only predicates used inside RLS policies; they must be executable by the caller.
    'is_active_user', 'is_company_wide', 'has_role', 'has_permission', 'can_view_project', 'can_edit_po'];
begin
  foreach f in array api loop
    execute (select string_agg(format('grant execute on function %s to authenticated', p.oid::regprocedure), '; ')
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = f);
  end loop;
end $$;

-- Everything else (log_audit, notify, allocate_po_number, write_po_lines, write_po_header,
-- can_decide_step, notify_next_approvers, require_permission, parse_decimal, format_po_number,
-- trigger functions) runs only inside the API functions above.
