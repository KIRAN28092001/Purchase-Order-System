-- Pin the search path on two helpers the security advisor flagged. Neither reads a table.
alter function public.rev_code(int) set search_path = public;
alter function public.report_check_dates(date, date) set search_path = public;
