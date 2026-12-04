(function (root) {
  function gameTypeOf(game) {
    return game?.gameType ?? 'base';
  }

  function extensionsFor(games, baseGameId) {
    return games.filter(game => gameTypeOf(game) === 'expansion' && game.baseGameId === baseGameId);
  }

  function baseGameFor(games, game) {
    return gameTypeOf(game) === 'expansion' ?
      games.find(item => item.id === game.baseGameId) ?? null : null;
  }

  function filterGames(games, criteria) {
    const query = criteria.query.trim().toLocaleLowerCase();
    const genreIds = new Set(criteria.genreIds);
    const gamesById = new Map(games.map(game => [game.id, game]));

    return games.filter(game => {
      const isExpansion = gameTypeOf(game) === 'expansion';
      const base = isExpansion ? gamesById.get(game.baseGameId) : null;
      const statusMatches = criteria.status === 'all' || game.status === criteria.status &&
        (criteria.status !== 'owned' || !isExpansion || base?.status === 'owned');
      return (!isExpansion || criteria.includeExpansions !== false) && statusMatches &&
        (!criteria.favoritesOnly || game.favorite === true) &&
        `${game.title} ${game.notes}`.toLocaleLowerCase().includes(query) &&
        (criteria.playerCount === null || (criteria.playerMode === 'recommended' ?
          (game.recommendedPlayers ?? []).includes(criteria.playerCount) :
          game.minPlayers <= criteria.playerCount && criteria.playerCount <= game.maxPlayers)) &&
        (criteria.minutesLimit === null || game.minutes <= criteria.minutesLimit) &&
        (!criteria.minutesCategory || criteria.minutesCategory === 'all' ||
          (criteria.minutesCategory === 'light' && game.minutes < 30) ||
          (criteria.minutesCategory === 'medium' && game.minutes >= 30 && game.minutes <= 60) ||
          (criteria.minutesCategory === 'heavy' && game.minutes > 60)) &&
        (genreIds.size === 0 || (game.genreIds ?? []).some(id => genreIds.has(id)));
    });
  }

  function sortGamesByName(games) {
    return [...games].sort((a, b) => a.title.localeCompare(b.title, 'ja', { sensitivity: 'base' }));
  }

  function favoriteGames(games) {
    return games.filter(game => game.favorite === true);
  }

  function baseGames(games) {
    return games.filter(game => gameTypeOf(game) === 'base');
  }

  function countGameTypes(games) {
    return games.reduce((counts, game) => {
      counts[gameTypeOf(game) === 'expansion' ? 'expansion' : 'base']++;
      return counts;
    }, { base: 0, expansion: 0 });
  }

  const api = Object.freeze({
    gameTypeOf,
    extensionsFor,
    baseGameFor,
    filterGames,
    sortGamesByName,
    favoriteGames,
    baseGames,
    countGameTypes
  });
  root.BoardGameCatalog = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
