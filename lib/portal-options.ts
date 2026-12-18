// Option lists copied from Elite's e-PIC One portal ("ADD Sales Order Item",
// read 2026-12-18). Values are spelled exactly as the portal's dropdowns so a
// Portal sheet line can be matched by eye or by script. See
// docs/superpowers/specs/2026-12-18-epic-portal-field-map.md.
//
// ponytail: a snapshot, not a sync. Elite adds and drops fabrics; when a name
// stops matching, re-read the dropdown and replace the list.

/** Roller fabrics, grouped by first word to keep this file readable. */
const ROLLER_FABRIC_GROUPS = `
Andes: BO Cloud, BO Silver, LF Cloud, LF Dune, LF Ice, LF Natural, LF Onyx, LF Silver, LF Storm
BAILEY: LF | BLACK, LF | CHARCOAL, LF | GREY, LF | IVORY, LF | WHITE
Beaumont: | Flax, | Flint, | Parchment, | Pebble, | Wheat
Bentley: LF | Geddy White, LF | Silver Lining, LF | Tamarind, LF | White Opulence, LF | Wrought Iron
Brooklyn: Heights | Black, Heights | Dark Grey, Heights | Light Grey, Heights | Mushroom, Heights | Sand, Heights | White
Carter: BO | Smoke, BO | Stone, BO | White
Cecilia: LF Grey, LF Ivory, LF Sand, LF White
Easton: BO Chalk White, BO Clay Beige, BO Cream Silk, BO Pearl River, BO Sail Cloth, LF Chalk White, LF Clay Beige, LF Cream Silk, LF Pearl River, LF Sail Cloth
Eco: I LF Almond, I LF Arctic, I LF Ash, I LF Fawn, I LF Linen, I LF Opal, I LF Shadow
Emerson: LF Cloud White, LF Rain Cloud, LF Sand Storm, LF Storm Cloud
Greenscreen: Evolve 3% Cloud
Hampton: Lf | Grey, Lf | Ivory, Lf | Taupe, Lf | White
Haze: BO Cream, BO Snow, BO Stone, BO White
HL: - Abby RD Ash, - Abby RD Champagne, - Abby RD Cool Grey, - Abby RD Sand, - Abby RD Ultra White, - Abby RD Warm Grey, - Arbour | Birch, - Arbour | Maple, - Arbour | Oak, - Aspen RD | Frostine, - Aspen RD | Nordic Grey, - Aspen RD | Silver, - Aspen RD | Snowfall White, - Aspen RD | Storm, - Basic LF | Black, - Basic LF | Grey, - Basic LF | Ice, - Basic LF | Ivory, - Basic LF | Pewter, - Basic LF | White, - Bellevue LF | Cream, - Bellevue LF | Dark Grey, - Bellevue LF | Grey, - Bellevue LF | Taupe, - Bellevue LF | White, - Cecilia LF Grey, - Cecilia LF Ivory, - Cecilia LF Mocha, - Cecilia LF Sand, - Cecilia LF White, - Chenille RD Ivory, - Chenille RD Steel, - Chenille RD Warm Grey, - Chenille RD White, - Denver RD Angora, - Denver RD Ferret, - Denver RD Mink, - Denver RD Owl, - Evening RD Anthracite, - Evening RD Clay, - Evening RD Grey, - Evening RD Ivory, - Evening RD Vanilla, - Evening RD White, - Grayson LF Cool White, - Grayson LF Cream, - Grayson LF Dark Grey, - Grayson LF Navy Black, - Grayson LF Warm White, - Isabelle LF Grey, - Isabelle LF White, - Jewel LF Opal, - Jewel LF Pearl, - Jewel LF Silver, - Lexus LF Cream, - Lexus LF Grey, - Lexus LF White, - Luna RD Dark Gray, - Luna RD Gray, - Luna RD Ice White, - Luna RD Ivory, - Luna RD White, - Mila LF Almond, - Mila LF Hazelnut, - Mila LF Macadamia, - Mila LF Pecan, - Mila LF Walnut, - Montana RD Adobe, - Montana RD Ash, - Montana RD Rock, - Piper LF Agate, - Piper LF Pyrite, - Piper LF Quartz, - Piper LF Selenite, - Radience LF Pearl, - Radience LF Silver, - Radience LF Topaz, - Radience LF White, - Radience XL LF Pearl, - Radience XL LF Silver, - Radience XL LF White, - Sierra LF Light Grey, - Sierra LF Platinum, - Stacey LF Antique, - Stacey LF Dove, - Stacey LF Onyx, - Stacey LF Stone, - Stacey LF Storm, - Stacey LF True White, - Tiana RD Moonstone, - Tiana RD Pearl, - Tiana RD Silver
Hudson: BO Boulder, BO Gravel, BO Pebble, BO Shale, BO Stone
Lily: LF Ashwood, LF Distant Shore, LF Driftwood, LF Gray Owl, LF Light Oak
Logan: LF Biscotti, LF Chia Seeds, LF Earl Grey, LF Hazelnut, LF Oat
Malibu: White
Marilyn: Bo | Cotton, Bo | Extra White, Bo | Marine, Bo | Pebble, Bo | Wicker
Monroe: BO Black, BO Jute, BO Linen, BO Pebble, BO Shadow, BO Tan, BO White, FR BO White
North: Pole Bo | Dove, Pole Bo | Goldfinch, Pole Bo | Owl, Pole Bo | Raven, Pole Bo | Sparrow, Pole Bo | Swan
Palmer: BO Ivory, BO Linen, BO Moonstone, BO Stormweave, BO White
Phoenix: BO Buff, BO Cloud, BO Dove, BO Night, BO Seagull, LF Buff, LF Cloud, LF Dove, LF Night, LF Seagull
ProSilver: Xtreme 2% Beige, Xtreme 2% Black, Xtreme 2% Bronze, Xtreme 2% Dark Grey, Xtreme 2% Light Grey, Xtreme 2% Steel Grey, Xtreme 2% White, Xtreme 4% Beige, Xtreme 4% Black, Xtreme 4% Dark Grey, Xtreme 4% Light Grey, Xtreme 4% Steel Grey, Xtreme 4% White
ProWeave: M 1% Charcoal/Charcoal, M 1% Linen/Stone, M 1% Pearl/Linen, M 1% White/Linen, M 1% White/Pearl, M 1% White/White, M 3% Charcoal/Charcoal, M 3% Linen/Stone, M 3% Pearl/Linen, M 3% White/Linen, M 3% White/Pearl, M 3% White/White, M 5% Charcoal/Charcoal, M 5% Linen/Stone, M 5% Pearl/Linen, M 5% White/Linen, M 5% White/Pearl, M 5% White/White, S 0% Alabaster, S 0% Husky Grey, S 0% Jet Black, S 0% Natural, S 0% Platinum, S 0% Sandlot, S 0% Slate, S 0% Ultra White, S 0% White, S 1% Alabaster, S 1% Husky Grey, S 1% Jet Black, S 1% Natural, S 1% Platinum, S 1% Sandlot, S 1% Slate, S 1% Ultra White, S 1% White, S 3% Alabaster, S 3% Husky Grey, S 3% Jet Black, S 3% Natural, S 3% Platinum, S 3% Sandlot, S 3% Slate, S 3% Ultra White, S 3% White, S 5% Alabaster, S 5% Husky Grey, S 5% Jet Black, S 5% Natural, S 5% Platinum, S 5% Sandlot, S 5% Slate, S 5% Ultra White, S 5% White, S BO Alabaster, S BO Jet Black, S BO Platinum, S BO White
Rattan: | Ash Grey, | Linen, | Oatmeal, | Walnut, | White
Ridge: Bo | Cashmere, Bo | Graphite, Bo | Morning Fog, Bo | Velvet Stone, Bo | Winter Linen, Lf | Cashmere, Lf | Graphite, Lf | Morning Fog, Lf | Velvet Stone, Lf | Winter Linen
SE: - ANDES BO DUNE, - ANDES LF DUNE, - CHERRY BLOSSOM BO SILVER, - CHERRY BLOSSOM LF CLOUD, - CROSSHATCH BO DOVE, - CROSSHATCH BO DUNE, - CROSSHATCH BO ONYX, - CROSSHATCH BO SILVER, - DAMASK BO DUNE, - DAMASK BO PALE OAK, - DAMASK BO SILVER, - DAMASK LF PALE OAK, - DAMASK LF SILVER, - DAMASK LF STORM, - GRASSCLOTH BO MOODY GREY, - GRASSCLOTH BO NATURAL TAN, - GRASSCLOTH BO SILVER BIRCH, - LATTICE BO CLOUD, - LATTICE LF SILVER, - MARBLE LF DOVE, - MARBLE LF DUNE, - MARBLE LF ONYX, - MARBLE LF SILVER, - MERINO BO CHESTNUT, - MERINO BO METALLIC GREY, - MERINO BO NORDIC COAL, - MERINO BO SILVER DUST, - MERINO BO WARM ALMOND, - MERINO BO WOOD SMOKE, - PRATO BO ASPHALT, - PRATO BO DESERT, - PRATO BO PEARLY WHITE, - PRATO BO POLISHED SILVER, - PRATO BO SAND SHELL, - PRATO BO SILVER, - STRIATE BO OCEAN, - STRUCTURE LF SILVER, - WAVES LF ONYX, - WAVES LF SILVER, - WAVES LF SNOW
Skylar: BO Birch, BO Cloud, BO Putty, BO Pyrite, LF Birch, LF Cloud, LF Putty, LF Pyrite
Smith: BO Grey Salt
Sofie: Opal, Pearl, Sand, Stone, White
Spencer: BO Ash, BO Birch, BO Ebony, BO Frost, BO Stone, BO Vanilla
Stately: LF Caviar, LF Champagne, LF Cobblestone, LF Silk, LF Silver Lining, LF Truffle
Strata: Bo | Bronze, BO | Coal, Bo | Linen, Bo | Smoke, Bo | Straw, Bo | White, Lf | Bronze, Lf | Coal, Lf | Linen, Lf | Smoke, Lf | Straw, Lf | White
Suede: BO Horseshoe, BO Rawhide, BO Saddle, BO Straw, BO White Cloud
Sutton: BO Cloud, BO Dune, BO Natural, BO Onyx, BO Pale Oak, BO Silver, BO Snow, LF Cloud, LF Dune, LF Natural, LF Onyx, LF Pale Oak, LF Silver, LF Snow
SW4600: 3% | P06-Chalk
Twilight: LF Dawn, LF Dusk, LF Nightfall, LF Sundown
Vinyl: BO Boucle White, BO Clay, BO Duplex Black, BO Grey, BO Matte White, BO XL Boucle White, BO XL Clay, BO XL Grey, BO XL Matte White, XL Black/Black
Yukon: North Black Wolf, North Polar Bear, North Seal Grey, North Whale Grey, North White Horse
`;

export const ROLLER_FABRICS: string[] = ROLLER_FABRIC_GROUPS.trim()
  .split("\n")
  .flatMap((line) => {
    const i = line.indexOf(": ");
    const head = line.slice(0, i);
    return line
      .slice(i + 2)
      .split(", ")
      .map((rest) => `${head} ${rest}`);
  });

export const DRAPERY_FABRICS: string[] = `Berlin Clay, Berlin Ivory, Berlin Limestone, Berlin Marble, Berlin White, Blackout Lining, Carraway Anchor, Carraway Antique, Carraway Bakelite Ivory, Carraway Castle, Carraway Champagne, Cassia Boulevard, Cassia Lark, Cassia Sirocco, Coco Natural, Coco Whirlpool, Coco Wickham, Coco Winter White, Concourse Charcoal, Concourse Grey, Concourse White, Dallas Ivory, Dallas White, Dallas Winter White, Delray Blushing, Delray Filigree, Delray Parchment, Eclipse BO Black, Eclipse BO Cloud, Eclipse BO Graphite, Eclipse BO Linen, Eclipse BO Titan, Eclipse BO Winter White, Empire Voile 130 Black, Empire Voile 130 Champagne, Empire Voile 130 White, Everest Balance, Everest Casual, Everest Enigma, Everest Image, Everest Motif, Grenoble Champagne, Grenoble Oyster, Grenoble White, Grenoble Winter White, Hallmark Aura, Hallmark Luna, Hallmark Orion, Hallmark Rockaway, Hamlet Ash, Hamlet Ivory, Hamlet White, Karma Bisque, Karma Canvas, Karma Dovetail, Karma Porcelain, Karma Powder, Kidman Brilliant White, Kidman Marble, Kidman Natural, Kidman Soft Glow, Kidman Winter White, Light Filtering Lining, Light Filtering Lining Narrow, Linenhouse Cotton, Linenhouse Echo, Linenhouse Oatmeal, Linenhouse Stone, Linenhouse Winter White, Loft Enchanted, Loft Granite, Loft Moon Gaze, Loft Saber, Loft Timid, Network Grey, Network White, Nuance Abalone, Nuance Alabaster, Nuance Feather, Nuance Parchment, Nuance Silvermist, Riga Dimout Chickpea, Riga Dimout Grey, Riga Dimout Smoke, Riga Dimout Stone, Rona Champagne, Rona Fog, Rona Light Taupe, Rona Marble, Rona White, Savi Beau, Savi Gallant, Savi Orion, Savi Panache, Savi Zeal, Toronto Beach, Toronto Cotton, Toronto Eggshell, Toronto Flax, Toronto Storm, Traveller Bellini, Traveller Nimbus, Traveller Seedpearl, Valiant Cream, Valiant Stone, Valiant White, Vancouver Alabaster, Vancouver Dolphin, Vancouver Flannel, Vancouver Glaze, Vancouver Muslin, Velvet Burlap, Velvet Drizzle, Velvet Marble, Velvet Night, Velvet Vine, Vogue Calico, Vogue Canvas, Vogue Essential, Vogue Horizon, Vogue Stardust, Wide Antique, Wide Champagne, Wide Rockport, Wide Spa`.split(", ");

// ---- Roller (cassette) ----

export const CASSETTES = ["S-300 CASSETTE", "S-325 CASSETTE", "V-80 CASSETTE", "V-90 TWIN ROLLER CASSETTE", "M7 CASSETTE"];

export const CASSETTE_COLOURS = ["White", "Anodized Aluminum", "Black", "Espresso", "Linen"];

const RAIL_COLOURS = ["Alabaster", "Anodized Aluminum", "Black", "Linen", "White"];
export const BOTTOM_RAILS = [
  "HEM BAR",
  ...RAIL_COLOURS.map((c) => `EXPOSED - ${c}`),
  ...RAIL_COLOURS.map((c) => `FABRIC WRAP - ${c}`),
];

/** Non-motorized control types. MOTORIZED comes from the floor/window motorized flag. */
export const MANUAL_CONTROLS = ["CHAINGUARD", "CHAINGUARD™ PRO", "SPRINGDRIVE", "FREEMOTION", "WANDCONTROL", "PROWAND"];

export const CHAIN_TYPES = [
  "COLOUR COORDINATED",
  "PLASTIC CHAIN - Alabaster",
  "PLASTIC CHAIN - Grey",
  "PLASTIC CHAIN - Black",
  "PLASTIC CHAIN - Espresso",
  "PLASTIC CHAIN - White",
  "STEEL CHAIN",
];

/** Loop lengths the portal offers, in inches. */
export const CHAIN_LOOPS = [18, 24, 36, 48, 60, 72, 84, 96, 108];

export const ROLLER_MOTORS = [
  "SOMFY SONESSE 28 WIREFREE RTS MOTOR (1003297)",
  "SOMFY SONESSE 28 WIREFREE ZIGBEE MOTOR (1241755)",
  "SOMFY SONESSE ULTRA 30 WIREFREE RTS MOTOR (1003310)",
  "SOMFY SONESSE ULTRA 30 WIREFREE ZIGBEE MOTOR (1241752)",
  "SOMFY SONESSE 30 24V DC RTS MOTOR (1241142)",
  "SOMFY SONESSE 40 RTS MOTOR (1240485)",
  "SOMFY SONESSE 40 120V AC RTS MOTOR (1240380)",
  "E-MOTION 2.0 MIQO 25 LI-ION MOTOR (MT01-1325-069029-CT)",
  "E-MOTION 2.0 MIQO 28 LI-ION MOTOR (MT01-1328-069008-CT)",
  "E-MOTION 2.0 MIQO 35 LI-ION MOTOR (MT01-1335-069001)",
];

export const REMOTE_1CH = "SITUO 1 CHANNEL REMOTE (1870571)";
export const REMOTE_5CH = "SITUO 5 CHANNEL REMOTE (1870575)";
export const REMOTE_16CH = "TELIS 16 CHANNEL REMOTE (1811081)";
export const CHARGER = "CHARGER + MAGNETIC RIGID CABLE (9025166+9028560)";

export const ROLLER_LIMITS = { width: [6, 450], height: [6, 350] } as const;

// ---- Drapery (DRAPERY FABRIC & HARDWARE) ----

export const LININGS = ["NONE", "LIGHT FILTERING", "BLACKOUT"];
export const HEADER_STYLES = ["RIPPLEFOLD", "DOUBLE PINCH PLEAT", "TRIPLE PINCH PLEAT", "EURO PINCH PLEAT"];
export const FULLNESS = ["80%", "100%"];
export const STACKING = ["CENTRE SPLIT", "LEFT STACK", "RIGHT STACK", "OFF-CENTRE SPLIT"];
export const RETURNS = ["NONE", '4" RETURN L/R', '6" RETURN L/R', '8" RETURN L/R'];

const TRACK_FINISHES = ["Anthracite", "Black", "Bronze", "Gold", "Silver"];
export const TRACKS = [
  "10/14 STANDARD TRACK - Black",
  "10/14 STANDARD TRACK - White",
  "10/21 STANDARD HEAVY DUTY TRACK - Black",
  "10/21 STANDARD HEAVY DUTY TRACK - White",
  "10/20 STANDARD MOTORIZED TRACK - Black",
  "10/20 STANDARD MOTORIZED TRACK - White",
  ...TRACK_FINISHES.map((f) => `15/19 DECORATIVE SQUARE TRACK - ${f}`),
  ...[...TRACK_FINISHES, "White"].map((f) => `15/20 DECORATIVE ROUND TRACK - ${f}`),
  ...TRACK_FINISHES.map((f) => `15/22 DECORATIVE SQUARE MOTORIZED TRACK - ${f}`),
  ...[...TRACK_FINISHES, "White"].map((f) => `15/23 DECORATIVE ROUND MOTORIZED TRACK - ${f}`),
];

export const BRACKETS = [
  "CEILING MOUNT CLIP (508-0111) - WHITE",
  "CEILING MOUNT BRACKET (508-0102) - Black",
  "CEILING MOUNT BRACKET (508-0102) - White",
  'WALL MOUNT EXTENDABLE BRACKET 3" - 4.5" (508-0118) - Black',
  'WALL MOUNT EXTENDABLE BRACKET 3" - 4.5" (508-0118) - White',
];

/** Ripplefold takes snap carriers, pinch pleats take hook carriers. */
export const CARRIERS = [
  "RIPPLEFOLD 80% FULLNESS (SNAP CARRIERS) - Black",
  "RIPPLEFOLD 80% FULLNESS (SNAP CARRIERS) - White",
  "PINCH PLEAT (HOOK CARRIERS) - Black",
  "PINCH PLEAT (HOOK CARRIERS) - White",
];

export const MASTER_CARRIERS = ["NONE", "BUTT MASTER CARRIER - Black", "BUTT MASTER CARRIER - White"];

export const CONTROL_RODS = [
  "NO",
  ...["3FT.", "4FT.", "5FT."].flatMap((len) =>
    ["Anthracite", "Black", "Bronze", "Gold", "Silver", "White"].map((c) => `${len} - ${c}`)
  ),
];

/** Portal names are longer (part numbers); these prefixes are what to pick. */
export const DRAPERY_MOTORS = [
  "SOMFY GLYDEA ULTRA 35 120V AC - RTS",
  "SOMFY GLYDEA ULTRA 60 120V AC - RTS",
  "SOMFY IRISMO 45 WIREFREE - RTS",
  "SOMFY IRISMO 35 MINI 24V DC - RTS",
  "E-MOTION MIQO LI-ION",
  "E-MOTION MIQO 120V AC DRAPERY MOTOR",
];
