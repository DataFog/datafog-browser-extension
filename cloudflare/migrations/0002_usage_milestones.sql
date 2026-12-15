-- Additive so installed clients can continue reporting generic errors.
INSERT INTO events (event) VALUES
  ('masking_completed'),
  ('first_pdf_processed'),
  ('active_day'),
  ('activation_within_24_hours'),
  ('pdf_error'),
  ('masking_error'),
  ('vault_error'),
  ('restoration_error');
