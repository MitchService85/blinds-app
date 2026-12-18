-- A window's own Elite e-PIC One portal choices (product, fabric, motor,
-- stacking), set from the Portal sheet. Null = use the floor's
-- defaults.portal. The floor-level settings live in floors.defaults (jsonb),
-- so they needed no column. See lib/types.ts PortalOverride.
alter table windows add column if not exists portal_override jsonb;
