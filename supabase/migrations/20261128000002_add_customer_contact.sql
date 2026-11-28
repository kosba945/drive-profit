-- Add customer_contact (phone or email) column to public.licenses
alter table public.licenses
  add column if not exists customer_contact text;
