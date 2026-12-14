// Levels, XP, health and mana (pure functions). Numbers: docs/03-game-design.md §5.

/** XP needed to go from level L to L+1 (0 at the top level). */
export function xpToNext(level, cfg) {
  const x = cfg.xp;
  if (level >= x.maxLevel) return 0;
  return x.step * Math.round((x.base * Math.pow(level, x.exponent)) / x.step);
}

/** Total XP needed to reach level L. */
export function xpToReach(level, cfg) {
  let total = 0;
  for (let l = 1; l < level; l++) total += xpToNext(l, cfg);
  return total;
}

/** Level for a total XP: { level, into (XP inside this level), need (XP for the next; 0 at the top) }. */
export function levelFor(xp, cfg) {
  let level = 1, rest = Math.max(0, Math.floor(xp || 0));
  while (level < cfg.xp.maxLevel && rest >= xpToNext(level, cfg)) { rest -= xpToNext(level, cfg); level++; }
  return { level, into: level >= cfg.xp.maxLevel ? 0 : rest, need: xpToNext(level, cfg) };
}

export function maxHp(level, cfg) {
  const h = cfg.hp;
  return Math.min(h.max, h.base + Math.floor((level - 1) / h.everyLevels));
}

export function maxMana(level, cfg) {
  const m = cfg.mana;
  if (level < 2) return 0;
  return Math.min(m.max, m.base + m.perLevel * (level - 2));
}

/**
 * XP for one event. ctx: { myLevel, victimLevel, damage }. Integer, 0 allowed.
 * Player kills pay more when the victim is above me: × clamp(1 + 0.1 × (victim − me), 0.5, 2).
 */
export function xpFor(event, ctx, cfg) {
  const a = cfg.xp.award;
  switch (event) {
    case "monster": return a.monster;
    case "lootMonster": return a.lootMonster;
    case "npc": return a.npc;
    case "orb": return a.orb;
    case "playerWound": return Math.round(a.playerWound * (ctx?.damage ?? 1));
    case "playerKill": {
      const d = (ctx?.victimLevel ?? 1) - (ctx?.myLevel ?? 1);
      return Math.round(a.playerKill * Math.max(0.5, Math.min(2, 1 + 0.1 * d)));
    }
    default: return 0;
  }
}

/** Health a player loses from a player hit: half of his own max (rounded up) × shot damage, at least 1. */
export function pvpDamage(victimMaxHp, shotDamage) {
  return Math.max(1, Math.round(Math.ceil(victimMaxHp / 2) * shotDamage));
}

/** What a level-up gives, for the banner. */
export function unlocksAt(level, cfg) {
  return Object.entries(cfg.spells).filter(([, s]) => s.level === level).map(([id]) => id);
}
