-- A block put on a unit by hand, for a reason of its own ("painters still in
-- BR"), as distinct from a block that only means "a blind here needs fixing".
-- Marking the unit's last deficiency fixed lifts the second kind and leaves
-- the first alone; only Unblock or Installed clears a hold.
--
-- Nullable on purpose: a phone that has not updated yet can push a batch of
-- units where some rows carry the key and some do not, and the missing ones
-- arrive as null. A NOT NULL column would refuse the whole batch and wedge
-- that phone's upload until it updated. Null reads as false.
alter table public.units add column if not exists install_hold boolean default false;
