-- MCA Procurement: security review fixes.
-- 1. PO void and close reasons get the same 2,000-character limit as every other reason.
-- 2. Roles, permissions and departments are readable by active users only, like everything else.

update public.purchase_orders set void_reason = left(void_reason, 2000) where length(void_reason) > 2000;
update public.purchase_orders set close_reason = left(close_reason, 2000) where length(close_reason) > 2000;
alter table public.purchase_orders
  add constraint purchase_orders_void_reason_len check (void_reason is null or length(void_reason) <= 2000),
  add constraint purchase_orders_close_reason_len check (close_reason is null or length(close_reason) <= 2000);

alter policy roles_read on public.roles using (public.is_active_user());
alter policy permissions_read on public.permissions using (public.is_active_user());
alter policy role_permissions_read on public.role_permissions using (public.is_active_user());
alter policy departments_read on public.departments using (public.is_active_user());
