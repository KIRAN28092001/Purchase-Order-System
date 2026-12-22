-- The document a subcontractor signs, uploaded on the work order. Applied on its own, before
-- the next file, because Postgres can't use a new enum value in the same transaction.
alter type public.document_category add value if not exists 'signing_document';
