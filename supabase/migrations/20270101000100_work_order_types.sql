-- MCA Procurement: work orders, part 1.
-- A new kind of document, the signed work order PDF. Postgres can't use a new enum value in the
-- transaction that adds it, so it gets a file of its own, applied before the rest.
alter type public.document_category add value if not exists 'work_order_pdf';
