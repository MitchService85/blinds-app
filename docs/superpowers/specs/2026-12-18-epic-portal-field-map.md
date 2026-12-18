# e-PIC One portal (Elite) field map vs Measure

Source: entering the Ken O'Con 319B quote (1436101, 9 roller shades) on 2026-12-15/17,
plus a read of a blank "ADD Sales Order Item" form on 2026-12-18 (nothing saved).
Portal: https://89056.picbusiness.com. No API; keyed in screen by screen. Residential
jobs go through here; commercial still goes to Elite as the Window Shades xlsx.
Only ROLLER SHADES / CASSETTE was mapped; other groups (cellular, roman, drapery...)
have their own forms.

## Order header
Tag Name (e.g. `KENOC_FINAL`), Client PO (defaults to the order number), Client,
General Comments, Ship-To tab with Ship-Via (`CWO PICK UP` / Not Selected).
Measure has project name/address only.

## Per blind (roller, cassette)

| Portal field | Options | Measure today | Gap |
|---|---|---|---|
| Group / Product / Model | ROLLER SHADES / ROLLER SHADES/ROULEAUX or TELESHADE / HEADRAIL, CASSETTE, FASCIA, OPEN ROLL | Product column blank | **missing** (floor default) |
| Quantity | number | quantity | ok |
| Fabric ("Color") + Color Number | 416 named fabrics; code auto-fills, e.g. `ProWeave S 0% Alabaster` = `PWS0ALAB` | per-room-type free text (mbed/liv/bed/kit/stu), no Den slot | **missing exact name/code** |
| Linked Shades | NO, 2-ON-1 (centre support), 2/3/4/5 LINKED, each shade's own width | widths[] per bay | map panels to linked shades |
| Width, Height | inches + eighths | sixteenths, floored to eighths | ok |
| Measurement / Mount Type | only `TIGHT (INSIDE)` or `FINISHED (OUTSIDE)` | mount and measure kept apart | map by measure; inside+finished has no portal option |
| Model / Hardware | S-300, S-325, V-80, V-90 TWIN ROLLER, M7 cassette | nothing | **missing**. Portal bumps S-300 to S-325 by size and warns to match the room |
| Cassette Colour | Anodized Aluminum, Black, Espresso, Linen, White | nothing | **missing** |
| Reverse Roll | checkbox (hidden on cassette) | roll "Rev" | ok |
| Control Type | CHAINGUARD, MOTORIZED, SPRINGDRIVE, FREEMOTION, WANDCONTROL, PROWAND, CHAINGUARD PRO | motorized flag | **missing** non-chain manual types (44 Charles hand-pull) |
| Control Side | LEFT / RIGHT | drive + override | ok |
| Chain Type | COLOUR COORDINATED, PLASTIC Alabaster/Grey/Black/Espresso/White, STEEL | chain_type free text | pick from list |
| Control Length | DEFAULT, 18" to 108" loop | chain_length any inch | snap to list; portal shows its default (48" on an 86" drop) |
| Spring Assist, Planetary Clutch, Hold-Down Brackets | checkboxes | nothing | rarely used, skip |
| Bottom Rail | HEM BAR, EXPOSED or FABRIC WRAP in Alabaster/Anodized/Black/Linen/White | nothing | **missing** |
| Side Channels | NO / ALUMINUM / PVC | nothing | default NO |
| Motor (when MOTORIZED) | 13 Somfy (Sonesse 28, Ultra 30, 30 24V, 40, RTS or Zigbee) + 8 Rollease E-Motion | boolean only | **missing** |
| Power | Li-ion charger + cable, 24V supply, 94.5" extension | nothing | **missing** (one charger per job) |
| Remotes | Situo 1/5, Telis 16, Situo 5 Variation; Ysia Zigbee; Decoflex/Smoove wall remotes | nothing | **missing** (one per room, on its first blind) |
| Tag/Room | text, e.g. `319B-DEN` | windowTagLabel | ok |
| Special Instruction tab | free text | notes, deducts | deducts (Dl/Dr/D) go here |

## Drapery (Group DRAPERY / DRAPERY FABRIC & HARDWARE / DRAPERY)
Other products: fabric only, hardware only, parts, and "Essential" versions.
Fields in order: Quantity, Fabric (125 drapery fabrics), Dual Layered (two tracks),
Stationary Panels, Width, Height, Measurement (`FINISHED (OUTSIDE MOUNT)` /
`TIGHT (INSIDE MOUNT)`), Lining (NONE / LIGHT FILTERING / BLACKOUT), Header Style
(RIPPLEFOLD, DOUBLE/TRIPLE/EURO PINCH PLEAT), Header Size 3.5", Bottom Hem (4" hem
stitch / weighted), Fullness (80% / 100%), Stacking (centre split, left, right,
off-centre), Returns (none, 4/6/8"), Track Model (29: standard, heavy duty,
motorized, decorative square/round), Mounting Brackets (ceiling clip, ceiling
bracket, wall extendable 3"-4.5"), Carrier Type & Colour (snap carriers for
ripplefold, hook carriers for pinch pleat), Master Carrier, Control Rod / Fling Rod
(3/4/5 ft, six finishes; Elite recommends one on manual drapes), Track Splice,
Tag/Room, bracket and carrier counts (portal computes). Motorized adds Drapery
Motor (Somfy Glydea Ultra 35/60, Irismo 35/45, E-Motion Miqo) and power/remotes.
Portal note: height INCLUDES the track; the finished drape rests about 1/2" off the floor.

## Built in Measure (2026-12-18)
Floor settings live in `floors.defaults.portal`; per-window product, fabric, motor
and stacking in `windows.portal_override` (migration 010). Export → "Elite portal
sheet" lists every blind in portal order, greys fields unchanged from the line
above, and flags what the portal would reject. Logic in `lib/portal.ts`, option
lists in `lib/portal-options.ts`. Remotes: one per room on its first motorized
blind, 1/5/16 channel by blind count. Chargers ride on the first motorized blinds.

## Pricing the portal shows (for quoting later)
Each item shows a live Price Detail (shade price + cassette surcharge + bottom rail
surcharge). The summary has List, Surcharge, Discount (50/50/10), Unit, Extended,
then a $9/blind "Estimated Handling Fee / Freight" (charged on pickup too, Mike
thinks it's a warehouse fee) and HST.

## Portal behaviour
- A saved item's settings carry into the next one: enter blinds grouped by fabric/hardware.
- An item form left open too long times out and the line is lost.
- 96" wide shades warn about oversize shipping.
- Leaving the add-item form via Summary discards it.

## Not yet checked
Whether a motor is forced by width (K2, 26 3/4", got the Sonesse 28).
