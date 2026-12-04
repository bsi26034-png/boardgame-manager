// Browser-native persistence. No runtime dependencies.
globalThis.BoardStorage = class BoardStorage {
  static get initialGenres() {
    return ['拡大再生産', 'セットコレクション', 'タイル配置', 'ドラフト', 'デッキ構築',
      'ワーカープレイスメント', '陣取り', '協力', '推理', '正体隠匿', 'トリックテイキング',
      'エンジンビルド', 'ダイス', 'パーティー', 'アブストラクト']
      .map((name, index) => ({ id: `builtin-${String(index + 1).padStart(2, '0')}`, name, isCustom: false }));
  }
  constructor(validate) {
    this.validate = validate;
    this.databaseExisted = false;
  }
  genreName(value) {
    if (typeof value !== 'string' || /[<>\p{Cc}\p{Cf}]/u.test(value)) {
      throw new Error('ジャンル名に使用できない文字が含まれています。');
    }
    const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
    if (!name || name.length > 50) throw new Error('ジャンル名は1〜50文字で入力してください。');
    return name;
  }
  validateGenres(genres) {
    if (!Array.isArray(genres)) throw new Error('ジャンル一覧の形式が不正です。');
    const ids = new Set();
    const names = new Set();
    const initial = BoardStorage.initialGenres;
    for (const genre of genres) {
      if (!genre || typeof genre.id !== 'string' || !genre.id.trim() || genre.id.length > 100 ||
          /[\p{Cc}\p{Cf}]/u.test(genre.id) || typeof genre.isCustom !== 'boolean') {
        throw new Error('ジャンルの形式が不正です。');
      }
      const name = this.genreName(genre.name);
      const key = name.toLocaleLowerCase();
      if (ids.has(genre.id) || names.has(key)) throw new Error('同じジャンル名またはIDが既に存在します。');
      const builtin = initial.find(item => item.id === genre.id);
      if (builtin ? genre.isCustom || genre.name !== builtin.name : !genre.isCustom) {
        throw new Error('初期ジャンルは変更・削除できません。');
      }
      ids.add(genre.id);
      names.add(key);
    }
    if (initial.some(genre => !ids.has(genre.id))) throw new Error('初期ジャンルが不足しています。');
    return genres;
  }
  validateRelations(games, genres, options = {}) {
    this.validateGenres(genres);
    const ids = new Set(genres.map(genre => genre.id));
    const gamesById = new Map();
    for (const game of games) {
      if (!game || typeof game.id !== 'string' || !game.id.trim() || gamesById.has(game.id)) {
        throw new Error('ゲームIDが空または重複しています。');
      }
      gamesById.set(game.id, game);
      const selected = 'genreIds' in game ? game.genreIds : [];
      if (!Array.isArray(selected) || new Set(selected).size !== selected.length ||
          !Array.from(selected).every(id => typeof id === 'string' && ids.has(id))) {
        throw new Error('ゲームのジャンルIDが不正か、ジャンル一覧に存在しません。');
      }
      const type = game.gameType ?? 'base';
      if (options.requireExplicitTypes && game.gameType !== 'base' && game.gameType !== 'expansion') {
        throw new Error('バックアップのゲーム種類が指定されていません。');
      }
      if (type !== 'base' && type !== 'expansion') throw new Error('ゲーム種類が不正です。');
      if (type === 'base') {
        if ('baseGameId' in game || ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
          .some(key => key in game)) {
          throw new Error('基本ゲームに拡張用の紐づけ情報が含まれています。');
        }
        continue;
      }
      if (typeof game.baseGameId !== 'string' || !game.baseGameId ||
          game.baseGameId === game.id ||
          !['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
            .every(key => typeof game[key] === 'boolean')) {
        throw new Error('拡張セットの紐づけ先または引き継ぎ設定が不正です。');
      }
    }
    for (const game of games) {
      if ((game.gameType ?? 'base') !== 'expansion') continue;
      const base = gamesById.get(game.baseGameId);
      if (!base || base.id === game.id || (base.gameType ?? 'base') !== 'base') {
        throw new Error(`拡張「${game.title}」の紐づけ先は登録済みの基本ゲームにしてください。`);
      }
      const sameValues = (a, b) => JSON.stringify([...(a ?? [])].sort()) ===
        JSON.stringify([...(b ?? [])].sort());
      if ((game.inheritPlayers && (game.minPlayers !== base.minPlayers || game.maxPlayers !== base.maxPlayers)) ||
          (game.inheritRecommendedPlayers && !sameValues(game.recommendedPlayers, base.recommendedPlayers)) ||
          (game.inheritMinutes && game.minutes !== base.minutes) ||
          (game.inheritGenres && !sameValues(game.genreIds, base.genreIds))) {
        throw new Error(`拡張「${game.title}」の引き継ぎ情報が基本ゲームと一致しません。`);
      }
    }
  }
  sameGenres(a, b) {
    const ordered = items => [...items].sort((x, y) => x.id.localeCompare(y.id));
    return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
  }
  normalize(items) {
    const validated = this.validate(JSON.stringify(items));
    return items.map((game, index) => ({ ...game,
      recommendedPlayers: validated[index].recommendedPlayers, genreIds: game.genreIds ?? [],
      favorite: game.favorite ?? false, gameType: game.gameType ?? 'base', sortOrder: index }));
  }
  async open() {
    let databaseExisted = true;
    this.db = await new Promise((resolve, reject) => {
      let blocked = false;
      const request = indexedDB.open('boardgame-manager', 5);
      request.onupgradeneeded = event => {
        databaseExisted = event.oldVersion > 0;
        const db = request.result;
        if (event.oldVersion < 1) {
          db.createObjectStore('games', { keyPath: 'id' });
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (event.oldVersion < 2) {
          const genres = db.createObjectStore('genres', { keyPath: 'id' });
          BoardStorage.initialGenres.forEach(genre => genres.add(genre));
        }
        if (event.oldVersion < 3) db.createObjectStore('images', { keyPath: 'gameId' });
        if (event.oldVersion < 4) {
          db.createObjectStore('zipStaging', { keyPath: 'id' }).createIndex('byJob', 'jobId');
        }
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('他のタブを閉じて再読み込みしてください。'));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        this.databaseExisted = databaseExisted;
        db.onversionchange = () => { db.close(); this.onfailure?.(); };
        db.onclose = () => this.onfailure?.();
        resolve(db);
      };
    });
    // Check and copy in the same transaction, including concurrent startup tabs.
    await this.transaction(['games', 'meta', 'genres'], 'readwrite', tx => {
      const meta = tx.objectStore('meta');
      const request = meta.get('initialized');
      request.onsuccess = () => {
        try {
          if (request.result) {
            // This is the legacy localStorage migration marker, independent of the DB schema version.
            if (request.result.version !== 1) tx.abort();
            return;
          }
          const saved = this.normalize(this.validate(localStorage.getItem('boardgame-manager-v1')));
          const store = tx.objectStore('games');
          const count = store.count();
          count.onsuccess = () => {
            if (count.result !== 0) { tx.abort(); return; }
            const genreRequest = tx.objectStore('genres').getAll();
            genreRequest.onsuccess = () => {
              try {
                this.validateRelations(saved, genreRequest.result);
                saved.forEach(game => store.add(game));
                meta.add({ key: 'initialized', version: 1, migratedAt: new Date().toISOString() });
                this.bumpRevision(tx);
              } catch { tx.abort(); }
            };
          };
        } catch { tx.abort(); }
      };
    });
    return this.read();
  }
  transaction(stores, mode, work) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(stores, mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存処理を中止しました。'));
      tx.onerror = () => {}; // Abort determines the final outcome.
      try { work(tx); } catch (error) { tx.abort(); }
    });
  }
  bumpRevision(tx) {
    const meta = tx.objectStore('meta');
    const request = meta.get('dataRevision');
    request.onsuccess = () => {
      const current = request.result?.value ?? 0;
      if (!Number.isSafeInteger(current) || current < 0 || current === Number.MAX_SAFE_INTEGER) {
        tx.abort();
        return;
      }
      meta.put({ key: 'dataRevision', value: current + 1 });
    };
  }
  async snapshot() {
    let items;
    let genres;
    await this.transaction(['games', 'genres'], 'readonly', tx => {
      const request = tx.objectStore('games').getAll();
      request.onsuccess = () => { items = request.result; };
      const genreRequest = tx.objectStore('genres').getAll();
      genreRequest.onsuccess = () => { genres = genreRequest.result; };
    });
    this.validate(JSON.stringify(items));
    this.validateRelations(items, genres);
    return { games: items.sort((a, b) => a.sortOrder - b.sortOrder), genres };
  }
  async read() {
    return (await this.snapshot()).games;
  }
  async readGenres() {
    return (await this.snapshot()).genres;
  }
  async readImages() {
    let images;
    await this.transaction(['images'], 'readonly', tx => {
      const request = tx.objectStore('images').getAll();
      request.onsuccess = () => { images = request.result; };
    });
    return images;
  }
  async diagnosticSnapshot() {
    let games;
    let images;
    await this.transaction(['games', 'images'], 'readonly', tx => {
      const gamesRequest = tx.objectStore('games').getAll();
      gamesRequest.onsuccess = () => { games = gamesRequest.result; };
      const imagesRequest = tx.objectStore('images').getAll();
      imagesRequest.onsuccess = () => { images = imagesRequest.result; };
    });
    return { games, images };
  }
  async zipSnapshot() {
    let games;
    let genres;
    let images;
    let revision;
    await this.transaction(['games', 'genres', 'images', 'meta'], 'readonly', tx => {
      const gamesRequest = tx.objectStore('games').getAll();
      gamesRequest.onsuccess = () => { games = gamesRequest.result; };
      const genresRequest = tx.objectStore('genres').getAll();
      genresRequest.onsuccess = () => { genres = genresRequest.result; };
      const imagesRequest = tx.objectStore('images').getAll();
      imagesRequest.onsuccess = () => { images = imagesRequest.result; };
      const revisionRequest = tx.objectStore('meta').get('dataRevision');
      revisionRequest.onsuccess = () => { revision = revisionRequest.result?.value ?? 0; };
    });
    this.validate(JSON.stringify(games));
    const normalized = this.normalize(games);
    this.validateRelations(normalized, genres);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('保存データの変更番号が不正です。');
    return {
      games: normalized.sort((a, b) => a.sortOrder - b.sortOrder),
      genres,
      images,
      revision
    };
  }
  async stageZipImage(jobId, fileName, image) {
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(jobId) || !/^images\/[0-9]{6}\.(jpg|webp)$/.test(fileName) ||
        !this.validImage(image)) {
      throw new Error('ZIP内の写真を一時保存できませんでした。');
    }
    const record = {
      id: `${jobId}:${fileName}`,
      jobId,
      fileName,
      gameId: image.gameId,
      gameTitle: image.gameTitle,
      blob: image.blob,
      createdAt: Date.now()
    };
    await this.transaction(['zipStaging'], 'readwrite', tx => tx.objectStore('zipStaging').add(record));
  }
  async cleanupZipStaging(jobId) {
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(jobId)) throw new Error('一時データの識別子が不正です。');
    await this.transaction(['zipStaging'], 'readwrite', tx => {
      const request = tx.objectStore('zipStaging').index('byJob').openCursor(jobId);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
    });
  }
  async cleanupExpiredZipStaging() {
    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000;
    await this.transaction(['zipStaging'], 'readwrite', tx => {
      const request = tx.objectStore('zipStaging').openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!Number.isFinite(cursor.value.createdAt) || cursor.value.createdAt < expiredBefore) cursor.delete();
        cursor.continue();
      };
    });
  }
  async replaceFromZip(data, jobId, expectedRevision) {
    if (!data || !Array.isArray(data.games) || !Array.isArray(data.genres) ||
        !Number.isInteger(data.photoCount) || data.photoCount < 0 ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('ZIP復元データの形式が不正です。');
    }
    if (data.requireExplicitTypes) {
      this.validateRelations(data.games, data.genres, { requireExplicitTypes: true });
    }
    const normalized = this.normalize(data.games);
    this.validateRelations(normalized, data.genres, {
      requireExplicitTypes: data.requireExplicitTypes === true
    });
    const gamesById = new Map(normalized.map(game => [game.id, game]));
    const restoredImages = [];
    let failure;
    await this.transaction(['games', 'genres', 'images', 'meta', 'zipStaging'], 'readwrite', tx => {
      const meta = tx.objectStore('meta');
      const revisionRequest = meta.get('dataRevision');
      revisionRequest.onsuccess = () => {
        const revision = revisionRequest.result?.value ?? 0;
        if (revision !== expectedRevision) {
          failure = new Error('別のタブでゲーム・ジャンル・写真が変更されています。最新の件数を確認してください。');
          failure.code = 'ZIP_STALE';
          tx.abort();
          return;
        }
        const stagingIndex = tx.objectStore('zipStaging').index('byJob');
        const countRequest = stagingIndex.count(jobId);
        countRequest.onsuccess = () => {
          if (countRequest.result !== data.photoCount) {
            failure = new Error('一時保存した写真の数が一致しません。');
            tx.abort();
            return;
          }
          const gameStore = tx.objectStore('games');
          const genreStore = tx.objectStore('genres');
          const imageStore = tx.objectStore('images');
          gameStore.clear();
          genreStore.clear();
          imageStore.clear();
          normalized.forEach(game => gameStore.add(game));
          data.genres.forEach(genre => genreStore.add(genre));
          meta.put({ key: 'dataRevision', value: revision + 1 });
          let copied = 0;
          const cursorRequest = stagingIndex.openCursor(jobId);
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) {
              if (copied !== data.photoCount) {
                failure = new Error('一時保存した写真をすべて復元できませんでした。');
                tx.abort();
              }
              return;
            }
            const staged = cursor.value;
            const game = gamesById.get(staged.gameId);
            if (!game || game.title !== staged.gameTitle ||
                !this.validImage({ gameId: staged.gameId, gameTitle: staged.gameTitle, blob: staged.blob })) {
              failure = new Error('ZIP内の写真とゲーム情報が一致しません。');
              tx.abort();
              return;
            }
            const image = { gameId: staged.gameId, gameTitle: staged.gameTitle, blob: staged.blob };
            imageStore.add(image);
            restoredImages.push(image);
            cursor.delete();
            copied++;
            cursor.continue();
          };
        };
      };
    }).catch(error => { throw failure ?? error; });
    return { games: normalized, genres: data.genres, images: restoredImages };
  }
  validImage(image) {
    return image && typeof image.gameId === 'string' && image.gameId.length > 0 &&
      typeof image.gameTitle === 'string' && image.gameTitle.length > 0 &&
      image.blob && Number.isFinite(image.blob.size) && image.blob.size > 0 &&
      ['image/jpeg', 'image/webp'].includes(image.blob.type);
  }
  async addGame(game, expected, imageBlob = null) {
    const [normalized] = this.normalize([game]);
    let failure;
    await this.transaction(['games', 'genres', 'images', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('games');
      const request = store.getAll();
      request.onsuccess = () => {
        const current = request.result.sort((a, b) => a.sortOrder - b.sortOrder);
        if (JSON.stringify(current) !== JSON.stringify(expected) || current.some(item => item.id === game.id)) {
          tx.abort();
          return;
        }
        const genreRequest = tx.objectStore('genres').getAll();
        genreRequest.onsuccess = () => {
          try {
            const nextGames = [...current, normalized];
            this.validate(JSON.stringify(nextGames));
            this.validateRelations(nextGames, genreRequest.result);
            normalized.sortOrder = 0;
            current.forEach((item, index) => store.put({ ...item, sortOrder: index + 1 }));
            store.add(normalized);
            if (imageBlob !== null) {
              const image = { gameId: normalized.id, gameTitle: normalized.title, blob: imageBlob };
              if (!this.validImage(image)) throw new Error('Invalid image');
              tx.objectStore('images').put(image);
            }
            this.bumpRevision(tx);
          } catch (error) { failure = error; tx.abort(); }
        };
      };
    }).catch(error => { throw failure ?? error; });
    return normalized;
  }
  async replace(items, expected, replacementGenres, expectedGenres, options = {}) {
    if (replacementGenres !== undefined && options.requireExplicitTypes) {
      this.validateRelations(items, replacementGenres, options);
    }
    const normalized = this.normalize(items);
    if (replacementGenres !== undefined) {
      this.validateRelations(normalized, replacementGenres, options);
    }
    await this.transaction(['games', 'genres', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('games');
      const request = store.getAll();
      request.onsuccess = () => {
        const current = request.result.sort((a, b) => a.sortOrder - b.sortOrder);
        if (expected && JSON.stringify(current) !== JSON.stringify(expected)) {
          tx.abort();
          return;
        }
        const genreStore = tx.objectStore('genres');
        const genreRequest = genreStore.getAll();
        genreRequest.onsuccess = () => {
          try {
            if (expectedGenres && !this.sameGenres(genreRequest.result, expectedGenres)) {
              throw new Error('別のタブでジャンルが変更されています。');
            }
            this.validateRelations(normalized, replacementGenres ?? genreRequest.result, options);
            store.clear();
            normalized.forEach(game => store.add(game));
            if (replacementGenres !== undefined) {
              genreStore.clear();
              replacementGenres.forEach(genre => genreStore.add(genre));
            }
            this.bumpRevision(tx);
          } catch { tx.abort(); }
        };
      };
    });
    return normalized;
  }
  async update(game, expected, imageChange) {
    const [validated] = this.validate(JSON.stringify([game]));
    let updated;
    let updatedGames;
    let failure;
    await this.transaction(['games', 'genres', 'images', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('games');
      const request = store.getAll();
      request.onsuccess = () => {
        const currentGames = request.result;
        const current = currentGames.find(item => item.id === game.id);
        // Never recreate a deleted record or overwrite another tab's changes.
        if (!current || JSON.stringify(current) !== JSON.stringify(expected)) {
          tx.abort();
          return;
        }
        const children = currentGames.filter(item =>
          (item.gameType ?? 'base') === 'expansion' && item.baseGameId === current.id);
        const gameType = validated.gameType ?? current.gameType ?? 'base';
        if (gameType !== 'base' && children.length) {
          failure = new Error(`この基本ゲームには拡張が紐づいているため種類を変更できません。先に拡張の紐づけを変更してください: ${children.map(item => `「${item.title}」`).join('、')}`);
          tx.abort();
          return;
        }
        updated = { ...current, title: validated.title, minPlayers: validated.minPlayers,
          maxPlayers: validated.maxPlayers, recommendedPlayers: [...validated.recommendedPlayers],
          genreIds: [...(validated.genreIds ?? [])], minutes: validated.minutes,
          status: validated.status, notes: validated.notes, gameType };
        if (gameType === 'expansion') {
          updated.baseGameId = validated.baseGameId;
          updated.inheritPlayers = validated.inheritPlayers;
          updated.inheritRecommendedPlayers = validated.inheritRecommendedPlayers;
          updated.inheritMinutes = validated.inheritMinutes;
          updated.inheritGenres = validated.inheritGenres;
        } else {
          delete updated.baseGameId;
          delete updated.inheritPlayers;
          delete updated.inheritRecommendedPlayers;
          delete updated.inheritMinutes;
          delete updated.inheritGenres;
        }
        const nextGames = currentGames.map(item => item.id === updated.id ? updated : item);
        if (gameType === 'expansion') {
          const base = nextGames.find(item => item.id === updated.baseGameId);
          if (base) {
            if (updated.inheritPlayers) {
              updated.minPlayers = base.minPlayers;
              updated.maxPlayers = base.maxPlayers;
            }
            if (updated.inheritRecommendedPlayers) {
              updated.recommendedPlayers = [...(base.recommendedPlayers ?? [])];
            }
            if (updated.inheritMinutes) updated.minutes = base.minutes;
            if (updated.inheritGenres) updated.genreIds = [...(base.genreIds ?? [])];
          }
        }
        const affectedChildren = gameType === 'base' ? nextGames.filter(item =>
          (item.gameType ?? 'base') === 'expansion' && item.baseGameId === updated.id) : [];
        for (const child of affectedChildren) {
          if (child.inheritPlayers) {
            child.minPlayers = updated.minPlayers;
            child.maxPlayers = updated.maxPlayers;
          }
          if (child.inheritRecommendedPlayers) {
            child.recommendedPlayers = [...(updated.recommendedPlayers ?? [])];
          }
          if (child.inheritMinutes) child.minutes = updated.minutes;
          if (child.inheritGenres) child.genreIds = [...(updated.genreIds ?? [])];
        }
        const genreRequest = tx.objectStore('genres').getAll();
        genreRequest.onsuccess = () => {
          try {
            const invalidChildren = affectedChildren.filter(child =>
              (child.recommendedPlayers ?? []).some(value =>
                value < child.minPlayers || value > child.maxPlayers));
            if (invalidChildren.length) {
              failure = new Error(`基本ゲームの変更により、おすすめ人数が対応人数の範囲外になる拡張があります。先に対象の拡張を修正してください: ${invalidChildren.map(item => `「${item.title}」`).join('、')}`);
              tx.abort();
              return;
            }
            this.validate(JSON.stringify(nextGames));
            this.validateRelations(nextGames, genreRequest.result);
            updatedGames = nextGames.sort((a, b) => a.sortOrder - b.sortOrder);
            store.put(updated);
            affectedChildren.forEach(child => store.put(child));
            this.bumpRevision(tx);
            const imageStore = tx.objectStore('images');
            const imageRequest = imageStore.get(game.id);
            imageRequest.onsuccess = () => {
              if (imageChange === null) imageStore.delete(game.id);
              else if (imageChange !== undefined) {
                const image = { gameId: game.id, gameTitle: updated.title, blob: imageChange };
                if (!this.validImage(image)) { tx.abort(); return; }
                imageStore.put(image);
              } else if (imageRequest.result && imageRequest.result.gameTitle !== updated.title) {
                imageStore.put({ ...imageRequest.result, gameTitle: updated.title });
              }
            };
          } catch (error) { failure = error; tx.abort(); }
        };
      };
    }).catch(error => { throw failure ?? error; });
    return { game: updated, games: updatedGames };
  }
  async deleteGame(game, expected) {
    let failure;
    await this.transaction(['games', 'images', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('games');
      const request = store.getAll();
      request.onsuccess = () => {
        const current = request.result.find(item => item.id === game.id);
        if (!current || JSON.stringify(current) !== JSON.stringify(expected)) {
          tx.abort();
          return;
        }
        const children = request.result.filter(item =>
          (item.gameType ?? 'base') === 'expansion' && item.baseGameId === game.id);
        if (children.length) {
          failure = new Error(`拡張が紐づいているため削除できません。先に拡張の紐づけを変更してください: ${children.map(item => `「${item.title}」`).join('、')}`);
          tx.abort();
          return;
        }
        store.delete(game.id);
        tx.objectStore('images').delete(game.id);
        this.bumpRevision(tx);
      };
    }).catch(error => { throw failure ?? error; });
  }
  async updateFavorite(id, favorite, expected) {
    if (typeof favorite !== 'boolean') throw new Error('Invalid favorite');
    let updated;
    await this.transaction(['games', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('games');
      const request = store.get(id);
      request.onsuccess = () => {
        // Preserve every other field and reject stale or deleted records.
        if (!request.result || JSON.stringify(request.result) !== JSON.stringify(expected)) {
          tx.abort();
          return;
        }
        updated = { ...request.result, favorite };
        store.put(updated);
        this.bumpRevision(tx);
      };
    });
    return updated;
  }
  async changeGenre(action, id, name, expected) {
    if (action !== 'delete') name = this.genreName(name);
    let result;
    let failure;
    await this.transaction(['games', 'genres', 'meta'], 'readwrite', tx => {
      const store = tx.objectStore('genres');
      const request = store.getAll();
      request.onsuccess = () => {
        const gamesRequest = tx.objectStore('games').getAll();
        gamesRequest.onsuccess = () => {
          try {
            const current = request.result;
            this.validateRelations(gamesRequest.result, current);
            const original = current.find(genre => genre.id === id);
            if (action !== 'add') {
              if (!original) throw new Error('ジャンルが見つかりません。再読み込みしてください。');
              if (!original.isCustom) throw new Error('初期ジャンルは変更・削除できません。');
              if (expected && JSON.stringify(original) !== JSON.stringify(expected)) {
                throw new Error('別のタブでジャンルが変更されています。再読み込みしてください。');
              }
            }
            if (action === 'delete') {
              if (gamesRequest.result.some(game => (game.genreIds ?? []).includes(id))) {
                throw new Error('使用中のジャンルは削除できません。先にゲームのジャンルを変更してください。');
              }
              result = current.filter(genre => genre.id !== id);
              store.delete(id);
              this.bumpRevision(tx);
            } else {
              const genre = action === 'add' ? { id: `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                name, isCustom: true } : { ...original, name };
              result = action === 'add' ? [...current, genre] : current.map(item => item.id === id ? genre : item);
              this.validateGenres(result);
              if (action === 'add') store.add(genre);
              else store.put(genre);
              this.bumpRevision(tx);
            }
          } catch (error) { failure = error; tx.abort(); }
        };
      };
    }).catch(error => { throw failure ?? error; });
    return result;
  }
  addGenre(name) { return this.changeGenre('add', null, name); }
  renameGenre(id, name, expected) { return this.changeGenre('rename', id, name, expected); }
  deleteGenre(id, expected) { return this.changeGenre('delete', id, undefined, expected); }
};
