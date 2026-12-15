-- Dec 15 2026: back to manual QR + proof-of-payment upload. The hosted-checkout
-- gateway is gone, so its link columns are unused. Already run on live.
alter table hub_invoice_payment_links
  drop column if exists paymongo_link_id,
  drop column if exists paymongo_checkout_url,
  drop column if exists provider;
