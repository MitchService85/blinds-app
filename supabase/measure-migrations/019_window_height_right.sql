-- Right-side height for a drop measured at both ends (sixteenths of an
-- inch). Null = one height, in windows.height. See lib/types.ts.
alter table windows add column if not exists height_right integer;
