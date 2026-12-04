(function (root) {
  const FORMAT = 'boardgame-manager-zip-backup';
  const VERSION = 2;
  const MiB = 1024 * 1024;
  const LIMITS = Object.freeze({
    zip: 200 * MiB,
    image: 2 * MiB,
    images: 150 * MiB,
    gamesJson: 16 * MiB,
    manifest: 4 * MiB,
    expanded: 170 * MiB,
    games: 10000,
    genres: 1000,
    entries: 10003,
    ratio: 1000
  });
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < table.length; i++) {
      let value = i;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      table[i] = value >>> 0;
    }
    return table;
  })();

  function fail(message) { throw new Error(message); }
  function jsonBytes(value, limit, message) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    if (bytes.length > limit) fail(message);
    return bytes;
  }
  function joinBytes(chunks, length) {
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== length) fail('ZIP内のデータサイズが一致しません。');
    return result;
  }
  function updateCrc(crc, bytes) {
    let value = crc;
    for (let i = 0; i < bytes.length; i++) value = CRC_TABLE[(value ^ bytes[i]) & 255] ^ (value >>> 8);
    return value >>> 0;
  }
  function digestHex(bytes) {
    if (!root.crypto?.subtle) return Promise.resolve(undefined);
    return root.crypto.subtle.digest('SHA-256', bytes).then(hash =>
      Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''));
  }
  function isHash(value) { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }
  function isSafeArchivePath(name) {
    if (typeof name !== 'string' || name.includes('\\') || name.startsWith('/') ||
        name.includes(':') || /[\u0000-\u001f\u007f]/.test(name) ||
        name.split('/').some(part => part === '..' || part === '.')) return false;
    return name === 'manifest.json' || name === 'games.json' || name === 'images/' ||
      /^images\/[0-9]{6}\.(jpg|webp)$/.test(name);
  }
  function validateManifest(manifest, entries) {
    if (!manifest || manifest.format !== FORMAT || ![1, VERSION].includes(manifest.version) ||
        typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) ||
        !manifest.counts || !Array.isArray(manifest.photos) || !manifest.gamesFile) {
      fail('ZIPの形式またはバージョンが対応していません。');
    }
    const { counts } = manifest;
    for (const [key, max] of [['games', LIMITS.games], ['genres', LIMITS.genres], ['photos', LIMITS.games], ['files', LIMITS.entries]]) {
      if (!Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > max) {
        fail('ZIPの件数情報が不正です。');
      }
    }
    if (counts.photos !== manifest.photos.length || counts.files !== entries.length ||
        counts.files !== counts.photos + 3 || !entries.some(entry => entry.name === 'images/')) {
      fail('ZIPのファイル数とmanifestの件数が一致しません。');
    }
    const byName = new Map(entries.map(entry => [entry.name, entry]));
    const gamesFile = manifest.gamesFile;
    if (gamesFile.name !== 'games.json' || !Number.isSafeInteger(gamesFile.size) ||
        gamesFile.size < 2 || gamesFile.size > LIMITS.gamesJson ||
        (gamesFile.sha256 !== undefined && !isHash(gamesFile.sha256))) {
      fail('games.jsonのサイズまたはチェックサムが不正です。');
    }
    const gamesEntry = byName.get('games.json');
    if (!gamesEntry || gamesEntry.uncompressedSize !== gamesFile.size) {
      fail('games.jsonの件数またはサイズが一致しません。');
    }
    let photoBytes = 0;
    const gameIds = new Set();
    const fileNames = new Set();
    for (const photo of manifest.photos) {
      if (!photo || typeof photo.gameId !== 'string' || !photo.gameId || photo.gameId.length > 100 ||
          typeof photo.gameTitle !== 'string' || !photo.gameTitle || photo.gameTitle.length > 100 ||
          !/^images\/[0-9]{6}\.(jpg|webp)$/.test(photo.fileName) ||
          !['image/jpeg', 'image/webp'].includes(photo.mimeType) ||
          (photo.mimeType === 'image/jpeg' && !photo.fileName.endsWith('.jpg')) ||
          (photo.mimeType === 'image/webp' && !photo.fileName.endsWith('.webp')) ||
          !Number.isSafeInteger(photo.size) || photo.size < 1 || photo.size > LIMITS.image ||
          (photo.sha256 !== undefined && !isHash(photo.sha256)) ||
          gameIds.has(photo.gameId) || fileNames.has(photo.fileName)) {
        fail('ZIP内の写真対応情報が不正です。');
      }
      gameIds.add(photo.gameId);
      fileNames.add(photo.fileName);
      photoBytes += photo.size;
      const imageEntry = byName.get(photo.fileName);
      if (!imageEntry || imageEntry.uncompressedSize !== photo.size) {
        fail('写真ファイルの件数またはサイズが一致しません。');
      }
    }
    if (photoBytes > LIMITS.images) fail('ZIP内の写真合計が150MBを超えています。');
    const expectedNames = new Set(['manifest.json', 'games.json', 'images/', ...fileNames]);
    if (expectedNames.size !== entries.length || entries.some(entry => !expectedNames.has(entry.name))) {
      fail('ZIPに未参照または不足しているファイルがあります。');
    }
    return { photoBytes, photoIds: gameIds, photosByName: new Map(manifest.photos.map(photo => [photo.fileName, photo])) };
  }
  function readU16(view, offset) { return view.getUint16(offset, true); }
  function readU32(view, offset) { return view.getUint32(offset, true); }

  async function inspectZip(file) {
    if (!file || typeof file.slice !== 'function' || !Number.isSafeInteger(file.size) ||
        file.size < 22 || file.size > LIMITS.zip) {
      fail('ZIPファイルは0〜200MBの範囲で選択してください。');
    }
    const tailStart = Math.max(0, file.size - 65557);
    const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
    const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let endOffset = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (readU32(tailView, i) === 0x06054b50 &&
          i + 22 + readU16(tailView, i + 20) === tail.length) {
        endOffset = i;
        break;
      }
    }
    if (endOffset < 0) fail('ZIPの終端情報が見つからないか、ファイルが破損しています。');
    const endView = tailView;
    const disk = readU16(endView, endOffset + 4);
    const centralDisk = readU16(endView, endOffset + 6);
    const diskEntries = readU16(endView, endOffset + 8);
    const entryCount = readU16(endView, endOffset + 10);
    const centralSize = readU32(endView, endOffset + 12);
    const centralOffset = readU32(endView, endOffset + 16);
    const endAbsolute = tailStart + endOffset;
    if (disk || centralDisk || diskEntries !== entryCount || entryCount < 3 ||
        entryCount > LIMITS.entries || entryCount === 0xffff ||
        centralSize === 0xffffffff || centralOffset === 0xffffffff ||
        centralSize > 4 * MiB || centralOffset + centralSize !== endAbsolute) {
      fail('分割ZIP・ZIP64・過大な目録には対応していません。');
    }
    const central = new Uint8Array(await file.slice(centralOffset, centralOffset + centralSize).arrayBuffer());
    const view = new DataView(central.buffer, central.byteOffset, central.byteLength);
    const entries = [];
    const names = new Set();
    const localOffsets = new Set();
    let offset = 0;
    let expanded = 0;
    let imageBytes = 0;
    for (let index = 0; index < entryCount; index++) {
      if (offset + 46 > central.length || readU32(view, offset) !== 0x02014b50) {
        fail('ZIPの目録が破損しています。');
      }
      const madeBy = readU16(view, offset + 4) >>> 8;
      const flags = readU16(view, offset + 8);
      const compression = readU16(view, offset + 10);
      const crc = readU32(view, offset + 16);
      const compressedSize = readU32(view, offset + 20);
      const uncompressedSize = readU32(view, offset + 24);
      const nameLength = readU16(view, offset + 28);
      const extraLength = readU16(view, offset + 30);
      const commentLength = readU16(view, offset + 32);
      const startDisk = readU16(view, offset + 34);
      const externalAttributes = readU32(view, offset + 38);
      const localOffset = readU32(view, offset + 42);
      const end = offset + 46 + nameLength + extraLength + commentLength;
      if (end > central.length || !nameLength || startDisk !== 0 ||
          (flags & 0x41) !== 0 || (compression !== 0 && compression !== 8) ||
          compressedSize === 0xffffffff || uncompressedSize === 0xffffffff ||
          localOffset === 0xffffffff || localOffset >= centralOffset ||
          localOffsets.has(localOffset)) {
        fail('ZIPに未対応または不正なエントリーがあります。');
      }
      for (let i = offset + 46; i < offset + 46 + nameLength; i++) {
        if (central[i] > 0x7f) fail('ZIP内のパス名はASCII文字のみ使用できます。');
      }
      const name = new TextDecoder('ascii').decode(central.subarray(offset + 46, offset + 46 + nameLength));
      if (!isSafeArchivePath(name) || names.has(name)) fail('ZIP内に危険なパスまたは重複ファイルがあります。');
      const extraStart = offset + 46 + nameLength;
      let extraOffset = extraStart;
      while (extraOffset < extraStart + extraLength) {
        if (extraOffset + 4 > extraStart + extraLength) fail('ZIPの拡張情報が破損しています。');
        const tag = readU16(view, extraOffset);
        const length = readU16(view, extraOffset + 2);
        if (extraOffset + 4 + length > extraStart + extraLength || tag === 0x0001) {
          fail('ZIP64または不正な拡張情報には対応していません。');
        }
        extraOffset += 4 + length;
      }
      const unixMode = madeBy === 3 ? externalAttributes >>> 16 : 0;
      const fileType = unixMode & 0xf000;
      if (fileType === 0xa000 || (fileType && fileType !== (name.endsWith('/') ? 0x4000 : 0x8000))) {
        fail('ZIP内のリンクまたは特殊ファイルは読み込めません。');
      }
      const directory = name.endsWith('/');
      const limit = name === 'manifest.json' ? LIMITS.manifest :
        name === 'games.json' ? LIMITS.gamesJson : directory ? 0 : LIMITS.image;
      if (uncompressedSize > limit || (directory && (compressedSize || uncompressedSize)) ||
          (!directory && !uncompressedSize) ||
          (uncompressedSize > 0 && (!compressedSize || uncompressedSize / compressedSize > LIMITS.ratio))) {
        fail('ZIP内にサイズ超過または異常な圧縮率のファイルがあります。');
      }
      expanded += uncompressedSize;
      if (name.startsWith('images/') && !directory) imageBytes += uncompressedSize;
      if (expanded > LIMITS.expanded || imageBytes > LIMITS.images) {
        fail('ZIP展開後の合計サイズが上限を超えています。');
      }
      entries.push({ name, compression, crc, compressedSize, uncompressedSize, localOffset });
      names.add(name);
      localOffsets.add(localOffset);
      offset = end;
    }
    if (offset !== central.length || !names.has('manifest.json') || !names.has('games.json') ||
        !names.has('images/')) {
      fail('ZIPに必須ファイルがないか、目録に余分なデータがあります。');
    }
    return entries;
  }
  function decodeJson(bytes, label) {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { fail(`${label}を読み取れません。JSONが破損しています。`); }
  }
  async function defaultImageDecoder(blob) {
    if (typeof root.createImageBitmap === 'function') {
      const bitmap = await root.createImageBitmap(blob);
      try { return { width: bitmap.width, height: bitmap.height }; }
      finally { bitmap.close?.(); }
    }
    if (typeof root.Image !== 'function' || !root.URL?.createObjectURL) {
      fail('このブラウザーでは画像の安全性を検証できません。');
    }
    const url = root.URL.createObjectURL(blob);
    try {
      return await new Promise((resolve, reject) => {
        const image = new root.Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error('画像を開けません。'));
        image.src = url;
      });
    } finally { root.URL.revokeObjectURL(url); }
  }
  async function validateImageBlob(blob, mimeType, decode = defaultImageDecoder) {
    if (!(blob instanceof Blob) || !blob.size || blob.size > LIMITS.image ||
        !['image/jpeg', 'image/webp'].includes(mimeType)) {
      fail('写真は2MB以下のJPEGまたはWebPにしてください。');
    }
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (mimeType === 'image/jpeg') {
      const tail = new Uint8Array(await blob.slice(-2).arrayBuffer());
      if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff ||
          tail.length !== 2 || tail[0] !== 0xff || tail[1] !== 0xd9) {
        fail('JPEGの実データが破損しているか、MIME形式と一致しません。');
      }
    } else {
      const riffSize = head.length >= 12 ? new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true) : -1;
      if (head.length < 12 || String.fromCharCode(...head.subarray(0, 4)) !== 'RIFF' ||
          String.fromCharCode(...head.subarray(8, 12)) !== 'WEBP' || riffSize + 8 !== blob.size) {
        fail('WebPの実データが破損しているか、MIME形式と一致しません。');
      }
    }
    let dimensions;
    try { dimensions = await decode(blob); }
    catch { fail('ZIP内の画像をブラウザーでデコードできません。'); }
    if (!dimensions || !Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
        dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 8192 || dimensions.height > 8192 ||
        dimensions.width * dimensions.height > 16_000_000) {
      fail('ZIP内の画像サイズが大きすぎるか、不正です。');
    }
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
  async function storageEstimate(photoBytes) {
    if (!photoBytes) return;
    const estimate = await root.navigator?.storage?.estimate?.();
    if (!estimate || !Number.isFinite(estimate.quota) || !Number.isFinite(estimate.usage)) return;
    const reserve = Math.max(4 * MiB, Math.min(20 * MiB, photoBytes * 0.1));
    if (estimate.quota - estimate.usage < photoBytes + reserve) {
      fail('端末の空き容量が不足しています。ZIP復元用の一時保存に必要な空き容量を確保してから再試行してください。');
    }
  }
  async function scanZip(file, entries, options) {
    const byName = new Map(entries.map(entry => [entry.name, entry]));
    const seen = new Set();
    const decoder = options.decodeImage || defaultImageDecoder;
    let totalActual = 0;
    let manifest = null;
    let manifestInfo = null;
    let quotaPromise = null;
    let gamesChunks = [];
    let gamesLength = 0;
    let gamesBytes = null;
    let callbackError = null;
    let stageChain = Promise.resolve();
    const unzipper = new options.fflate.Unzip();
    unzipper.register(options.fflate.UnzipInflate);
    unzipper.onfile = fileEntry => {
      if (!fileEntry || !byName.has(fileEntry.name) || seen.has(fileEntry.name)) {
        fail('ZIPの実ファイルと目録が一致しません。');
      }
      if (seen.size === 0 && fileEntry.name !== 'manifest.json') {
        fail('manifest.jsonを先頭に含むZIPを選択してください。');
      }
      const expected = byName.get(fileEntry.name);
      if (fileEntry.compression !== expected.compression ||
          (fileEntry.size !== undefined && fileEntry.size !== expected.compressedSize) ||
          (fileEntry.originalSize !== undefined && fileEntry.originalSize !== expected.uncompressedSize)) {
        fail('ZIPの宣言サイズが目録と一致しません。');
      }
      seen.add(fileEntry.name);
      let actual = 0;
      let crc = 0xffffffff;
      let chunks = [];
      fileEntry.ondata = (error, bytes, final) => {
        if (error) { callbackError = error; return; }
        if (bytes?.length) {
          actual += bytes.length;
          totalActual += bytes.length;
          if (actual > expected.uncompressedSize || totalActual > LIMITS.expanded) {
            callbackError = new Error('ZIPの実際の展開サイズが上限を超えました。');
            return;
          }
          crc = updateCrc(crc, bytes);
          if (fileEntry.name === 'manifest.json') chunks.push(bytes.slice());
          else if (fileEntry.name === 'games.json') {
            gamesLength += bytes.length;
            if (gamesLength > LIMITS.gamesJson) {
              callbackError = new Error('games.jsonが16MBを超えています。');
              return;
            }
            gamesChunks.push(bytes.slice());
          } else if (!fileEntry.name.endsWith('/')) {
            chunks.push(bytes.slice());
          }
        }
        if (!final) return;
        if (actual !== expected.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== expected.crc) {
          callbackError = new Error('ZIP内のファイルが破損しているか、宣言サイズと一致しません。');
          return;
        }
        if (fileEntry.name === 'manifest.json') {
          try {
            const bytes = joinBytes(chunks, actual);
            manifest = decodeJson(bytes, 'manifest.json');
            manifestInfo = validateManifest(manifest, entries);
            quotaPromise = Promise.resolve().then(() =>
              (options.ensureCapacity || storageEstimate)(manifestInfo.photoBytes));
          } catch (caught) { callbackError = caught; }
        } else if (fileEntry.name === 'games.json') {
          gamesBytes = joinBytes(gamesChunks, gamesLength);
          gamesChunks = [];
        } else if (!fileEntry.name.endsWith('/')) {
          const photo = manifestInfo?.photosByName.get(fileEntry.name);
          if (!photo) {
            callbackError = new Error('manifest.jsonにない写真ファイルが含まれています。');
            return;
          }
          const blob = new Blob(chunks, { type: photo.mimeType });
          chunks = [];
          stageChain = stageChain.then(async () => {
            if (quotaPromise) await quotaPromise;
            await validateImageBlob(blob, photo.mimeType, decoder);
            const hash = await digestHex(await blob.arrayBuffer());
            if (photo.sha256 && hash !== photo.sha256) fail('写真のSHA-256チェックサムが一致しません。');
            await options.stageImage(photo.fileName, {
              gameId: photo.gameId,
              gameTitle: photo.gameTitle,
              blob
            });
          });
        }
      };
      fileEntry.start();
    };
    const reader = file.stream?.().getReader();
    try {
      if (reader) {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          for (let offset = 0; offset < part.value.length; offset += 4096) {
            const chunk = part.value.subarray(offset, Math.min(offset + 4096, part.value.length));
            unzipper.push(chunk);
            if (callbackError) throw callbackError;
            if (quotaPromise) await quotaPromise;
            await stageChain;
          }
        }
      } else {
        for (let offset = 0; offset < file.size; offset += 4096) {
          const chunk = new Uint8Array(await file.slice(offset, offset + 4096).arrayBuffer());
          unzipper.push(chunk);
          if (callbackError) throw callbackError;
          if (quotaPromise) await quotaPromise;
          await stageChain;
        }
      }
      unzipper.push(new Uint8Array(), true);
      if (callbackError) throw callbackError;
      if (quotaPromise) await quotaPromise;
      await stageChain;
    } catch (error) {
      for (const entry of seen) {
        try { byName.get(entry)?.terminate?.(); } catch {}
      }
      throw error;
    } finally { reader?.releaseLock?.(); }
    if (seen.size !== entries.length || !manifest || !gamesBytes || !manifestInfo) {
      fail('ZIPのファイルが不足しているか、完全に読み込めませんでした。');
    }
    if (manifest.gamesFile.size !== gamesBytes.length) fail('games.jsonのサイズが一致しません。');
    const gamesHash = await digestHex(gamesBytes);
    if (manifest.gamesFile.sha256 && gamesHash !== manifest.gamesFile.sha256) {
      fail('games.jsonのSHA-256チェックサムが一致しません。');
    }
    const data = decodeJson(gamesBytes, 'games.json');
    if (!data || !Array.isArray(data.games) || !Array.isArray(data.genres) ||
        data.games.length !== manifest.counts.games || data.genres.length !== manifest.counts.genres ||
        data.games.length > LIMITS.games || data.genres.length > LIMITS.genres) {
      fail('games.jsonとmanifestの件数が一致しません。');
    }
    const gameMap = new Map();
    for (const game of data.games) {
      if (!game || typeof game.id !== 'string' || !game.id || gameMap.has(game.id)) {
        fail('ゲームIDが空または重複しています。');
      }
      gameMap.set(game.id, game);
    }
    for (const photo of manifest.photos) {
      if (gameMap.get(photo.gameId)?.title !== photo.gameTitle) {
        fail('写真の対応先ゲームが存在しないか、ゲーム名が一致しません。');
      }
    }
    if (typeof options.validateData === 'function') {
      await options.validateData(data, manifest);
    }
    return { data, manifest, entries: entries.length };
  }

  class BoardZipBackup {
    constructor(fflate) {
      this.fflate = fflate || root.fflate;
      if (!this.fflate?.Zip || !this.fflate?.Unzip) fail('ZIPライブラリを読み込めません。');
    }
    async create(snapshot, options = {}) {
      const { games, genres, images } = snapshot || {};
      if (!Array.isArray(games) || !Array.isArray(genres) || !Array.isArray(images) ||
          games.length > LIMITS.games || genres.length > LIMITS.genres) {
        fail('保存データの件数がZIPバックアップの上限を超えています。');
      }
      const gamesById = new Map();
      const archiveGames = games.map(game => ({
        ...game,
        gameType: game?.gameType === undefined ? 'base' : game.gameType
      }));
      for (const game of archiveGames) {
        if (!game || typeof game.id !== 'string' || !game.id || gamesById.has(game.id)) {
          fail('ゲームIDが空または重複しています。');
        }
        if (!['base', 'expansion'].includes(game.gameType)) fail('ゲーム種類が不正です。');
        gamesById.set(game.id, game);
      }
      for (const game of archiveGames) {
        if (game.gameType === 'base') {
          if ('baseGameId' in game || ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
            .some(key => key in game)) fail('基本ゲームに拡張用の紐づけ情報が含まれています。');
          continue;
        }
        const base = gamesById.get(game.baseGameId);
        if (typeof game.baseGameId !== 'string' || game.baseGameId === game.id ||
            !['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
              .every(key => typeof game[key] === 'boolean') ||
            !base || base.gameType !== 'base' ||
            (game.inheritPlayers && (game.minPlayers !== base.minPlayers || game.maxPlayers !== base.maxPlayers)) ||
            (game.inheritRecommendedPlayers &&
              JSON.stringify([...(game.recommendedPlayers ?? [])].sort()) !==
              JSON.stringify([...(base.recommendedPlayers ?? [])].sort())) ||
            (game.inheritMinutes && game.minutes !== base.minutes) ||
            (game.inheritGenres &&
              JSON.stringify([...(game.genreIds ?? [])].sort()) !==
              JSON.stringify([...(base.genreIds ?? [])].sort())) ||
            (game.recommendedPlayers ?? []).some(value =>
              value < game.minPlayers || value > game.maxPlayers)) {
          fail(`拡張「${game.title}」の紐づけ先または引き継ぎ情報が不正です。`);
        }
      }
      if (images.length > games.length) fail('1ゲームに複数の写真が保存されています。');
      const photos = [];
      let imageBytes = 0;
      const seenGameIds = new Set();
      for (let index = 0; index < images.length; index++) {
        const image = images[index];
        const game = gamesById.get(image?.gameId);
        if (!game || image.gameTitle !== game.title || seenGameIds.has(image.gameId) ||
            !image.blob || !Number.isSafeInteger(image.blob.size) || image.blob.size > LIMITS.image ||
            !['image/jpeg', 'image/webp'].includes(image.blob.type)) {
          fail('ゲーム情報と写真の対応または写真形式が不正です。');
        }
        await validateImageBlob(image.blob, image.blob.type, options.decodeImage || defaultImageDecoder);
        imageBytes += image.blob.size;
        if (imageBytes > LIMITS.images) fail('写真の合計が150MBを超えています。');
        const fileName = `images/${String(index + 1).padStart(6, '0')}.${image.blob.type === 'image/jpeg' ? 'jpg' : 'webp'}`;
        const hash = await digestHex(await image.blob.arrayBuffer());
        photos.push({
          gameId: image.gameId,
          gameTitle: game.title,
          fileName,
          mimeType: image.blob.type,
          size: image.blob.size,
          ...(hash ? { sha256: hash } : {})
        });
      }
      const gamesBytes = jsonBytes({ games: archiveGames, genres }, LIMITS.gamesJson, 'games.jsonが16MBを超えています。');
      const gamesHash = await digestHex(gamesBytes);
      const manifest = {
        format: FORMAT,
        version: VERSION,
        createdAt: new Date().toISOString(),
        counts: { games: games.length, genres: genres.length, photos: photos.length, files: photos.length + 3 },
        gamesFile: { name: 'games.json', size: gamesBytes.length, ...(gamesHash ? { sha256: gamesHash } : {}) },
        photos
      };
      const manifestBytes = jsonBytes(manifest, LIMITS.manifest, 'manifest.jsonが4MBを超えています。');
      const output = [];
      let outputSize = 0;
      let outputError = null;
      const zip = new this.fflate.Zip((error, chunk) => {
        if (error) { outputError = error; return; }
        if (chunk?.length) {
          outputSize += chunk.length;
          if (outputSize > LIMITS.zip) {
            outputError = new Error('作成したZIPが200MBを超えています。');
            return;
          }
          output.push(chunk);
        }
      });
      const addBytes = (name, bytes, compress) => {
        const stream = compress ?
          new this.fflate.ZipDeflate(name, { level: 1 }) :
          new this.fflate.ZipPassThrough(name);
        zip.add(stream);
        for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
          stream.push(bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length)),
            offset + 64 * 1024 >= bytes.length);
        }
        if (!bytes.length) stream.push(new Uint8Array(), true);
      };
      try {
        addBytes('manifest.json', manifestBytes, true);
        addBytes('games.json', gamesBytes, true);
        const directory = new this.fflate.ZipPassThrough('images/');
        zip.add(directory);
        directory.push(new Uint8Array(), true);
        for (let index = 0; index < images.length; index++) {
          const stream = new this.fflate.ZipPassThrough(photos[index].fileName);
          zip.add(stream);
          await readBlobChunks(images[index].blob, async chunk => {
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
      if (!outputSize || outputSize > LIMITS.zip) fail('ZIPを作成できませんでした。');
      const blob = new Blob(output, { type: 'application/zip' });
      if (blob.size !== outputSize) fail('ZIPの出力サイズが一致しません。');
      return {
        blob,
        fileName: `boardgame-manager-backup-${manifest.createdAt.replace(/[:.]/g, '-')}.zip`,
        manifest
      };
    }
    async restore(file, options) {
      if (!options?.stageImage) fail('ZIPの一時保存先が設定されていません。');
      const entries = await inspectZip(file);
      return scanZip(file, entries, {
        ...options,
        fflate: this.fflate
      });
    }
    async inspect(file, options = {}) {
      const entries = await inspectZip(file);
      return scanZip(file, entries, {
        ...options,
        stageImage: async () => {},
        fflate: this.fflate
      });
    }
  }

  const api = { BoardZipBackup, LIMITS, FORMAT, VERSION, inspectZip, validateImageBlob };
  BoardZipBackup.validateImageBlob = validateImageBlob;
  root.BoardZipBackup = BoardZipBackup;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
