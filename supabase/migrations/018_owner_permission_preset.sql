-- Review-only migration. Do not apply until explicitly approved.
-- The "completo" user permission preset is the default for newly-created Owners.

update public.permission_presets
set permissions = permissions || '["users.manage"]'::jsonb
where code = 'completo'
  and not permissions @> '["users.manage"]'::jsonb;
