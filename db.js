const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RANKS = { member: 0, allseeingeye: 0, moderator: 1, admin: 2, netanyahu: 3, cocreator: 3, creator: 4 };

// ---------------------------------------------------------------------------
// banner collection
// ---------------------------------------------------------------------------

const RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic', 'secret', 'godly', 'creator'];

// The sell value of an extra copy. Cooler banners sell for more shards.
const RARITIES = {
  common: { label: 'Common', color: '#94a3b8', sell: 6 },
  uncommon: { label: 'Uncommon', color: '#34d399', sell: 15 },
  rare: { label: 'Rare', color: '#38bdf8', sell: 35 },
  epic: { label: 'Epic', color: '#c4b5fd', sell: 80 },
  legendary: { label: 'Legendary', color: '#fbbf24', sell: 160 },
  mythic: { label: 'Mythic', color: '#fb7185', sell: 350 },
  secret: { label: 'Secret', color: '#c084fc', sell: 5000 },
  godly: { label: 'Godly', color: '#fde047', sell: 25000 },
  creator: { label: 'Creator', color: '#4ade80', sell: 0 },
};

// Every pack holds this many banners, from common to one mythic chase card.
const RARITY_SLOTS = [
  ['common', 6],
  ['uncommon', 5],
  ['rare', 4],
  ['epic', 3],
  ['legendary', 1],
  ['mythic', 1],
];

const PACK_DEFS = [
  {
    slug: 'nebula',
    name: 'Nebula',
    price: 200,
    tagline: 'Stardust basics and the first chase.',
    hues: [262, 196],
    weights: { common: 65, uncommon: 24, rare: 8, epic: 2.4, legendary: 0.5, mythic: 0.1 },
    names: [
      'Nebula Drift', 'Starfield', 'Comet Dust', 'Violet Haze', 'Orbit Glow',
      'Little Dipper', 'Ion Trail', 'Pulsar Blue', 'Moonlit Veil', 'Nova Spark',
      'Meteor Shower', 'Event Horizon', 'Quasar Bloom', 'Cosmic Ribbon', 'Dark Matter',
      'Supernova', 'Wormhole', 'Celestial Crown', 'Nebula Heart', 'Infinity Nebula',
    ],
  },
  {
    slug: 'emerald',
    name: 'Emerald',
    price: 350,
    tagline: 'Jungle greens with a mythic heart.',
    hues: [152, 96],
    weights: { common: 60, uncommon: 24, rare: 11, epic: 3.5, legendary: 1.2, mythic: 0.3 },
    names: [
      'Mosslight', 'Fern Shade', 'Jade Dew', 'Clover Field', 'Pine Whisper',
      'Canopy', 'Verdant Step', 'Bamboo Glow', 'Riverstone', 'Emerald Fin',
      'Dragonfly', 'Deep Jungle', 'Serpent Scale', 'Ancient Grove', 'Elixir Green',
      'Jade Emperor', 'Verdant Storm', 'Emerald Citadel', 'Heart of the Forest', 'Primordial Emerald',
    ],
  },
  {
    slug: 'sunset',
    name: 'Sunset',
    price: 500,
    tagline: 'Warm skies that end in fire.',
    hues: [32, 345],
    weights: { common: 55, uncommon: 25, rare: 13, epic: 4.9, legendary: 1.7, mythic: 0.4 },
    names: [
      'Peach Sky', 'Golden Hour', 'Coral Dusk', 'Warm Breeze', 'Mango Glow',
      'Amber Trail', 'Rose Horizon', 'Tangerine', 'Beach Bonfire', 'Crimson Cloud',
      'Desert Heat', 'Ember Fade', 'Midnight Sun', 'Solar Flare', 'Molten Sky',
      'Scarlet Horizon', 'Phoenix Rise', 'Burning Canvas', 'Eternal Sunset', 'Sunfall',
    ],
  },
  {
    slug: 'void',
    name: 'Void',
    price: 750,
    tagline: 'Dark pulls for dark tastes.',
    hues: [276, 232],
    weights: { common: 50, uncommon: 24, rare: 15, epic: 6.5, legendary: 3.5, mythic: 1 },
    names: [
      'Shadow Step', 'Night Static', 'Empty Room', 'Duskfall', 'Obsidian',
      'Silent Orbit', 'Black Glass', 'Hollow Moon', 'Umbral', 'Null Signal',
      'Dark Current', 'Abyss Bloom', 'Voidwalk', 'Eclipse Core', 'Singularity',
      'The Deep', 'Eventide', 'Nothingness', 'Void Sovereign', 'Entropy',
    ],
  },
  {
    slug: 'aurora',
    name: 'Aurora',
    price: 1100,
    tagline: 'Cold light, bright legends.',
    hues: [168, 268],
    weights: { common: 44, uncommon: 24, rare: 17, epic: 8.5, legendary: 5, mythic: 1.5 },
    names: [
      'Frostlight', 'Arctic Dawn', 'Glacier Blue', 'Polar Mist', 'Ice Prism',
      'Cold Aurora', 'Sky Ribbon', 'Boreal', 'Frozen Tide', 'Crystal Veil',
      'Northern Lights', 'Solar Wind', 'Magnetic Sky', 'Iridescent', 'Frostfire',
      'Aurora Gate', 'Polar Crown', 'Skyweaver', 'Aurora Prime', 'Eternal Aurora',
    ],
  },
  {
    slug: 'sakura',
    name: 'Sakura',
    price: 1500,
    tagline: 'Soft petals, hard pulls.',
    hues: [338, 312],
    weights: { common: 38, uncommon: 23, rare: 19, epic: 10.5, legendary: 7, mythic: 2.5 },
    names: [
      'Petal', 'Blossom', 'Pink Cloud', 'Hanami', 'Soft Bloom',
      'Cherry Tea', 'Spring Path', 'Peach Bloom', 'Petal Storm', 'Lantern Bloom',
      'Crimson Petal', 'Moon Blossom', 'Silk Garden', 'Falling Sakura', 'Porcelain Bloom',
      'Koi Dream', 'Sakura Storm', 'Imperial Blossom', 'Sakura Empress', 'Eternal Spring',
    ],
  },
  {
    slug: 'cyber',
    name: 'Cyber',
    price: 2200,
    tagline: 'Neon hardware and glitch mythics.',
    hues: [186, 86],
    weights: { common: 32, uncommon: 22, rare: 20, epic: 13, legendary: 9.5, mythic: 3.5 },
    names: [
      'Neon Wire', 'Pixel Dust', 'Glitch', 'Chrome', 'Laser Grid',
      'Data Stream', 'Circuit', 'Synth Wave', 'Hologram', 'Night City',
      'Overclock', 'Cyber Bloom', 'Neural Link', 'Quantum Chip', 'Neon Rain',
      'Machine Dream', 'Cyber Core', 'Ghost Protocol', 'Cyber Overlord', 'Singularity Drive',
    ],
  },
  {
    slug: 'gilded',
    name: 'Gilded',
    price: 3500,
    tagline: 'The richest set in Aster.',
    hues: [46, 28],
    weights: { common: 24, uncommon: 20, rare: 21, epic: 16, legendary: 13, mythic: 6 },
    names: [
      'Brass', 'Honey Light', 'Gold Leaf', 'Coin Shine', 'Amber Glass',
      'Warm Alloy', 'Lucky Charm', 'Sun Token', 'Silver Line', 'Platinum',
      'Royal Seal', 'Crown Jewel', 'Golden Vault', 'Bullion', 'Gold Rush',
      'Sunforge', 'Throne', 'Midas Touch', 'Gilded Sovereign', 'The Golden Aster',
    ],
  },
  {
    slug: 'anime',
    name: 'Anime',
    price: 2500,
    tagline: 'Four legends hide in this set.',
    hues: [348, 214],
    weights: { common: 30, uncommon: 22, rare: 20, epic: 14, legendary: 10, mythic: 4 },
    names: [
      'First Light', 'Ramen Steam', 'School Gate', 'Cherry Wind', 'Train Window',
      'Rainy Rooftop', 'Blade Draw', 'Spirit Flame', 'Moonlit Shrine', 'Paper Talisman',
      'Sky Clash', 'Titan Wall', 'Hero Cape', 'Curse Mark', 'Domain Bloom',
      'Final Form', 'Limit Break', 'Thousand Cuts', 'Awakened', 'Legend Reborn',
    ],
  },
];

function shortestHue(from, to) {
  return ((to - from + 540) % 360) - 180;
}

function rarityForIndex(index) {
  let cursor = 0;
  for (const [rarity, count] of RARITY_SLOTS) {
    cursor += count;
    if (index < cursor) return rarity;
  }
  return 'mythic';
}

function buildBanners(packDef) {
  return packDef.names.map((name, index) => {
    const rarity = rarityForIndex(index);
    const rank = RARITY_ORDER.indexOf(rarity);
    const t = index / (packDef.names.length - 1);
    const h1 = (packDef.hues[0] + shortestHue(packDef.hues[0], packDef.hues[1]) * t + 360) % 360;
    const h2 = (h1 + 24 + rank * 6) % 360;
    const saturation = Math.min(97, 60 + rank * 7);
    const lightness = 24 + rank * 4.5;
    return {
      slug: `${packDef.slug}-${String(index + 1).padStart(2, '0')}`,
      name,
      pack: packDef.slug,
      packName: packDef.name,
      rarity,
      rarityLabel: RARITIES[rarity].label,
      rarityRank: rank,
      sell: RARITIES[rarity].sell,
      gradient: `linear-gradient(135deg, hsl(${Math.round(h1)} ${saturation}% ${Math.round(lightness)}%), hsl(${Math.round(h2)} ${Math.min(98, saturation + 8)}% ${Math.round(lightness + 22)}%))`,
      glow: `hsl(${Math.round(h1)} 92% 62%)`,
    };
  });
}

const PACKS = PACK_DEFS.map((def) => {
  const banners = buildBanners(def);
  const chase = banners[banners.length - 1];
  return {
    slug: def.slug,
    name: def.name,
    price: def.price,
    tagline: def.tagline,
    hues: def.hues,
    gradient: `linear-gradient(150deg, hsl(${def.hues[0]} 76% 26%), hsl(${def.hues[1]} 88% 50%))`,
    total: banners.length,
    chase: { name: chase.name, rarity: 'mythic' },
    legendaryOdds: Number((def.weights.legendary + def.weights.mythic).toFixed(2)),
    weights: def.weights,
    banners,
    secrets: [],
  };
});

const PACK_BY_SLUG = Object.fromEntries(PACKS.map((pack) => [pack.slug, pack]));

// Anime art cards. These are normal rarities, not secrets. Each one uses a
// picture from the Anime set.
const ANIME_ART_DEFS = [
  {
    slug: 'anime-one-for-all',
    name: 'One For All',
    rarity: 'rare',
    image: '/banners/anime-one-for-all.jpeg',
    gradient: 'linear-gradient(135deg, #04140c 4%, #15803d 52%, #facc15)',
    glow: '#4ade80',
  },
  {
    slug: 'anime-prince-of-saiyans',
    name: 'Prince of Saiyans',
    rarity: 'rare',
    image: '/banners/anime-prince-of-saiyans.jpeg',
    gradient: 'linear-gradient(135deg, #050b1a 4%, #1e3a8a 52%, #facc15)',
    glow: '#60a5fa',
  },
  {
    slug: 'anime-cursed-fist',
    name: 'Cursed Fist',
    rarity: 'epic',
    image: '/banners/anime-cursed-fist.jpeg',
    gradient: 'linear-gradient(135deg, #1a0500 4%, #b91c1c 48%, #fbbf24)',
    glow: '#f97316',
  },
  {
    slug: 'anime-attack-titan',
    name: 'Attack Titan',
    rarity: 'epic',
    image: '/banners/anime-attack-titan.jpeg',
    gradient: 'linear-gradient(135deg, #120a06 4%, #78350f 50%, #dc2626)',
    glow: '#f59e0b',
  },
  {
    slug: 'anime-six-eyes',
    name: 'Six Eyes',
    rarity: 'legendary',
    image: '/banners/anime-six-eyes.jpeg',
    gradient: 'linear-gradient(135deg, #050b1a 4%, #1d4ed8 48%, #e0f2fe)',
    glow: '#7dd3fc',
  },
  {
    slug: 'anime-symbol-of-peace',
    name: 'Symbol of Peace',
    rarity: 'legendary',
    image: '/banners/anime-symbol-of-peace.jpeg',
    gradient: 'linear-gradient(135deg, #1a1200 4%, #ca8a04 48%, #fef08a)',
    glow: '#fde047',
  },
  {
    slug: 'anime-saiyan-pride',
    name: 'Saiyan Pride',
    rarity: 'mythic',
    image: '/banners/anime-saiyan-pride.jpeg',
    gradient: 'linear-gradient(135deg, #1a0a00 4%, #ea580c 50%, #1d4ed8)',
    glow: '#fb923c',
  },
];

const animePack = PACK_BY_SLUG.anime;
for (const def of ANIME_ART_DEFS) {
  animePack.banners.push({
    slug: def.slug,
    name: def.name,
    pack: 'anime',
    packName: 'Anime',
    rarity: def.rarity,
    rarityLabel: RARITIES[def.rarity].label,
    rarityRank: RARITY_ORDER.indexOf(def.rarity),
    sell: RARITIES[def.rarity].sell,
    gradient: def.gradient,
    glow: def.glow,
    image: def.image,
  });
}
animePack.total = animePack.banners.length;
// The chase is the best mythic in the set.
const animeChase = [...animePack.banners].reverse().find((banner) => banner.rarity === 'mythic');
animePack.chase = { name: animeChase.name, rarity: 'mythic' };

// Secret cards. Each one has a flat chance per pack open, far below the normal
// rolls. A hit replaces the normal roll.
const SECRET_DEFS = [
  {
    pack: 'void',
    slug: 'void-black-hole',
    name: 'The Black Hole',
    odds: 100_000,
    oddsLabel: '0.001%',
    image: '/banners/void-black-hole.jpeg',
    gradient: 'linear-gradient(135deg, #05070d 4%, #1e3a8a 55%, #b91c1c)',
    glow: '#3b82f6',
  },
  {
    pack: 'gilded',
    slug: 'gilded-molten-circuit',
    name: 'Molten Circuit',
    odds: 100_000,
    oddsLabel: '0.001%',
    image: '/banners/gilded-molten-circuit.jpeg',
    gradient: 'linear-gradient(135deg, #140700 4%, #ea580c 55%, #fbbf24)',
    glow: '#f97316',
  },
  {
    pack: 'sakura',
    slug: 'sakura-violet-fracture',
    name: 'Violet Fracture',
    odds: 100_000,
    oddsLabel: '0.001%',
    image: '/banners/sakura-violet-fracture.jpeg',
    gradient: 'linear-gradient(150deg, #0b0316, #6d28d9 42%, #a855f7 62%, #1e1b4b)',
    glow: '#a855f7',
  },
  {
    pack: 'aurora',
    slug: 'aurora-synthetic-sun',
    name: 'Synthetic Sun',
    odds: 100_000,
    oddsLabel: '0.001%',
    image: '/banners/aurora-synthetic-sun.jpeg',
    gradient: 'linear-gradient(135deg, #1e1b4b 4%, #d946ef 55%, #7dd3fc)',
    glow: '#e879f9',
  },
  {
    pack: 'cyber',
    slug: 'cyber-neon-mural',
    name: 'Neon Mural',
    odds: 100_000,
    oddsLabel: '0.001%',
    image: '/banners/cyber-neon-mural.jpeg',
    gradient: 'linear-gradient(135deg, #04120c 4%, #7c3aed 50%, #a3e635)',
    glow: '#a3e635',
  },
  {
    pack: 'nebula',
    slug: 'nebula-crimson-heart',
    name: 'Crimson Heart',
    odds: 25_000,
    oddsLabel: '0.004%',
    image: '/banners/nebula-crimson-heart.jpeg',
    gradient: 'linear-gradient(135deg, #12030a 4%, #9f1239 55%, #38bdf8)',
    glow: '#fb7185',
  },
  {
    pack: 'sunset',
    slug: 'sunset-violet-dusk',
    name: 'Violet Dusk',
    odds: 75_000,
    oddsLabel: '0.0013%',
    image: '/banners/sunset-violet-dusk.jpeg',
    gradient: 'linear-gradient(135deg, #1e1b4b 4%, #c026d3 55%, #f59e0b)',
    glow: '#e879f9',
  },
  {
    pack: 'emerald',
    slug: 'emerald-jungle-river',
    name: 'Jungle River',
    odds: 50_000,
    oddsLabel: '0.002%',
    image: '/banners/emerald-jungle-river.jpeg',
    gradient: 'linear-gradient(135deg, #04120a 4%, #166534 50%, #38bdf8)',
    glow: '#34d399',
  },
  // The four Anime secrets. Each one is 1 in 50,000 per pack open.
  {
    pack: 'anime',
    slug: 'anime-ultra-instinct',
    name: 'Ultra Instinct',
    odds: 50_000,
    oddsLabel: '0.002%',
    image: '/banners/anime-ultra-instinct.jpeg',
    gradient: 'linear-gradient(135deg, #0b1220 4%, #c7d2fe 45%, #38bdf8)',
    glow: '#93c5fd',
  },
  {
    pack: 'anime',
    slug: 'anime-wings-of-freedom',
    name: 'Wings of Freedom',
    odds: 50_000,
    oddsLabel: '0.002%',
    image: '/banners/anime-wings-of-freedom.jpeg',
    gradient: 'linear-gradient(135deg, #1a1206 4%, #b45309 45%, #fde68a)',
    glow: '#fbbf24',
  },
  {
    pack: 'anime',
    slug: 'anime-plus-ultra',
    name: 'Plus Ultra',
    odds: 50_000,
    oddsLabel: '0.002%',
    image: '/banners/anime-plus-ultra.jpeg',
    gradient: 'linear-gradient(135deg, #04101f 4%, #1d4ed8 45%, #ef4444)',
    glow: '#60a5fa',
  },
  {
    pack: 'anime',
    slug: 'anime-king-of-curses',
    name: 'King of Curses',
    odds: 50_000,
    oddsLabel: '0.002%',
    image: '/banners/anime-king-of-curses.jpeg',
    gradient: 'linear-gradient(135deg, #140206 4%, #7f1d1d 45%, #f43f5e)',
    glow: '#fb7185',
  },
];

const SECRET_BANNERS = SECRET_DEFS.map((def) => ({
  slug: def.slug,
  name: def.name,
  pack: def.pack,
  packName: PACK_BY_SLUG[def.pack].name,
  rarity: 'secret',
  rarityLabel: RARITIES.secret.label,
  rarityRank: RARITY_ORDER.indexOf('secret'),
  sell: RARITIES.secret.sell,
  gradient: def.gradient,
  glow: def.glow,
  image: def.image,
  secret: true,
  odds: def.odds,
  oddsLabel: def.oddsLabel,
}));

for (const secret of SECRET_BANNERS) PACK_BY_SLUG[secret.pack].secrets.push(secret);

// Godly sits above Secret. It hides its name and drops like a secret card, only rarer.
const GODLY_BANNER = {
  slug: 'godly-middle-finger',
  name: 'Finger',
  pack: 'void',
  packName: PACK_BY_SLUG.void.name,
  rarity: 'godly',
  rarityLabel: RARITIES.godly.label,
  rarityRank: RARITY_ORDER.indexOf('godly'),
  sell: RARITIES.godly.sell,
  gradient: 'linear-gradient(135deg, #3b0764 4%, #f59e0b 55%, #fff7cc)',
  glow: '#fde047',
  image: '/banners/godly-middle-finger.svg',
  secret: true,
  odds: 1_000_000_000,
  oddsLabel: '0.0000001%',
};
// First in the list, so the rarest card rolls first.
PACK_BY_SLUG.void.secrets.unshift(GODLY_BANNER);

// The Creator banner. It never drops from a pack. Only a Creator account owns it.
const CREATOR_BANNER = {
  slug: 'creator-green-fn',
  name: 'Green FN',
  pack: 'creator',
  packName: 'Creator',
  rarity: 'creator',
  rarityLabel: RARITIES.creator.label,
  rarityRank: RARITY_ORDER.indexOf('creator'),
  sell: RARITIES.creator.sell,
  gradient: 'linear-gradient(135deg, #04140a, #15803d 62%, #052e16)',
  glow: '#22c55e',
  image: '/banners/creator-green-fn.jpeg',
  creatorOnly: true,
};

const BANNERS = [...PACKS.flatMap((pack) => pack.banners), ...SECRET_BANNERS, GODLY_BANNER, CREATOR_BANNER];
const BANNER_BY_SLUG = Object.fromEntries(BANNERS.map((banner) => [banner.slug, banner]));

// Holds only the secret cards and the Godly card, each with the same chance. It sits outside PACKS,
// so it adds no new set to the collection pages.
const SECRETS_PACK = {
  slug: 'secrets',
  name: 'Secrets',
  price: 100_000,
  tagline: `Every pull is one of the ${SECRET_BANNERS.length} secret banners or the Godly banner.`,
  gradient: 'linear-gradient(135deg, #12031f, #6d28d9 55%, #c084fc)',
  banners: [...SECRET_BANNERS, GODLY_BANNER],
  weights: { secret: 1, godly: 1 },
  secrets: [],
  total: SECRET_BANNERS.length + 1,
  chase: { name: 'Any secret', rarity: 'secret' },
  legendaryOdds: 100,
};
PACK_BY_SLUG[SECRETS_PACK.slug] = SECRETS_PACK;

function packPublic(pack) {
  return {
    slug: pack.slug,
    name: pack.name,
    price: pack.price,
    tagline: pack.tagline,
    gradient: pack.gradient,
    total: pack.total,
    chase: pack.chase,
    legendaryOdds: pack.legendaryOdds,
  };
}

// Slugs from the old single-banner shop map to the closest card in the set.
const LEGACY_BANNER_MAP = {
  nebula: 'nebula-01',
  emerald: 'emerald-12',
  sunset: 'sunset-12',
  void: 'void-12',
  aurora: 'aurora-12',
  sakura: 'sakura-12',
  cyber: 'cyber-12',
  gilded: 'gilded-20',
};

// ---------------------------------------------------------------------------
// database
// ---------------------------------------------------------------------------

// DATA_DIR lets a host mount a disk for the database. Without it, use ./data.
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'aster.db');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// Say where the database lives, so a host log shows if the disk is missing.
console.log(`Data: ${dbPath}`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    shards INTEGER NOT NULL DEFAULT 250,
    banner TEXT NOT NULL DEFAULT 'nebula-01',
    avatar TEXT NOT NULL DEFAULT '',
    banned INTEGER NOT NULL DEFAULT 0,
    muted_until INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    last_daily INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS owned_banners (
    user_id INTEGER NOT NULL,
    slug TEXT NOT NULL,
    acquired_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, slug)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS dm_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    recipient_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    actor_name TEXT,
    action TEXT NOT NULL,
    target_id INTEGER,
    target_name TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS casino_games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    game TEXT NOT NULL,
    wager INTEGER NOT NULL,
    state TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_casino_open ON casino_games (user_id, status, game);

  CREATE TABLE IF NOT EXISTS casino_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    game TEXT NOT NULL,
    wager INTEGER NOT NULL,
    multiplier REAL NOT NULL,
    payout INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_casino_bets_user ON casino_bets (user_id, id);

  CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL UNIQUE,
    banner_slug TEXT NOT NULL,
    ends_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    settled_at INTEGER,
    winner_id INTEGER,
    winner_name TEXT,
    winning_bid INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS auction_bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    amount INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_auction_bids_auction ON auction_bids (auction_id, amount);

  CREATE TABLE IF NOT EXISTS casino_prize_days (
    day TEXT PRIMARY KEY,
    paid_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS casino_prizes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    rank INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    amount INTEGER NOT NULL,
    paid_at INTEGER NOT NULL,
    UNIQUE(day, rank)
  );

  CREATE TABLE IF NOT EXISTS dawsy_scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    score INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(day, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_dawsy_scores_day ON dawsy_scores (day, score);

  CREATE TABLE IF NOT EXISTS dawsy_prize_days (
    day TEXT PRIMARY KEY,
    user_id INTEGER,
    username TEXT,
    score INTEGER NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL DEFAULT 0,
    paid_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    brief TEXT,
    body TEXT NOT NULL,
    portrait TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_characters_user ON characters (user_id, id);

  CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages (channel, id);
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS group_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS group_reads (
    user_id INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    last_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, group_id)
  );

  CREATE INDEX IF NOT EXISTS idx_group_messages ON group_messages (group_id, id);
  CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members (user_id);

  CREATE TABLE IF NOT EXISTS dm_reads (
    user_id INTEGER NOT NULL,
    peer_id INTEGER NOT NULL,
    last_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, peer_id)
  );

  CREATE TABLE IF NOT EXISTS signup_blocks (
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, value)
  );

  CREATE INDEX IF NOT EXISTS idx_dm_pair ON dm_messages (sender_id, recipient_id, id);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
`);

// Older databases have one row per banner. The count column holds extra copies.
const ownedColumns = db.prepare('PRAGMA table_info(owned_banners)').all();
if (!ownedColumns.some((column) => column.name === 'count')) {
  db.exec('ALTER TABLE owned_banners ADD COLUMN count INTEGER NOT NULL DEFAULT 1');
}

// Older databases have no activity switch. It defaults to on.
const userColumns = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some((column) => column.name === 'activity_visible')) {
  db.exec('ALTER TABLE users ADD COLUMN activity_visible INTEGER NOT NULL DEFAULT 1');
}

// Older databases have no titles. An empty title means no title.
if (!userColumns.some((column) => column.name === 'title')) {
  db.exec("ALTER TABLE users ADD COLUMN title TEXT NOT NULL DEFAULT ''");
}

// Banner trades: one user offers a spare banner copy to another user.
db.exec(`
  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    offered_slug TEXT NOT NULL,
    requested_slug TEXT NOT NULL DEFAULT '',
    requested_shards INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER NOT NULL DEFAULT 0
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_trades_to ON trades (to_id, status)');
db.exec('CREATE INDEX IF NOT EXISTS idx_trades_from ON trades (from_id, status)');

// Newer databases track who accepted an open trade offer.
const tradeColumns = db.prepare('PRAGMA table_info(trades)').all();
if (!tradeColumns.some((column) => column.name === 'accepted_by')) {
  db.exec('ALTER TABLE trades ADD COLUMN accepted_by INTEGER NOT NULL DEFAULT 0');
}

// Older databases have no profile pictures. An empty string means initials.
if (!userColumns.some((column) => column.name === 'avatar')) {
  db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
}

// The activity score. It starts from the messages already stored.
if (!userColumns.some((column) => column.name === 'score')) {
  db.exec('ALTER TABLE users ADD COLUMN score INTEGER NOT NULL DEFAULT 0');
  db.exec(`UPDATE users SET score =
      (SELECT COUNT(*) FROM messages m WHERE m.user_id = users.id)
    + (SELECT COUNT(*) FROM dm_messages d WHERE d.sender_id = users.id OR d.recipient_id = users.id)
    + (SELECT COUNT(*) FROM group_messages g WHERE g.user_id = users.id)`);
}

// The background a person picked for the site. An empty string is the default.
if (!userColumns.some((column) => column.name === 'background')) {
  db.exec("ALTER TABLE users ADD COLUMN background TEXT NOT NULL DEFAULT ''");
}

// The colour of the ring round a person's picture. Empty means no ring.
if (!userColumns.some((column) => column.name === 'ring')) {
  db.exec("ALTER TABLE users ADD COLUMN ring TEXT NOT NULL DEFAULT ''");
}

// A new account waits here until the Creator accepts it. The password is
// stored hashed, the same way a real account stores it.
db.exec(`
  CREATE TABLE IF NOT EXISTS signup_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )
`);

// A second password. Typing it at sign-in shows a connection error instead of
// opening the account. An empty string means it is off.
if (!userColumns.some((column) => column.name === 'duress_hash')) {
  db.exec("ALTER TABLE users ADD COLUMN duress_hash TEXT NOT NULL DEFAULT ''");
}

// Give @The Gambler the Violet Fracture banner if that account exists.
try {
  const gambler = db.prepare("SELECT id FROM users WHERE username = ?").get('The Gambler');
  if (gambler) {
    db.prepare(
      "INSERT INTO owned_banners (user_id, slug, acquired_at, count) VALUES (?, 'sakura-violet-fracture', ?, 1) ON CONFLICT (user_id, slug) DO NOTHING"
    ).run(gambler.id, Date.now());
  }
} catch (error) {
  // Ignore if the table is not ready yet.
}

// The last network address a person signed in from. It is kept for staff to
// read in an emergency. It does not block sign-ups.
if (!userColumns.some((column) => column.name === 'last_ip')) {
  db.exec("ALTER TABLE users ADD COLUMN last_ip TEXT NOT NULL DEFAULT ''");
}

// Daily total of shards a Co-Creator has given to other members. Resets each UTC day.
if (!userColumns.some((column) => column.name === 'cocreator_given_today')) {
  db.exec('ALTER TABLE users ADD COLUMN cocreator_given_today INTEGER NOT NULL DEFAULT 0');
}
if (!userColumns.some((column) => column.name === 'cocreator_given_date')) {
  db.exec("ALTER TABLE users ADD COLUMN cocreator_given_date TEXT NOT NULL DEFAULT ''");
}

// A banned or deleted account leaves a block for its email and its name, so
// the same person cannot make a new account. The network address is not
// blocked: many people can share one address.
function blockSignup(kind, value, reason = '') {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return;
  db.prepare(
    'INSERT INTO signup_blocks (kind, value, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, value) DO NOTHING'
  ).run(kind, clean, reason, Date.now());
}

function blockAccount(user, reason = '') {
  if (!user) return;
  blockSignup('email', user.email, reason);
  blockSignup('username', user.username, reason);
}

// Returns the first block that matches one of the [kind, value] pairs.
function signupBlock(pairs) {
  const find = db.prepare('SELECT kind, value, reason FROM signup_blocks WHERE kind = ? AND value = ?');
  for (const [kind, value] of pairs) {
    const clean = String(value || '').trim().toLowerCase();
    if (!clean) continue;
    const row = find.get(kind, clean);
    if (row) return row;
  }
  return null;
}

function setLastIp(userId, ip) {
  const clean = String(ip || '').trim().toLowerCase();
  if (!userId || !clean) return;
  db.prepare('UPDATE users SET last_ip = ? WHERE id = ?').run(clean, userId);
}

// Accounts already banned on an older database get their blocks now.
for (const row of db.prepare('SELECT email, username, last_ip FROM users WHERE banned = 1').all()) {
  blockAccount(row, 'banned');
}

// Pictures sent in private chats. An empty string means text only.
const dmColumns = db.prepare('PRAGMA table_info(dm_messages)').all();
if (!dmColumns.some((column) => column.name === 'image')) {
  db.exec("ALTER TABLE dm_messages ADD COLUMN image TEXT NOT NULL DEFAULT ''");
}

const groupMessageColumns = db.prepare('PRAGMA table_info(group_messages)').all();
if (!groupMessageColumns.some((column) => column.name === 'image')) {
  db.exec("ALTER TABLE group_messages ADD COLUMN image TEXT NOT NULL DEFAULT ''");
}

// The portrait file name for a saved character. An empty string means none.
const characterColumns = db.prepare('PRAGMA table_info(characters)').all();
if (!characterColumns.some((column) => column.name === 'portrait')) {
  db.exec("ALTER TABLE characters ADD COLUMN portrait TEXT NOT NULL DEFAULT ''");
}

function rankOf(role) {
  return RANKS[role] ?? -1;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  try {
    const [salt, hash] = String(stored || '').split(':');
    if (!salt || !hash) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    rank: rankOf(user.role),
    shards: user.shards,
    banner: user.banner,
    avatar: user.avatar || '',
    title: user.title || '',
    score: user.score || 0,
    duress: Boolean(user.duress_hash),
    background: user.background || '',
    ring: user.ring || '',
    banned: !!user.banned,
    activityVisible: user.activity_visible === undefined ? true : !!user.activity_visible,
    mutedUntil: user.muted_until,
    lastDaily: user.last_daily,
    createdAt: user.created_at,
  };
}

const insertUser = db.prepare(`
  INSERT INTO users (email, username, password_hash, role, shards, banner, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const ownBanner = db.prepare(
  'INSERT OR IGNORE INTO owned_banners (user_id, slug, acquired_at) VALUES (?, ?, ?)'
);
// A pack pull can give a banner the player already owns. Then the count goes up.
const addBanner = db.prepare(`
  INSERT INTO owned_banners (user_id, slug, acquired_at, count) VALUES (?, ?, ?, 1)
  ON CONFLICT (user_id, slug) DO UPDATE SET count = count + 1
`);

// This one account holds every banner, the secret cards included.
const COLLECTOR_USERNAME = '✟ {҉G҉A҉R҉Y҉P҉O҉O҉K҉I҉E҉}҉ ✟';

function createUser({ email, username, password, passwordHash, role = 'member', shards = 250, banner = 'nebula-01' }) {
  const now = Date.now();
  const startingBanner = BANNER_BY_SLUG[banner] ? banner : 'nebula-01';
  const result = insertUser.run(
    email.toLowerCase(),
    username,
    passwordHash || hashPassword(password),
    role,
    shards,
    startingBanner,
    now
  );
  const id = Number(result.lastInsertRowid);
  ownBanner.run(id, startingBanner, now);
  if (username === COLLECTOR_USERNAME) {
    for (const item of BANNERS) ownBanner.run(id, item.slug, now);
  }
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function migrateBanners() {
  const users = db.prepare('SELECT id, banner FROM users').all();
  const setBanner = db.prepare('UPDATE users SET banner = ? WHERE id = ?');
  const now = Date.now();
  for (const user of users) {
    if (BANNER_BY_SLUG[user.banner]) continue;
    const mapped = LEGACY_BANNER_MAP[user.banner] || 'nebula-01';
    setBanner.run(mapped, user.id);
    ownBanner.run(user.id, mapped, now);
  }

  // Drop ownership rows for banners that no longer exist in the catalogue.
  const rows = db.prepare('SELECT user_id, slug FROM owned_banners').all();
  const remove = db.prepare('DELETE FROM owned_banners WHERE user_id = ? AND slug = ?');
  for (const row of rows) {
    if (!BANNER_BY_SLUG[row.slug]) remove.run(row.user_id, row.slug);
  }
}

// Sign-up requests. The Creator accepts one, then the account is made.
function createSignupRequest({ email, username, passwordHash, ip = '' }) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO signup_requests (email, username, password_hash, ip, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(email.toLowerCase(), username, passwordHash, ip, now);
  return db.prepare('SELECT * FROM signup_requests WHERE email = ?').get(email.toLowerCase());
}

function listSignupRequests() {
  return db.prepare('SELECT * FROM signup_requests ORDER BY created_at ASC').all();
}

function signupRequest(id) {
  return db.prepare('SELECT * FROM signup_requests WHERE id = ?').get(id);
}

function deleteSignupRequest(id) {
  db.prepare('DELETE FROM signup_requests WHERE id = ?').run(id);
}

// Give the Creator banner to every Creator account. It runs at boot, after a
// new first account, and after a role change.
function grantCreatorBanners() {
  const rows = db.prepare("SELECT id FROM users WHERE role IN ('creator', 'cocreator')").all();
  const now = Date.now();
  for (const row of rows) ownBanner.run(row.id, CREATOR_BANNER.slug, now);
}

// It runs at boot, so a new pack or a new secret card joins the collection too.
function grantCollectorBanners() {
  const rows = db.prepare('SELECT id FROM users WHERE username = ?').all(COLLECTOR_USERNAME);
  const now = Date.now();
  for (const row of rows) {
    for (const banner of BANNERS) ownBanner.run(row.id, banner.slug, now);
  }
}

// No demo accounts. The first person to register becomes the Creator.
function seed() {
  migrateBanners();
  grantCreatorBanners();
  grantCollectorBanners();
}

seed();

module.exports = {
  db,
  dataDir,
  PACKS,
  BANNERS,
  BANNER_BY_SLUG,
  PACK_BY_SLUG,
  SECRETS_PACK,
  RARITIES,
  RARITY_ORDER,
  packPublic,
  RANKS,
  rankOf,
  hashPassword,
  verifyPassword,
  publicUser,
  createUser,
  hashPassword,
  createSignupRequest,
  listSignupRequests,
  signupRequest,
  deleteSignupRequest,
  addBanner,
  grantCreatorBanners,
  blockSignup,
  blockAccount,
  signupBlock,
  setLastIp,
};
