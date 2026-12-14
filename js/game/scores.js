// Leaderboard from the full list of hit events (pure: no Firebase, no DOM).
// Events are replayed in time order, because stolen points depend on what the victim had at that moment.

const ts = h => typeof h.at === "number" ? h.at
  : h.createdAt && h.createdAt.toMillis ? h.createdAt.toMillis()
  : typeof h.createdAt === "number" ? h.createdAt : 0;

export function scoreTable(hits, players, config) {
  const moved = new Map(players.filter(p => p.migratedTo).map(p => [p.id, p.migratedTo]));
  const table = new Map(players.filter(p => !p.migratedTo).map(p => [p.id, { id: p.id, name: p.name, level: p.level || 1, points: 0, kills: 0, deaths: 0 }]));
  const row = (id, name) => {
    id = moved.get(id) || id;
    if (!table.has(id)) table.set(id, { id, name: name || "?", level: 1, points: 0, kills: 0, deaths: 0 });
    return table.get(id);
  };
  const steal = victim => {
    const n = Math.min(config.stealPoints, Math.max(0, victim.points)); // never below 0
    victim.points -= n;
    return n;
  };
  const pots = new Map(), claimed = new Set();
  for (const h of [...hits].sort((a, b) => ts(a) - ts(b))) {
    const kind = h.kind || "player-kill"; // hits from the first versions had no kind: they were kills
    const shooter = row(h.shooterId, h.shooterName);
    if (kind === "monster-death") {        // a monster killed this player and took his points (a loot bag)
      shooter.deaths++;
      const n = steal(shooter);
      if (h.lootId) pots.set(h.lootId, n);
      continue;
    }
    if (kind === "loot") {                  // somebody killed that monster: the first claim gets the bag
      if (h.lootId && pots.has(h.lootId) && !claimed.has(h.lootId)) {
        claimed.add(h.lootId);
        shooter.points += pots.get(h.lootId);
      }
      continue;
    }
    shooter.points += typeof h.points === "number" ? h.points : kind === "player-kill" ? config.points.playerKill : 0;
    if (kind === "player-kill") {
      shooter.kills++;
      if (h.targetId) {
        const victim = row(h.targetId, h.targetName);
        victim.deaths++;
        if (h.steal) shooter.points += steal(victim);
      }
    }
  }
  return [...table.values()];
}
