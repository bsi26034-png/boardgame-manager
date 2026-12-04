(function (root) {
  const FORMAT = 'boardgame-manager-public-release';
  const DATA_FORMAT = 'boardgame-manager-public-catalog';
  const VERSION = 1;
  const MiB = 1024 * 1024;
  const LIMITS = Object.freeze({
    games: 10000,
    genres: 1000,
    photos: 300,
    image: 2 * MiB,
    images: 150 * MiB,
    gamesJson: 16 * MiB,
    currentJson: 1024 * 1024,
    expanded: 170 * MiB,
    zip: 200 * MiB
  });

  function fail(message) { throw new Error(message); }

  function jsonBytes(value, limit, label) {
    const bytes = new TextEncoder().encode(JSON.stringify(value, null, 2));
    if (bytes.length > limit) fail(`${label}のサイズが上限を超えています。`);
    return bytes;
  }

  function hex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function readBlobChunks(blob, callback) {
    if (typeof blob.stream === 'function') {
      const reader = blob.stream().getReader();
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          if (part.value?.length) await callback(part.value);
        }
      } finally { reader.releaseLock?.(); }
      return;
    }
    const chunkSize = 64 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      await callback(new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer()));
    }
  }

  function uuid(crypto) {
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    if (typeof crypto?.getRandomValues !== 'function') fail('安全な公開リリースIDを作成できません。');
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const value = hex(bytes);
    return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
  }

  class BoardGamePublicExport {
    constructor(fflate, options = {}) {
      this.fflate = fflate || root.fflate;
      this.catalog = options.catalog || root.BoardGameCatalog;
      this.validateRelations = options.validateRelations;
      this.validateImageBlob = options.validateImageBlob || root.BoardZipBackup?.validateImageBlob;
      this.crypto = options.crypto || root.crypto;
      if (!this.fflate?.Zip || !this.fflate?.ZipDeflate || !this.fflate?.ZipPassThrough) {
        fail('ZIPライブラリを読み込めません。');
      }
      if (!this.catalog?.countGameTypes || !this.validateRelations || !this.validateImageBlob) {
        fail('公開データの検証機能を読み込めません。');
      }
    }

    async prepare(snapshot) {
      const { games, genres, images, revision } = snapshot || {};
      if (!Array.isArray(games) || !Array.isArray(genres) || !Array.isArray(images) ||
          !Number.isSafeInteger(revision) || revision < 0 ||
          games.length > LIMITS.games || genres.length > LIMITS.genres) {
        fail('公開用スナップショットの件数または形式が不正です。');
      }
      this.validateRelations(games, genres);

      const publicGenres = genres.map(genre => ({ id: genre.id, name: genre.name }));
      const publicGames = games.map(game => {
        const gameType = this.catalog.gameTypeOf(game);
        const result = {
          id: game.id,
          title: game.title,
          gameType,
          minPlayers: game.minPlayers,
          maxPlayers: game.maxPlayers,
          recommendedPlayers: [...(game.recommendedPlayers ?? [])],
          minutes: game.minutes,
          genreIds: [...(game.genreIds ?? [])],
          status: game.status,
          favorite: game.favorite === true,
          notes: game.notes ?? '',
          sortOrder: game.sortOrder,
          photo: null
        };
        if (gameType === 'expansion') {
          result.baseGameId = game.baseGameId;
          result.inheritPlayers = game.inheritPlayers;
          result.inheritRecommendedPlayers = game.inheritRecommendedPlayers;
          result.inheritMinutes = game.inheritMinutes;
          result.inheritGenres = game.inheritGenres;
        }
        return result;
      });
      const gamesById = new Map(games.map(game => [game.id, game]));
      const photosByGameId = new Map();
      for (const image of images) {
        const game = gamesById.get(image?.gameId);
        if (!game) continue;
        if (photosByGameId.has(game.id)) fail(`「${game.title}」に複数の写真があります。`);
        if (image.gameTitle !== game.title) fail(`「${game.title}」の写真名がゲーム情報と一致しません。`);
        const blob = image.blob;
        if (!(blob instanceof Blob) || !Number.isSafeInteger(blob.size) || blob.size < 1 ||
            blob.size > LIMITS.image || !['image/jpeg', 'image/webp'].includes(blob.type)) {
          fail(`「${game.title}」の写真は2MB以下のJPEGまたはWebPにしてください。`);
        }
        photosByGameId.set(game.id, { gameId: game.id, title: game.title, blob });
      }

      if (photosByGameId.size > LIMITS.photos) {
        fail(`公開写真は${LIMITS.photos}枚までです。`);
      }
      const publicPhotos = games
        .filter(game => photosByGameId.has(game.id))
        .map(game => photosByGameId.get(game.id));
      let photoBytes = 0;
      for (const photo of publicPhotos) {
        photoBytes += photo.blob.size;
        if (photoBytes > LIMITS.images) fail('写真の合計が150MBを超えています。');
        await this.validateImageBlob(photo.blob, photo.blob.type);
      }

      const counts = this.catalog.countGameTypes(games);
      const estimatePhotos = publicPhotos.map((photo, index) => ({
        gameId: photo.gameId,
        fileName: `images/${String(index + 1).padStart(6, '0')}-${'0'.repeat(64)}.${photo.blob.type === 'image/jpeg' ? 'jpg' : 'webp'}`,
        mimeType: photo.blob.type,
        size: photo.blob.size,
        sha256: '0'.repeat(64)
      }));
      const photoNameByGameId = new Map(estimatePhotos.map(photo => [photo.gameId, photo.fileName]));
      const estimateGames = publicGames.map(game => ({
        ...game,
        photo: photoNameByGameId.get(game.id) ?? null
      }));
      const estimatedGamesBytes = jsonBytes({
        format: DATA_FORMAT,
        version: VERSION,
        genres: publicGenres,
        games: estimateGames
      }, LIMITS.gamesJson, 'games.json');
      const estimatedCurrentBytes = jsonBytes({
        format: FORMAT,
        version: VERSION,
        releaseId: '00000000-0000-4000-8000-000000000000',
        exportedAt: '2000-01-01T00:00:00.000Z',
        counts: {
          games: games.length,
          baseGames: counts.base,
          expansions: counts.expansion,
          genres: genres.length,
          photos: publicPhotos.length,
          files: publicPhotos.length + 2
        },
        files: {
          games: { name: 'games.json', size: estimatedGamesBytes.length, sha256: '0'.repeat(64) },
          images: 'images/'
        },
        photos: estimatePhotos
      }, LIMITS.currentJson, 'current.json');
      const zipOverhead = 22 + 76 * (publicPhotos.length + 3) +
        estimatePhotos.reduce((total, photo) => total + photo.fileName.length, 0) +
        'current.json'.length + 'games.json'.length + 'images/'.length;
      const estimatedBytes = estimatedGamesBytes.length + estimatedCurrentBytes.length +
        photoBytes + zipOverhead;
      if (estimatedBytes > LIMITS.expanded) fail('公開データの合計が170MBを超えています。');

      return {
        revision,
        games: publicGames,
        genres: publicGenres,
        photos: publicPhotos,
        photoBytes,
        counts: {
          games: games.length,
          baseGames: counts.base,
          expansions: counts.expansion,
          genres: genres.length,
          photos: publicPhotos.length,
          files: publicPhotos.length + 2
        },
        estimatedBytes
      };
    }

    async create(prepared, options = {}) {
      if (!prepared || !Array.isArray(prepared.games) || !Array.isArray(prepared.genres) ||
          !Array.isArray(prepared.photos) || !Number.isSafeInteger(prepared.revision) ||
          !this.crypto?.subtle?.digest) {
        fail('公開用データを作成できません。安全なHTTPS接続で再試行してください。');
      }
      const exportedAt = options.exportedAt || new Date().toISOString();
      if (!Number.isFinite(Date.parse(exportedAt))) fail('書き出し日時が不正です。');
      const releaseId = options.releaseId || uuid(this.crypto);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(releaseId)) {
        fail('公開リリースIDが不正です。');
      }

      const games = prepared.games.map(game => ({ ...game, photo: null }));
      const gamesById = new Map(games.map(game => [game.id, game]));
      const photos = [];
      let photoBytes = 0;
      for (let index = 0; index < prepared.photos.length; index++) {
        const photo = prepared.photos[index];
        const game = gamesById.get(photo.gameId);
        if (!game || game.title !== photo.title) fail('写真と公開対象ゲームの対応が不正です。');
        photoBytes += photo.blob.size;
        if (photoBytes > LIMITS.images) fail('写真の合計が150MBを超えています。');
        const bytes = new Uint8Array(await photo.blob.arrayBuffer());
        const hash = hex(new Uint8Array(await this.crypto.subtle.digest('SHA-256', bytes)));
        const extension = photo.blob.type === 'image/jpeg' ? 'jpg' : 'webp';
        const fileName = `images/${String(index + 1).padStart(6, '0')}-${hash}.${extension}`;
        game.photo = fileName;
        photos.push({ gameId: photo.gameId, fileName, mimeType: photo.blob.type,
          size: photo.blob.size, sha256: hash });
      }

      const gamesBytes = jsonBytes({
        format: DATA_FORMAT,
        version: VERSION,
        genres: prepared.genres,
        games
      }, LIMITS.gamesJson, 'games.json');
      const gamesHash = hex(new Uint8Array(await this.crypto.subtle.digest('SHA-256', gamesBytes)));
      const current = {
        format: FORMAT,
        version: VERSION,
        releaseId,
        exportedAt,
        counts: { ...prepared.counts },
        files: {
          games: { name: 'games.json', size: gamesBytes.length, sha256: gamesHash },
          images: 'images/'
        },
        photos
      };
      const currentBytes = jsonBytes(current, LIMITS.currentJson, 'current.json');
      const expandedBytes = gamesBytes.length + currentBytes.length + photoBytes;
      if (expandedBytes > LIMITS.expanded) fail('公開データの合計が170MBを超えています。');

      const output = [];
      let outputSize = 0;
      let outputError = null;
      const zip = new this.fflate.Zip((error, chunk) => {
        if (error) { outputError = error; return; }
        if (chunk?.length) {
          outputSize += chunk.length;
          if (outputSize > LIMITS.zip) {
            outputError = new Error('公開用ZIPが200MBを超えています。');
            return;
          }
          output.push(chunk);
        }
      });
      const addBytes = (name, bytes) => {
        const stream = new this.fflate.ZipDeflate(name, { level: 1 });
        zip.add(stream);
        for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
          stream.push(bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length)),
            offset + 64 * 1024 >= bytes.length);
        }
        if (!bytes.length) stream.push(new Uint8Array(), true);
      };
      try {
        addBytes('current.json', currentBytes);
        addBytes('games.json', gamesBytes);
        const directory = new this.fflate.ZipPassThrough('images/');
        zip.add(directory);
        directory.push(new Uint8Array(), true);
        for (let index = 0; index < prepared.photos.length; index++) {
          const stream = new this.fflate.ZipPassThrough(photos[index].fileName);
          zip.add(stream);
          await readBlobChunks(prepared.photos[index].blob, async chunk => {
            stream.push(chunk);
            await Promise.resolve();
            if (outputError) throw outputError;
          });
          stream.push(new Uint8Array(), true);
          if (outputError) throw outputError;
        }
        zip.end();
        if (outputError) throw outputError;
      } catch (error) {
        zip.terminate();
        throw error;
      }
      if (!outputSize || outputSize > LIMITS.zip) fail('公開用ZIPを作成できませんでした。');
      const blob = new Blob(output, { type: 'application/zip' });
      if (blob.size !== outputSize) fail('公開用ZIPの出力サイズが一致しません。');
      return {
        blob,
        fileName: `boardgame-manager-public-data-${exportedAt.replace(/[:.]/g, '-')}-${releaseId.slice(0, 8)}.zip`,
        current,
        games
      };
    }
  }

  BoardGamePublicExport.FORMAT = FORMAT;
  BoardGamePublicExport.DATA_FORMAT = DATA_FORMAT;
  BoardGamePublicExport.VERSION = VERSION;
  BoardGamePublicExport.LIMITS = LIMITS;
  root.BoardGamePublicExport = BoardGamePublicExport;
  if (typeof module !== 'undefined' && module.exports) module.exports = BoardGamePublicExport;
})(globalThis);
