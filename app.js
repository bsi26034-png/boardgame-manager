const storageKey = 'boardgame-manager-v1';
const viewPreferenceKey = 'boardgame-manager-view';
const APP_VERSION = '2026.12.03-diagnostic.1';
const EXPECTED_SHELL_CACHE = 'boardgame-manager-shell-v2';
const zipBackup = new BoardZipBackup(fflate);
const form = document.querySelector('#game-form');
const search = document.querySelector('#search');
const filter = document.querySelector('#filter');
const playerMode = document.querySelector('#player-mode');
const playerCount = document.querySelector('#player-count');
const minutesMode = document.querySelector('#minutes-mode');
const minutesLimit = document.querySelector('#minutes-limit');
const minutesCategory = document.querySelector('#minutes-category');
const favoritesOnly = document.querySelector('#favorites-only');
const searchGenres = document.querySelector('#search-genres');
const list = document.querySelector('#games');
const resultsArea = document.querySelector('#results-area');
const resultsHeading = document.querySelector('#results-heading');
const screens = ['home', 'search', 'register', 'favorites', 'detail', 'settings']
  .reduce((items, name) => ({ ...items, [name]: document.querySelector(`#${name}-screen`) }), {});
const message = document.querySelector('#message');
const editDialog = document.querySelector('#edit-dialog');
const editForm = document.querySelector('#edit-form');
const editMessage = document.querySelector('#edit-message');
let editingGame = null;
let games = [];
let genres = [];
let loadFailed = false;
let busy = true;
let viewPreferenceNotice = '';
let activeScreen = 'home';
let activeGameId = null;
let detailReturnScreen = 'home';
let settingsReturnScreen = 'home';
let photoRecords = new Map();
let photoUrls = new Map();
let brokenPhotoIds = new Set();
let newPhotoBlob = null;
let newPhotoPreviewUrl = null;
let editPhotoChange;
let editPhotoPreviewUrl = null;
let photoProcessing = false;
let photoLoadNotice = '';
let zipCleanupNotice = '';
let preparedZip = null;
let diagnosticRunning = false;

function readViewPreference() {
  try {
    const saved = localStorage.getItem(viewPreferenceKey);
    if (saved === null || saved === 'cards' || saved === 'list') return saved ?? 'cards';
    viewPreferenceNotice = '保存されている表示設定が不正なため、カード表示に戻しました。';
  } catch {
    viewPreferenceNotice = '表示設定を読み込めませんでした。カード表示で続行します。';
  }
  return 'cards';
}

let viewMode = readViewPreference();
const loadErrorMessage = '保存データを読み込めませんでした。既存データを保護するため、登録・編集・お気に入りの変更・削除・復元を停止しています。他のタブを閉じ、保存データやブラウザーのIndexedDB設定を確認して再読み込みしてください。';

function validGame(game) {
  return game && typeof game.id === 'string' && game.id.trim().length > 0 &&
    typeof game.title === 'string' && game.title.trim().length > 0 && game.title.length <= 100 &&
    typeof game.notes === 'string' && game.notes.length <= 1000 && ['owned', 'wishlist'].includes(game.status) &&
    (!('favorite' in game) || typeof game.favorite === 'boolean') &&
    (!('genreIds' in game) || (Array.isArray(game.genreIds) &&
      new Set(game.genreIds).size === game.genreIds.length &&
      Array.from(game.genreIds).every(id => typeof id === 'string' && id.trim().length > 0))) &&
    validRecommendedPlayers(game) &&
    Number.isInteger(game.minPlayers) && game.minPlayers >= 1 && game.minPlayers <= 100 &&
    Number.isInteger(game.maxPlayers) && game.maxPlayers >= game.minPlayers && game.maxPlayers <= 100 &&
    Number.isInteger(game.minutes) && game.minutes >= 1 && game.minutes <= 10000;
}

function validRecommendedPlayers(game) {
  if (!('recommendedPlayers' in game)) return true;
  const values = game.recommendedPlayers;
  return Array.isArray(values) && new Set(values).size === values.length &&
    Array.from(values).every(value => Number.isInteger(value) &&
      value >= game.minPlayers && value <= game.maxPlayers);
}

function parseSavedGames(raw) {
  const saved = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(saved) || !saved.every(validGame) ||
      new Set(saved.map(game => game.id)).size !== saved.length) throw new Error('Invalid data');
  return saved.map(game => ({ ...game,
    recommendedPlayers: [...(game.recommendedPlayers ?? [])].sort((a, b) => a - b) }));
}

function failStorage() {
  loadFailed = true;
  message.textContent = loadErrorMessage;
  message.setAttribute('role', 'alert');
  for (const control of form.elements) control.disabled = true;
  for (const control of editForm.elements) control.disabled = true;
  document.querySelector('#edit-cancel').disabled = busy;
  for (const id of ['#detail-favorite', '#detail-edit', '#detail-delete']) document.querySelector(id).disabled = true;
  if (editingGame) editMessage.textContent = loadErrorMessage;
  document.querySelector('#restore-backup').disabled = true;
  document.querySelector('#export-backup').disabled = true;
  for (const id of ['#restore-zip', '#export-zip', '#save-zip']) document.querySelector(id).disabled = true;
  document.querySelector('#empty').hidden = true;
  for (const button of list.querySelectorAll('button')) button.disabled = true;
  setGenreControlsBusy();
}
const storage = new BoardStorage(parseSavedGames);
storage.onfailure = failStorage;

function setBusy(value) {
  busy = value;
  for (const control of form.elements) control.disabled = loadFailed || busy;
  for (const control of editForm.elements) control.disabled = loadFailed || busy;
  document.querySelector('#edit-cancel').disabled = busy;
  for (const id of ['#detail-favorite', '#detail-edit', '#detail-delete']) document.querySelector(id).disabled = loadFailed || busy;
  document.querySelector('#restore-backup').disabled = loadFailed || busy;
  document.querySelector('#export-backup').disabled = loadFailed || busy;
  for (const id of ['#restore-zip', '#export-zip', '#save-zip']) {
    document.querySelector(id).disabled = loadFailed || busy;
  }
  for (const id of ['#run-photo-diagnostics', '#inspect-zip', '#inspect-zip-button', '#copy-diagnostic-report']) {
    document.querySelector(id).disabled = busy || diagnosticRunning;
  }
  for (const button of list.querySelectorAll('button')) button.disabled = loadFailed || busy;
  setGenreControlsBusy();
}

function setGenreControlsBusy() {
  for (const control of document.querySelector('#genre-add-form').elements) control.disabled = loadFailed || busy;
  const manager = document.querySelector('#genre-list');
  for (const control of [...manager.querySelectorAll('button'), ...manager.querySelectorAll('input')]) {
    control.disabled = loadFailed || busy || control.genreInUse === true;
  }
}

const diagnosticAppVersion = document.querySelector('#diagnostic-app-version');
const diagnosticReport = document.querySelector('#diagnostic-report');
const diagnosticMessage = document.querySelector('#diagnostic-message');
diagnosticAppVersion.textContent = `アプリのコード版: ${APP_VERSION}`;

function workerCacheVersion(worker) {
  if (!worker || typeof globalThis.MessageChannel !== 'function') {
    return Promise.resolve('取得できません');
  }
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve('応答なし');
    }, 2000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data?.cacheName || '応答形式が不正');
    };
    try {
      worker.postMessage({ type: 'BOARDGAME_GET_VERSION' }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      channel.port1.close();
      resolve('照会に失敗');
    }
  });
}

async function serviceWorkerDiagnostic() {
  const serviceWorker = globalThis.navigator?.serviceWorker;
  let registration = null;
  let registrationError = '';
  try { registration = await serviceWorker?.getRegistration(); }
  catch { registrationError = 'Service Worker登録情報を取得できません'; }
  const controller = serviceWorker?.controller;
  const active = registration?.active;
  const waiting = registration?.waiting;
  const navigatorInfo = globalThis.navigator;
  let standalone = navigatorInfo?.standalone === true ? 'はい' : 'いいえ';
  try {
    if (typeof globalThis.matchMedia === 'function' &&
        globalThis.matchMedia('(display-mode: standalone)').matches) standalone = 'はい';
  } catch { standalone = '取得できません'; }
  let cacheNames = [];
  let cacheError = '';
  try { cacheNames = await globalThis.caches?.keys() ?? []; }
  catch { cacheError = 'Cache Storageを読み取れません'; }
  const shellCaches = cacheNames.filter(name => name.startsWith('boardgame-manager-shell-'));
  const controllerCache = await workerCacheVersion(controller);
  const activeCache = await workerCacheVersion(active);
  return [
    `期待するシェルキャッシュ: ${EXPECTED_SHELL_CACHE}`,
    `Service Worker controller: ${controller?.scriptURL || 'なし'}`,
    `controllerの報告: ${controllerCache}`,
    `active worker: ${active?.scriptURL || 'なし'}`,
    `active workerの報告: ${activeCache}`,
    `active workerの版一致: ${activeCache === EXPECTED_SHELL_CACHE ? 'はい' : 'いいえ（未登録・更新待ち・異なる版の可能性）'}`,
    `waiting worker: ${waiting?.scriptURL || 'なし'}`,
    `アプリ用Cache Storage: ${shellCaches.join(', ') || 'なし'}`,
    `IndexedDB schema version: ${storage.db?.version ?? '取得できません'}`,
    `実行環境: ${navigatorInfo?.userAgent || 'User-Agent取得不可'}`,
    `ホーム画面アプリ表示: ${standalone} / Secure Context: ${globalThis.isSecureContext ? 'はい' : 'いいえ'}`,
    registrationError,
    cacheError
  ].filter(Boolean);
}

function decodeDiagnosticImage(blob) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = URL.createObjectURL(blob); }
    catch (error) { reject(error); return; }
    let image;
    try { image = new globalThis.Image(); }
    catch (error) {
      URL.revokeObjectURL(url);
      reject(error);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => finish(new Error('画像の読み込みがタイムアウトしました。')), 15000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve({ width: image.naturalWidth, height: image.naturalHeight });
    }
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) finish();
      else finish(new Error('画像サイズを取得できません。'));
    };
    image.onerror = () => finish(new Error('画像を読み込めないか、デコードできません。'));
    image.src = url;
  });
}

function appendDiagnosticSection(lines) {
  const section = lines.join('\n');
  diagnosticReport.value = diagnosticReport.value ? `${diagnosticReport.value}\n\n${section}` : section;
}

document.querySelector('#run-photo-diagnostics').addEventListener('click', async () => {
  if (busy || diagnosticRunning) return;
  diagnosticRunning = true;
  setBusy(busy);
  diagnosticReport.value = '';
  diagnosticMessage.textContent = 'IndexedDBの写真と表示を読み取り専用で確認しています…';
  try {
    const { games: savedGames, images } = await storage.diagnosticSnapshot();
    const lines = [
      `ボドゲ管理 診断 / アプリコード版 ${APP_VERSION}`,
      `診断日時: ${new Date().toISOString()}`,
      '確認方法: IndexedDBは読み取り専用。診断情報は外部送信していません。',
      `ゲーム件数: ${savedGames.length}`,
      `imagesストア保存件数: ${images.length}`,
      ...(await serviceWorkerDiagnostic())
    ];
    for (let index = 0; index < images.length; index++) {
      const record = images[index];
      const game = savedGames.find(item => item.id === record?.gameId);
      const blob = record?.blob;
      const idMatches = !!game;
      const nameMatches = !!game && record.gameTitle === game.title;
      let decoding = '未確認';
      let dimensions = '';
      if (!(blob instanceof Blob)) {
        decoding = '失敗: Blobではありません';
      } else if (blob.size > 25 * 1024 * 1024) {
        decoding = '未実施: 診断時の安全上限25MBを超えています';
      } else {
        try {
          const result = await decodeDiagnosticImage(blob);
          decoding = '成功';
          dimensions = ` / ${result.width}x${result.height}px`;
        } catch (error) {
          decoding = `失敗: ${error.message}`;
        }
      }
      lines.push(
        `写真${index + 1}: gameId=${record?.gameId ?? '(なし)'}`,
        `  保存名=${record?.gameTitle ?? '(なし)'} / ゲーム名=${game?.title ?? '(ID該当なし)'}`,
        `  ID一致=${idMatches ? 'はい' : 'いいえ'} / 名前一致=${nameMatches ? 'はい' : 'いいえ'}`,
        `  MIME=${blob?.type ?? '(Blobなし)'} / サイズ=${blob?.size ?? '(不明)'} bytes`,
        `  URL生成・画像読み込み・デコード=${decoding}${dimensions}`
      );
    }
    appendDiagnosticSection(lines);
    diagnosticMessage.textContent = '保存写真の確認が完了しました。結果はこの端末内だけに表示しています。';
  } catch (error) {
    appendDiagnosticSection([
      `ボドゲ管理 診断 / アプリコード版 ${APP_VERSION}`,
      `IndexedDB診断に失敗: ${error.message || '読み取りエラー'}`
    ]);
    diagnosticMessage.textContent = '診断に失敗しました。既存データは変更していません。';
  } finally {
    diagnosticRunning = false;
    setBusy(busy);
  }
});

document.querySelector('#inspect-zip-button').addEventListener('click', async () => {
  if (busy || diagnosticRunning) return;
  const fileInput = document.querySelector('#inspect-zip');
  const file = fileInput.files?.[0];
  if (!file) {
    diagnosticMessage.textContent = '検査するZIPファイルを選択してください。';
    return;
  }
  diagnosticRunning = true;
  setBusy(busy);
  diagnosticMessage.textContent = 'ZIPを展開・検証しています。既存データは変更しません…';
  try {
    const inspected = await zipBackup.inspect(file);
    const lines = [
      `ZIP検査: ${file.name} / ${file.size} bytes`,
      '処理方法: 復元・IndexedDBへの書き込みなし。ZIPと画像を端末内で検証しました。',
      `ゲーム件数: ${inspected.data.games.length}`,
      `ジャンル件数: ${inspected.data.genres.length}`,
      `写真件数: ${inspected.manifest.photos.length}`
    ];
    for (const [index, photo] of inspected.manifest.photos.entries()) {
      lines.push(
        `ZIP写真${index + 1}: ゲーム名=${photo.gameTitle} / gameId=${photo.gameId}`,
        `  ファイル=${photo.fileName} / MIME=${photo.mimeType} / サイズ=${photo.size} bytes`
      );
    }
    appendDiagnosticSection(lines);
    diagnosticMessage.textContent = 'ZIP検査が完了しました。復元や保存データの変更は行っていません。';
  } catch (error) {
    appendDiagnosticSection([`ZIP検査失敗: ${error.message || 'ZIPを読み取れませんでした'}`]);
    diagnosticMessage.textContent = 'ZIP検査に失敗しました。保存データは変更していません。';
  } finally {
    fileInput.value = '';
    diagnosticRunning = false;
    setBusy(busy);
  }
});

document.querySelector('#copy-diagnostic-report').addEventListener('click', async () => {
  if (!diagnosticReport.value) {
    diagnosticMessage.textContent = 'コピーする診断結果がありません。';
    return;
  }
  try {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) throw new Error('Clipboard API is unavailable');
    await clipboard.writeText(diagnosticReport.value);
    diagnosticMessage.textContent = '診断結果をクリップボードにコピーしました。外部送信はしていません。';
  } catch {
    diagnosticReport.focus();
    diagnosticReport.select();
    try {
      if (document.execCommand('copy')) {
        diagnosticMessage.textContent = '診断結果をクリップボードにコピーしました。外部送信はしていません。';
      } else {
        diagnosticMessage.textContent = 'コピーできませんでした。結果欄を長押しして手動でコピーしてください。';
      }
    } catch {
      diagnosticMessage.textContent = 'コピーできませんでした。結果欄を長押しして手動でコピーしてください。';
    }
  }
});

async function save(nextGames, nextGenres, expectedGenres) {
  if (loadFailed) {
    message.textContent = loadErrorMessage;
    return false;
  }
  try {
    games = await storage.replace(nextGames, games, nextGenres, expectedGenres);
    if (nextGenres !== undefined) genres = nextGenres;
    return true;
  } catch {
    failStorage();
    message.textContent = '保存できませんでした。データ保護のため操作を停止しました。ブラウザーの保存設定や空き容量を確認し、再読み込みしてください。';
    return false;
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function revokePhotoUrl(gameId) {
  const cached = photoUrls.get(gameId);
  if (cached) URL.revokeObjectURL(cached.url);
  photoUrls.delete(gameId);
  brokenPhotoIds.delete(gameId);
}

function photoUrlFor(game) {
  const record = photoRecords.get(game.id);
  if (!record || record.gameTitle !== game.title || brokenPhotoIds.has(game.id)) return null;
  const cached = photoUrls.get(game.id);
  if (cached && cached.blob === record.blob) return cached.url;
  revokePhotoUrl(game.id);
  try {
    const url = URL.createObjectURL(record.blob);
    photoUrls.set(game.id, { blob: record.blob, url });
    return url;
  } catch {
    brokenPhotoIds.add(game.id);
    return null;
  }
}

function attachPhoto(container, game, alt) {
  const url = photoUrlFor(game);
  if (!url) return false;
  container.replaceChildren();
  const image = document.createElement('img');
  image.alt = alt;
  image.src = url;
  image.addEventListener('error', () => {
    const active = photoUrls.get(game.id);
    if (!active || active.url !== url) return;
    revokePhotoUrl(game.id);
    brokenPhotoIds.add(game.id);
    const placeholder = element('span', '', '⚄');
    placeholder.setAttribute('aria-hidden', 'true');
    container.replaceChildren(placeholder);
  }, { once: true });
  container.append(image);
  return true;
}

function photoPreviewElements(editing = false) {
  const prefix = editing ? 'edit-' : '';
  return {
    input: document.querySelector(`#${prefix}photo-input`),
    image: document.querySelector(`#${prefix}photo-preview-image`),
    placeholder: document.querySelector(`#${prefix}photo-placeholder`),
    remove: document.querySelector(`#${prefix}photo-remove`),
    status: document.querySelector(`#${prefix}photo-status`)
  };
}

function setPhotoPreview(editing, url, removable, status) {
  const view = photoPreviewElements(editing);
  if (url) {
    view.image.src = url;
    view.image.hidden = false;
    view.placeholder.hidden = true;
  } else {
    view.image.removeAttribute('src');
    view.image.hidden = true;
    view.placeholder.hidden = false;
  }
  view.remove.hidden = !removable;
  view.status.textContent = status;
}

function clearNewPhoto() {
  if (newPhotoPreviewUrl) URL.revokeObjectURL(newPhotoPreviewUrl);
  newPhotoPreviewUrl = null;
  newPhotoBlob = null;
  const view = photoPreviewElements();
  view.input.value = '';
  setPhotoPreview(false, null, false, 'JPEG・PNG・WebPに対応。HEIC/HEIFはブラウザーが読み込める場合に変換します。');
}

function clearEditPhotoPreview() {
  if (editPhotoPreviewUrl) URL.revokeObjectURL(editPhotoPreviewUrl);
  editPhotoPreviewUrl = null;
}

async function decodeImageFile(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      try { return await createImageBitmap(file); } catch {}
    }
  }
  if (typeof Image !== 'function') throw new Error('画像を読み込めませんでした。別の画像を選択してください。');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('画像を読み込めませんでした。別の画像を選択してください。'));
      image.src = url;
    });
    return image;
  } finally { URL.revokeObjectURL(url); }
}

async function readImageDimensions(file, heif) {
  if (typeof file.slice !== 'function') return null;
  const header = new Uint8Array(await file.slice(0, Math.min(file.size, 1024 * 1024)).arrayBuffer());
  const ascii = (offset, text) => Array.from(text, (character, index) =>
    header[offset + index] === character.charCodeAt(0)).every(Boolean);
  const uint32be = offset => ((header[offset] * 0x1000000) +
    (header[offset + 1] << 16) + (header[offset + 2] << 8) + header[offset + 3]) >>> 0;
  if (header.length >= 24 && ascii(0, '\x89PNG\r\n\x1a\n') && ascii(12, 'IHDR')) {
    return { width: uint32be(16), height: uint32be(20) };
  }
  if (header.length >= 30 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8X')) return {
      width: 1 + header[24] + (header[25] << 8) + (header[26] << 16),
      height: 1 + header[27] + (header[28] << 8) + (header[29] << 16)
    };
    if (ascii(12, 'VP8L') && header[20] === 0x2f) return {
      width: 1 + header[21] + ((header[22] & 0x3f) << 8),
      height: 1 + (header[22] >> 6) + (header[23] << 2) + ((header[24] & 0x0f) << 10)
    };
    if (ascii(12, 'VP8 ') && ascii(23, '\x9d\x01\x2a')) return {
      width: (header[26] + (header[27] << 8)) & 0x3fff,
      height: (header[28] + (header[29] << 8)) & 0x3fff
    };
  }
  if (header.length >= 4 && header[0] === 0xff && header[1] === 0xd8) {
    const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
      0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    for (let offset = 2; offset + 8 < header.length;) {
      if (header[offset] !== 0xff) { offset++; continue; }
      while (header[offset] === 0xff) offset++;
      const marker = header[offset++];
      if ([0xd8, 0xd9, 0x01].includes(marker) || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = (header[offset] << 8) | header[offset + 1];
      if (length < 2 || offset + length > header.length) break;
      if (startOfFrame.has(marker)) return {
        height: (header[offset + 3] << 8) | header[offset + 4],
        width: (header[offset + 5] << 8) | header[offset + 6]
      };
      offset += length;
    }
  }
  if (heif) {
    for (let offset = 0; offset + 16 <= header.length; offset++) {
      if (ascii(offset, 'ispe')) return { width: uint32be(offset + 8), height: uint32be(offset + 12) };
    }
  }
  return null;
}

async function compressPhoto(file) {
  const extension = file.name?.toLocaleLowerCase().split('.').pop();
  const mime = (file.type || '').toLocaleLowerCase();
  const heif = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(mime) ||
    ['heic', 'heif'].includes(extension);
  const supported = ['image/jpeg', 'image/png', 'image/webp'].includes(mime) ||
    ['jpg', 'jpeg', 'png', 'webp'].includes(extension) || heif;
  if (!supported) throw new Error('JPEG・PNG・WebPの画像を選択してください。');
  if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('画像ファイルが空か、読み取れません。');
  if (file.size > 25 * 1024 * 1024) throw new Error('画像ファイルが大きすぎます（25MB以下の画像を選択してください）。');
  let sourceDimensions;
  try { sourceDimensions = await readImageDimensions(file, heif); }
  catch { throw new Error('画像のサイズ情報を読み取れませんでした。破損していない画像を選択してください。'); }
  if (sourceDimensions && (Math.max(sourceDimensions.width, sourceDimensions.height) > 30000 ||
      sourceDimensions.width * sourceDimensions.height > 60000000)) {
    throw new Error('画像のサイズが大きすぎます。長辺30,000px以下、総画素数60メガピクセル以下の画像を選択してください。');
  }
  let decoded;
  try { decoded = await decodeImageFile(file); }
  catch {
    if (heif) throw new Error('このブラウザーは選択したHEIC/HEIF画像を変換できません。JPEG・PNG・WebPに変換してから選択してください。');
    throw new Error('画像を読み込めませんでした。ファイルが破損していないか確認してください。');
  }
  try {
    const width = decoded.width;
    const height = decoded.height;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 ||
        Math.max(width, height) > 30000 || width * height > 60000000) {
      throw new Error('画像のサイズが大きすぎます。長辺30,000px以下、総画素数60メガピクセル以下の画像を選択してください。');
    }
    const scale = Math.min(1, 1200 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('画像を処理できませんでした。別の画像を選択してください。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(decoded, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob || blob.size === 0 || blob.type !== 'image/jpeg') {
      throw new Error('画像をJPEGに変換できませんでした。別の画像を選択してください。');
    }
    return blob;
  } finally {
    if (typeof decoded.close === 'function') decoded.close();
  }
}

async function choosePhoto(editing) {
  if (busy || photoProcessing) return;
  const view = photoPreviewElements(editing);
  const file = view.input.files?.[0];
  if (!file) return;
  photoProcessing = true;
  setBusy(true);
  view.status.textContent = '写真を読み込み、縮小・圧縮しています…';
  try {
    const blob = await compressPhoto(file);
    const previewUrl = URL.createObjectURL(blob);
    view.input.value = '';
    if (editing) {
      clearEditPhotoPreview();
      editPhotoPreviewUrl = previewUrl;
      editPhotoChange = blob;
      setPhotoPreview(true, previewUrl, true, 'プレビューを表示しています。保存すると長辺最大1,200pxのJPEGを端末に保存します。');
    } else {
      if (newPhotoPreviewUrl) URL.revokeObjectURL(newPhotoPreviewUrl);
      newPhotoPreviewUrl = previewUrl;
      newPhotoBlob = blob;
      setPhotoPreview(false, previewUrl, true, 'プレビューを表示しています。登録すると長辺最大1,200pxのJPEGを端末に保存します。');
    }
  } catch (error) {
    view.status.textContent = `${error.message || '画像を処理できませんでした。'} 選択中または登録済みの写真とゲームデータは変更していません。`;
    view.input.value = '';
  } finally {
    photoProcessing = false;
    setBusy(false);
  }
}

document.querySelector('#photo-input').addEventListener('change', () => choosePhoto(false));
document.querySelector('#edit-photo-input').addEventListener('change', () => choosePhoto(true));
document.querySelector('#photo-remove').addEventListener('click', clearNewPhoto);
document.querySelector('#edit-photo-remove').addEventListener('click', () => {
  if (busy || !editingGame) return;
  clearEditPhotoPreview();
  editPhotoChange = null;
  photoPreviewElements(true).input.value = '';
  setPhotoPreview(true, null, false, '保存すると登録済みの写真を削除します。ゲーム情報は保持されます。');
});

for (let count = 1; count <= 100; count++) {
  const option = element('option', '', `${count}人`);
  option.value = String(count);
  playerCount.append(option);
}

function recommendedOptions(inputForm) {
  return document.querySelector(inputForm === form ? '#recommended-players' : '#edit-recommended-players');
}

function selectedRecommendedPlayers(inputForm) {
  return Array.from(recommendedOptions(inputForm).querySelectorAll('input'))
    .filter(input => input.checked).map(input => Number(input.value));
}

function refreshRecommendedPlayers(inputForm, selected = selectedRecommendedPlayers(inputForm)) {
  const min = Number(inputForm.elements.namedItem('minPlayers').value);
  const max = Number(inputForm.elements.namedItem('maxPlayers').value);
  const validRange = Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max <= 100 && min <= max;
  const choices = new Set(selected);
  if (validRange) for (let value = min; value <= max; value++) choices.add(value);
  const container = recommendedOptions(inputForm);
  container.replaceChildren();
  for (const value of [...choices].sort((a, b) => a - b)) {
    const outside = !validRange || value < min || value > max;
    const label = element('label', outside ? 'recommended-choice outside-range' : 'recommended-choice', '');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'recommendedPlayers';
    checkbox.value = String(value);
    checkbox.checked = selected.includes(value);
    checkbox.disabled = loadFailed || busy;
    checkbox.addEventListener('change', () => refreshRecommendedPlayers(inputForm));
    label.append(checkbox, element('span', '', `${value}人${outside ? '（範囲外）' : ''}`));
    container.append(label);
  }
  const hint = document.querySelector(inputForm === form ? '#recommended-hint' : '#edit-recommended-hint');
  hint.textContent = !validRange ? '最少人数と最多人数を1〜100の範囲で入力してください。' :
    selected.some(value => value < min || value > max) ?
      '範囲外のおすすめ人数があります。チェックを外すか、対応人数を修正してください。' :
      '対応人数の範囲から複数選べます。未選択でも保存できます。';
}

for (const inputForm of [form, editForm]) {
  for (const name of ['minPlayers', 'maxPlayers']) {
    inputForm.elements.namedItem(name).addEventListener('input', () => refreshRecommendedPlayers(inputForm));
  }
}
refreshRecommendedPlayers(form, []);

function genreOptions(inputForm) {
  return document.querySelector(inputForm === form ? '#genre-options' : '#edit-genre-options');
}

function selectedGenreIds(inputForm) {
  return Array.from(genreOptions(inputForm).querySelectorAll('input'))
    .filter(input => input.checked).map(input => input.value);
}

function showSelectedGenres(inputForm) {
  const selected = selectedGenreIds(inputForm);
  const summary = document.querySelector(inputForm === form ? '#genre-selection' : '#edit-genre-selection');
  summary.textContent = selected.length ? genres.filter(genre => selected.includes(genre.id)).map(genre => genre.name).join('・') : '未選択';
}

function refreshGenreOptions(inputForm, selected = selectedGenreIds(inputForm)) {
  const container = genreOptions(inputForm);
  container.replaceChildren();
  for (const genre of genres) {
    const label = element('label', 'genre-choice', '');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'genreIds';
    input.value = genre.id;
    input.checked = selected.includes(genre.id);
    input.disabled = busy || loadFailed;
    input.addEventListener('change', () => showSelectedGenres(inputForm));
    label.append(input, element('span', '', genre.name));
    container.append(label);
  }
  showSelectedGenres(inputForm);
}

for (const prefix of ['', 'edit-']) {
  const button = document.querySelector(`#${prefix}genre-toggle`);
  const panel = document.querySelector(`#${prefix}genre-options`);
  button.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
  });
}

function renderGenres() {
  refreshGenreOptions(form);
  refreshGenreOptions(editForm);
  refreshSearchGenres();
  const container = document.querySelector('#genre-list');
  container.replaceChildren();
  for (const genre of genres) {
    const row = element('div', 'genre-row', '');
    if (!genre.isCustom) {
      row.append(element('span', '', genre.name), element('span', 'genre-kind', '初期ジャンル'));
    } else {
      const name = document.createElement('input');
      name.type = 'text';
      name.value = genre.name;
      name.maxLength = 50;
      name.setAttribute('aria-label', `${genre.name}の新しいジャンル名`);
      const rename = element('button', 'secondary', '名前を保存');
      rename.type = 'button';
      rename.addEventListener('click', () => manageGenre(() => storage.renameGenre(genre.id, name.value, genre), 'ジャンル名を変更しました。'));
      const remove = element('button', 'secondary', '削除');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${genre.name}を削除`);
      remove.genreInUse = games.some(game => (game.genreIds ?? []).includes(genre.id));
      remove.addEventListener('click', () => {
        if (busy || loadFailed) return;
        if (!confirm(`ジャンル「${genre.name}」を削除しますか？`)) return;
        return manageGenre(() => storage.deleteGenre(genre.id, genre), 'ジャンルを削除しました。');
      });
      row.append(name, rename, remove);
      if (remove.genreInUse) row.append(element('span', 'genre-kind', '使用中のため削除できません'));
    }
    container.append(row);
  }
  setGenreControlsBusy();
}

function selectedSearchGenreIds() {
  return Array.from(searchGenres.querySelectorAll('input'))
    .filter(input => input.checked).map(input => input.value);
}

function refreshSearchGenres() {
  const selected = selectedSearchGenreIds();
  searchGenres.replaceChildren();
  for (const genre of genres) {
    const label = element('label', 'search-genre-choice', '');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = genre.id;
    input.checked = selected.includes(genre.id);
    input.addEventListener('change', render);
    label.append(input, element('span', '', genre.name));
    searchGenres.append(label);
  }
}

async function manageGenre(action, success) {
  if (busy || loadFailed) return false;
  setBusy(true);
  const notice = document.querySelector('#genre-message');
  try {
    genres = await action();
    renderGenres();
    render();
    notice.textContent = success;
    return true;
  } catch (error) {
    notice.textContent = `ジャンルを保存できませんでした。${error.message} 元の保存データと入力内容は保持しています。保存設定や空き容量を確認し、別のタブで変更した場合は再読み込みしてください。`;
    return false;
  } finally {
    setBusy(false);
  }
}

document.querySelector('#genre-add-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = document.querySelector('#genre-name');
  if (await manageGenre(() => storage.addGenre(input.value), 'ジャンルを追加しました。')) input.value = '';
});

function filterGames(items, criteria) {
  const query = criteria.query.trim().toLocaleLowerCase();
  return items.filter(game => (criteria.status === 'all' || game.status === criteria.status) &&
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
    (criteria.genreIds.length === 0 || (game.genreIds ?? []).some(id => criteria.genreIds.includes(id))));
}

function syncScreenVisibility() {
  for (const [name, screen] of Object.entries(screens)) screen.hidden = name !== activeScreen;
  for (const name of ['home', 'search', 'register', 'favorites']) {
    document.querySelector(`#nav-${name}`).setAttribute('aria-current', activeScreen === name ? 'page' : 'false');
  }
  resultsArea.hidden = !['home', 'search', 'favorites'].includes(activeScreen);
}

function isEditDirty() {
  if (!editingGame) return false;
  const fieldsChanged = ['title', 'minPlayers', 'maxPlayers', 'minutes', 'status', 'notes']
    .some(key => editForm.elements.namedItem(key).value !== String(editingGame[key]));
  const selectedGenres = [...selectedGenreIds(editForm)].sort();
  const originalGenres = [...(editingGame.genreIds ?? [])].sort();
  const selectedPlayers = selectedRecommendedPlayers(editForm).sort((a, b) => a - b);
  const originalPlayers = [...(editingGame.recommendedPlayers ?? [])].sort((a, b) => a - b);
  return fieldsChanged || JSON.stringify(selectedGenres) !== JSON.stringify(originalGenres) ||
    JSON.stringify(selectedPlayers) !== JSON.stringify(originalPlayers) || editPhotoChange !== undefined;
}

function clearEdit() {
  editDialog.close();
  editingGame = null;
  editForm.reset();
  photoPreviewElements(true).input.value = '';
  clearEditPhotoPreview();
  editPhotoChange = undefined;
  setPhotoPreview(true, null, false, 'JPEG・PNG・WebPに対応。HEIC/HEIFはブラウザーが読み込める場合に変換します。');
  editMessage.textContent = '';
}

function switchScreen(name) {
  if (!screens[name]) throw new Error('Invalid screen');
  if (photoProcessing) {
    message.textContent = '写真を処理しています。完了してから画面を切り替えてください。';
    return false;
  }
  if (editingGame && editDialog.open) {
    if (isEditDirty() && !confirm('編集内容が保存されていません。この画面を離れて変更を破棄しますか？')) return false;
    clearEdit();
  }
  if (activeScreen === 'detail' && name !== 'detail' && name !== 'settings') activeGameId = null;
  activeScreen = name;
  syncScreenVisibility();
  render();
  return true;
}

function openGameDetails(game) {
  if (activeScreen !== 'detail') detailReturnScreen = activeScreen;
  activeGameId = game.id;
  switchScreen('detail');
}

function openEdit(game) {
  if (loadFailed || busy || editingGame) return;
  editingGame = game;
  for (const key of ['title', 'minPlayers', 'maxPlayers', 'minutes', 'status', 'notes']) {
    editForm.elements.namedItem(key).value = game[key];
  }
  editMessage.textContent = '';
  editPhotoChange = undefined;
  photoPreviewElements(true).input.value = '';
  clearEditPhotoPreview();
  const imageUrl = photoUrlFor(game);
  setPhotoPreview(true, imageUrl, !!imageUrl,
    imageUrl ? '登録済みの写真です。変更または削除できます。' :
      'JPEG・PNG・WebPに対応。HEIC/HEIFはブラウザーが読み込める場合に変換します。');
  refreshRecommendedPlayers(editForm, game.recommendedPlayers ?? []);
  refreshGenreOptions(editForm, game.genreIds ?? []);
  editDialog.showModal();
}

function cancelEdit() {
  if (busy) return;
  if (isEditDirty() && !confirm('編集内容が保存されていません。破棄して閉じますか？')) return;
  clearEdit();
}

async function toggleFavorite(game) {
  if (loadFailed || busy) return;
  setBusy(true);
  try {
    const updated = await storage.updateFavorite(game.id, game.favorite !== true, game);
    games = games.map(item => item.id === updated.id ? updated : item);
    message.textContent = `「${updated.title}」をお気に入り${updated.favorite ? 'に登録' : 'から解除'}しました。`;
    render();
  } catch {
    message.textContent = 'お気に入りを保存できませんでした。元の状態を保持しています。保存設定や空き容量を確認して再度お試しください。別のタブで変更・削除した場合は再読み込みしてください。';
  } finally {
    setBusy(false);
  }
}

async function deleteGame(game) {
  if (loadFailed || busy || !confirm(`「${game.title}」を削除しますか？`)) return;
  setBusy(true);
  try {
    await storage.deleteGame(game, game);
    games = games.filter(item => item.id !== game.id);
    revokePhotoUrl(game.id);
    photoRecords.delete(game.id);
    message.textContent = `「${game.title}」を削除しました。`;
    if (activeScreen === 'detail' && activeGameId === game.id) {
      activeGameId = null;
      activeScreen = detailReturnScreen;
      syncScreenVisibility();
    }
    render();
    renderGenres();
  } catch {
    message.textContent = 'ゲームの削除を保存できませんでした。ゲームと写真は保持しています。保存設定や空き容量を確認して再度お試しください。別のタブで変更された場合は再読み込みしてください。';
  } finally {
    setBusy(false);
  }
}

function renderGameDetail() {
  const game = games.find(item => item.id === activeGameId);
  const content = document.querySelector('#detail-content');
  content.replaceChildren();
  if (!game) {
    content.append(element('p', 'empty', 'ゲームが見つかりません。一覧に戻ってください。'));
    return;
  }
  const genreNames = (game.genreIds ?? []).map(id => genres.find(genre => genre.id === id)?.name).filter(Boolean);
  const photo = element('div', 'detail-photo', '⚄');
  if (attachPhoto(photo, game, `${game.title}の箱の写真`)) photo.removeAttribute('aria-hidden');
  else photo.setAttribute('aria-hidden', 'true');
  content.append(
    photo,
    element('span', `badge ${game.status}`, game.status === 'owned' ? '持っている' : '気になる'),
    element('h1', 'detail-title', game.title),
    element('p', 'details', `対応人数：${game.minPlayers}〜${game.maxPlayers} 人`),
    element('p', 'details', `おすすめ人数：${(game.recommendedPlayers ?? []).length ?
      [...game.recommendedPlayers].sort((a, b) => a - b).map(value => `${value}人`).join('・') : '未設定'}`),
    element('p', 'details', `プレイ時間：${game.minutes} 分`),
    element('p', 'details game-genres', `ジャンル：${genreNames.length ? genreNames.join('・') : '未設定'}`));
  if (game.notes) content.append(element('p', 'notes detail-notes', game.notes));
  const favorite = document.querySelector('#detail-favorite');
  favorite.textContent = game.favorite === true ? '♥ お気に入り解除' : '♡ お気に入り登録';
  favorite.setAttribute('aria-pressed', String(game.favorite === true));
  favorite.disabled = loadFailed || busy;
  document.querySelector('#detail-edit').disabled = loadFailed || busy;
  document.querySelector('#detail-delete').disabled = loadFailed || busy;
}

function releaseUnusedPhotoUrls(visible) {
  const keep = new Map(visible.map(game => [game.id, game]));
  if (activeScreen === 'detail' && activeGameId) {
    const game = games.find(item => item.id === activeGameId);
    if (game) keep.set(game.id, game);
  }
  if (editingGame && editDialog.open) keep.set(editingGame.id, editingGame);
  for (const id of photoUrls.keys()) {
    const game = keep.get(id);
    const record = photoRecords.get(id);
    if (!game || !record || record.gameTitle !== game.title) revokePhotoUrl(id);
  }
}

document.querySelector('#nav-home').addEventListener('click', () => switchScreen('home'));
document.querySelector('#nav-search').addEventListener('click', () => switchScreen('search'));
document.querySelector('#nav-register').addEventListener('click', () => switchScreen('register'));
document.querySelector('#nav-favorites').addEventListener('click', () => switchScreen('favorites'));
document.querySelector('#settings-open').addEventListener('click', () => {
  if (activeScreen !== 'settings') settingsReturnScreen = activeScreen;
  switchScreen(activeScreen === 'settings' ? settingsReturnScreen : 'settings');
});
document.querySelector('#settings-back').addEventListener('click', () =>
  switchScreen(settingsReturnScreen === 'settings' ? 'home' : settingsReturnScreen));
document.querySelector('#detail-back').addEventListener('click', () =>
  switchScreen(detailReturnScreen === 'detail' ? 'home' : detailReturnScreen));
document.querySelector('#detail-favorite').addEventListener('click', () => {
  const game = games.find(item => item.id === activeGameId);
  if (game) return toggleFavorite(game);
});
document.querySelector('#detail-edit').addEventListener('click', () => {
  const game = games.find(item => item.id === activeGameId);
  if (game) return openEdit(game);
});
document.querySelector('#detail-delete').addEventListener('click', () => {
  const game = games.find(item => item.id === activeGameId);
  if (game) return deleteGame(game);
});

function render() {
  syncScreenVisibility();
  const playerValue = playerCount.value === '' ? null : Number(playerCount.value);
  const minutesValue = minutesMode.value === 'limit' && minutesLimit.value !== '' ?
    Number(minutesLimit.value) : null;
  const searchResults = filterGames(games, {
    query: search.value,
    status: filter.value,
    favoritesOnly: favoritesOnly.checked,
    playerMode: playerMode.value,
    playerCount: Number.isInteger(playerValue) && playerValue >= 1 ? playerValue : null,
    minutesLimit: Number.isInteger(minutesValue) && minutesValue >= 1 ? minutesValue : null,
    minutesCategory: minutesCategory.value,
    genreIds: selectedSearchGenreIds()
  }).sort((a, b) => a.title.localeCompare(b.title, 'ja', { sensitivity: 'base' }));
  const visible = activeScreen === 'search' ? searchResults :
    activeScreen === 'favorites' ? games.filter(game => game.favorite === true)
      .sort((a, b) => a.title.localeCompare(b.title, 'ja', { sensitivity: 'base' })) :
      activeScreen === 'home' ? [...games].sort((a, b) => a.title.localeCompare(b.title, 'ja', { sensitivity: 'base' })) : [];
  resultsHeading.textContent = activeScreen === 'search' ? '検索結果' :
    activeScreen === 'favorites' ? 'お気に入り' : 'マイコレクション';
  list.className = `games games--${viewMode}`;
  document.querySelector('#view-list').setAttribute('aria-pressed', String(viewMode === 'list'));
  document.querySelector('#view-cards').setAttribute('aria-pressed', String(viewMode === 'cards'));
  list.replaceChildren();
  document.querySelector('#count').textContent = `${visible.length} / ${games.length} 件`;
  document.querySelector('#empty').hidden = loadFailed || visible.length > 0;
  document.querySelector('#empty').textContent = activeScreen === 'favorites' ?
    'お気に入りはまだありません。ゲーム詳細のハートを押して登録できます。' :
    activeScreen === 'search' && favoritesOnly.checked ?
      (games.some(game => game.favorite === true) ?
        '条件に一致するお気に入りのゲームがありません。検索条件や所有状況を変えてみましょう。' :
        'お気に入りはまだありません。ゲーム詳細のハートを押して登録できます。') :
      activeScreen === 'search' ? 'ゲームが見つかりません。検索条件を変えてみましょう。' :
        'まだゲームが登録されていません。「登録」からゲームを追加できます。';
  for (const game of visible) {
    const card = element('article', 'card', '');
    card.setAttribute('data-game-id', game.id);
    const art = element('div', 'card-art', '⚄');
    if (attachPhoto(art, game, `${game.title}の箱の写真`)) art.removeAttribute('aria-hidden');
    else art.setAttribute('aria-hidden', 'true');
    const body = element('div', 'card-body', '');
    const favorite = element('button', 'favorite', game.favorite === true ? '♥' : '♡');
    favorite.type = 'button';
    favorite.disabled = loadFailed || busy;
    favorite.setAttribute('aria-pressed', String(game.favorite === true));
    favorite.setAttribute('aria-label', `${game.title}をお気に入り${game.favorite === true ? 'から解除' : 'に登録'}`);
    favorite.addEventListener('click', () => toggleFavorite(game));
    if (viewMode === 'list') {
      const title = element('h3', 'game-title', game.title);
      title.tabIndex = 0;
      title.setAttribute('role', 'button');
      title.setAttribute('aria-label', `${game.title}の詳細を開く`);
      title.addEventListener('click', () => openGameDetails(game));
      title.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openGameDetails(game);
        }
      });
      body.append(title,
        element('p', 'details', `${game.minPlayers}〜${game.maxPlayers} 人　 /　 ${game.minutes} 分`));
    } else {
      const title = element('h3', 'game-title', game.title);
      title.tabIndex = 0;
      title.setAttribute('role', 'button');
      title.setAttribute('aria-label', `${game.title}の詳細を開く`);
      title.addEventListener('click', () => openGameDetails(game));
      title.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openGameDetails(game);
        }
      });
      body.append(element('span', `badge ${game.status}`, game.status === 'owned' ? '持っている' : '気になる'),
        title,
        element('p', 'details', `${game.minPlayers}〜${game.maxPlayers} 人　 /　 ${game.minutes} 分`));
      const recommended = game.recommendedPlayers ?? [];
      body.append(element('p', 'details', `おすすめ人数：${recommended.length ?
        [...recommended].sort((a, b) => a - b).map(value => `${value}人`).join('・') : '未設定'}`));
      const genreNames = (game.genreIds ?? []).map(id => genres.find(genre => genre.id === id)?.name);
      body.append(element('p', 'details game-genres', `ジャンル：${genreNames.length ? genreNames.join('・') : '未設定'}`));
      if (game.notes) body.append(element('p', 'notes', game.notes));
    }
    const edit = element('button', 'edit', '編集');
    edit.type = 'button';
    edit.disabled = loadFailed || busy;
    edit.setAttribute('aria-label', `${game.title}を編集`);
    edit.addEventListener('click', () => openEdit(game));
    const remove = element('button', 'delete', '削除');
    remove.type = 'button';
    remove.disabled = loadFailed || busy;
    remove.setAttribute('aria-label', `${game.title}を削除`);
    remove.addEventListener('click', () => deleteGame(game));
    body.append(edit, remove);
    card.append(art, body, favorite);
    list.append(card);
  }
  if (activeScreen === 'detail') renderGameDetail();
  releaseUnusedPhotoUrls(visible);
}

function changeViewMode(mode) {
  if (mode !== 'list' && mode !== 'cards') throw new Error('Invalid view mode');
  viewMode = mode;
  render();
  try {
    localStorage.setItem(viewPreferenceKey, mode);
  } catch {
    message.textContent = '表示は切り替わりましたが、設定を保存できませんでした。ブラウザーの保存設定を確認してください。';
  }
}

document.querySelector('#view-list').addEventListener('click', () => changeViewMode('list'));
document.querySelector('#view-cards').addEventListener('click', () => changeViewMode('cards'));

function readGame(inputForm, id, notice) {
  const data = new FormData(inputForm);
  const title = data.get('title').trim();
  const minPlayers = Number(data.get('minPlayers'));
  const maxPlayers = Number(data.get('maxPlayers'));
  const recommendedPlayers = selectedRecommendedPlayers(inputForm);
  if (!title) { notice.textContent = 'ゲーム名を入力してください。'; return; }
  if (minPlayers > maxPlayers) { notice.textContent = '最多人数は最少人数以上にしてください。'; return; }
  const game = {
    id,
    title, minPlayers, maxPlayers, recommendedPlayers, genreIds: selectedGenreIds(inputForm), minutes: Number(data.get('minutes')),
    status: data.get('status'), notes: data.get('notes').trim()
  };
  if (!validRecommendedPlayers(game)) {
    notice.textContent = 'おすすめ人数は対応人数の範囲内の整数を重複なく選択してください。範囲外のチェックを外すか、対応人数を修正してください。';
    return;
  }
  if (!validGame(game)) { notice.textContent = '入力内容を確認してください。'; return; }
  try { storage.validateRelations([game], genres); }
  catch { notice.textContent = 'ジャンルの選択内容を確認してください。'; return; }
  game.recommendedPlayers.sort((a, b) => a - b);
  return game;
}

function confirmDuplicate(game) {
  return !games.some(item => item.id !== game.id &&
    item.title.trim().toLocaleLowerCase() === game.title.toLocaleLowerCase()) ||
    confirm(`「${game.title}」と同じ名前の別ゲームが存在します。この内容で保存しますか？`);
}

document.querySelector('#edit-cancel').addEventListener('click', cancelEdit);
editDialog.addEventListener('cancel', event => {
  event.preventDefault();
  cancelEdit();
});
editForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !editingGame) return;
  if (loadFailed) { editMessage.textContent = loadErrorMessage; return; }
  const game = readGame(editForm, editingGame.id, editMessage);
  if (!game || !confirmDuplicate(game)) return;
  setBusy(true);
  editMessage.textContent = '保存しています…';
  const imageChange = editPhotoChange;
  if (imageChange !== undefined) photoPreviewElements(true).status.textContent = 'ゲーム情報と写真を保存しています…';
  try {
    const updated = await storage.update(game, editingGame, imageChange);
    games = games.map(item => item.id === updated.id ? updated : item);
    if (imageChange !== undefined) {
      revokePhotoUrl(updated.id);
      if (imageChange === null) photoRecords.delete(updated.id);
      else photoRecords.set(updated.id, { gameId: updated.id, gameTitle: updated.title, blob: imageChange });
    } else {
      const currentPhoto = photoRecords.get(updated.id);
      if (currentPhoto) photoRecords.set(updated.id, { ...currentPhoto, gameTitle: updated.title });
    }
    message.textContent = `「${updated.title}」を更新しました。`;
    render();
    renderGenres();
    setBusy(false);
    clearEdit();
  } catch {
    editMessage.textContent = '保存できませんでした。入力内容は保持しています。保存設定や空き容量を確認して再度保存してください。別のタブで変更・削除した場合は、キャンセルして再読み込みしてください。';
    if (imageChange !== undefined) photoPreviewElements(true).status.textContent = '写真を保存できませんでした。既存の写真とゲーム情報は保持しています。';
  } finally {
    setBusy(false);
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  if (loadFailed) {
    message.textContent = loadErrorMessage;
    return;
  }
  const game = readGame(form, `${Date.now()}-${Math.random().toString(36).slice(2)}`, message);
  if (!game || !confirmDuplicate(game)) return;
  setBusy(true);
  if (newPhotoBlob) photoPreviewElements().status.textContent = 'ゲーム情報と写真を保存しています…';
  try {
    const created = await storage.addGame(game, games, newPhotoBlob);
    games = [created, ...games.map((item, index) => ({ ...item, sortOrder: index + 1 }))];
    if (newPhotoBlob) {
      photoRecords.set(created.id, { gameId: created.id, gameTitle: created.title, blob: newPhotoBlob });
    }
    form.reset();
    refreshRecommendedPlayers(form, []);
    refreshGenreOptions(form, []);
    message.textContent = `「${game.title}」を登録しました。`;
    clearNewPhoto();
    render();
    renderGenres();
  } catch {
    message.textContent = 'ゲームを保存できませんでした。ゲーム情報と写真は変更していません。保存容量やブラウザーの保存設定を確認し、入力内容を保ったまま再度お試しください。';
    if (newPhotoBlob) photoPreviewElements().status.textContent = '写真を保存できませんでした。選択した写真とゲーム情報は保持しています。';
  } finally {
    setBusy(false);
  }
});
search.addEventListener('input', render);
filter.addEventListener('change', render);
playerMode.addEventListener('change', render);
playerCount.addEventListener('change', render);
minutesMode.addEventListener('change', () => {
  minutesLimit.hidden = minutesMode.value !== 'limit';
  render();
});
minutesLimit.addEventListener('input', render);
minutesCategory.addEventListener('change', render);
favoritesOnly.addEventListener('change', render);
function resetSearchFilters() {
  search.value = '';
  filter.value = 'all';
  playerMode.value = 'supported';
  playerCount.value = '';
  minutesMode.value = '';
  minutesLimit.value = '';
  minutesLimit.hidden = true;
  minutesCategory.value = 'all';
  favoritesOnly.checked = false;
  for (const input of searchGenres.querySelectorAll('input')) input.checked = false;
  render();
}
document.querySelector('#reset-search').addEventListener('click', resetSearchFilters);
document.querySelector('#export-backup').addEventListener('click', async () => {
  if (busy || loadFailed) return;
  setBusy(true);
  const notice = document.querySelector('#backup-message');
  let url;
  let link;
  try {
    // Read the actual IndexedDB snapshot, never the filtered list.
    let snapshot;
    try { snapshot = await storage.snapshot(); } catch (error) { failStorage(); throw error; }
    const saved = snapshot.games;
    const backup = {
      format: 'boardgame-manager-backup',
      version: 2,
      sourceKey: storageKey,
      exportedAt: new Date().toISOString(),
      genres: snapshot.genres,
      games: saved.map(game => ({ ...game, favorite: game.favorite ?? false,
        genreIds: [...(game.genreIds ?? [])],
        recommendedPlayers: [...(game.recommendedPlayers ?? [])].sort((a, b) => a - b) }))
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
    url = URL.createObjectURL(blob);
    link = document.createElement('a');
    link.href = url;
    link.download = `boardgame-manager-backup-${backup.exportedAt.replace(/[:.]/g, '-')}.json`;
    document.body.append(link);
    link.click();
    notice.textContent = `${saved.length}件のバックアップのダウンロードを開始しました。保存先にJSONファイルがあることを確認してください。`;
  } catch {
    notice.textContent = 'バックアップを書き出せませんでした。保存データやブラウザーの設定を確認してください。元のデータは変更していません。';
  } finally {
    if (link) link.remove();
    // Allow the browser time to start reading the download before releasing it.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
    setBusy(false);
  }
});
const restoreInput = document.querySelector('#restore-backup');
let restoring = false;
restoreInput.addEventListener('change', async () => {
  if (restoring || busy) return;
  const file = restoreInput.files[0];
  if (!file) return;
  const notice = document.querySelector('#restore-message');
  if (loadFailed) {
    notice.textContent = '保存データの読み込みエラー中は復元できません。既存データを保護しています。';
    restoreInput.value = '';
    return;
  }
  restoring = true;
  setBusy(true);
  restoreInput.disabled = true;
  notice.textContent = 'バックアップを検証しています。';
  try {
    const backup = JSON.parse(await file.text());
    if (!backup || backup.format !== 'boardgame-manager-backup' || ![1, 2].includes(backup.version) ||
        backup.sourceKey !== storageKey || typeof backup.exportedAt !== 'string' ||
        !Number.isFinite(Date.parse(backup.exportedAt)) || !Array.isArray(backup.games)) {
      throw new Error('Invalid backup');
    }
    if (backup.version === 2 && !Array.isArray(backup.genres)) throw new Error('Invalid genres');
    const restored = parseSavedGames(JSON.stringify(backup.games));
    // Validate the current storage again after the asynchronous file read.
    let current;
    try { current = await storage.snapshot(); } catch (error) { failStorage(); throw error; }
    // Legacy backups keep the current genre definitions; unknown IDs are never discarded.
    const restoredGenres = 'genres' in backup ? backup.genres : current.genres;
    storage.validateRelations(restored, restoredGenres);
    if (!confirm(`現在の${current.games.length}件のゲームを、バックアップの${restored.length}件で置き換えます。${'genres' in backup ? 'ジャンル一覧もバックアップの内容で置き換えます。' : 'ジャンル一覧は現在の内容を保持します。'}写真はJSONに含まれず、この端末の写真データは削除しません。復元後はゲームIDと名前が一致する写真だけ表示し、一致しない写真も保持します。復元しますか？`)) {
      notice.textContent = '復元をキャンセルしました。現在のデータは変更していません。';
      return;
    }
    // Games and genres commit or roll back together.
    if (!await save(restored, restoredGenres, current.genres)) {
      notice.textContent = '復元データを保存できませんでした。現在のデータは変更していません。';
      return;
    }
    resetSearchFilters();
    refreshGenreOptions(form, []);
    renderGenres();
    notice.textContent = `${restored.length}件のゲームを復元しました。`;
  } catch {
    notice.textContent = '復元できませんでした。ファイルの形式・バージョン・ゲームデータ・ジャンル名やIDの重複、参照先ジャンルの有無、保存設定を確認してください。既存データは変更していません。';
  } finally {
    restoring = false;
    setBusy(false);
    restoreInput.value = '';
  }
});
const exportZipButton = document.querySelector('#export-zip');
const saveZipButton = document.querySelector('#save-zip');
const restoreZipInput = document.querySelector('#restore-zip');
const zipExportMessage = document.querySelector('#zip-export-message');
const zipRestoreMessage = document.querySelector('#zip-restore-message');

function zipErrorText(error, fallback) {
  if (error?.name === 'QuotaExceededError') {
    return '端末の保存容量が不足しています。空き容量を確保してから再試行してください。';
  }
  return typeof error?.message === 'string' &&
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(error.message) ? error.message : fallback;
}

function newZipJobId() {
  const random = globalThis.crypto?.randomUUID?.();
  return random || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

exportZipButton.addEventListener('click', async () => {
  if (busy || loadFailed) return;
  preparedZip = null;
  saveZipButton.hidden = true;
  setBusy(true);
  zipExportMessage.textContent = 'ゲーム・ジャンル・写真を同じ読み取り専用トランザクションで確認し、ZIPを作成しています。';
  try {
    const snapshot = await storage.zipSnapshot();
    preparedZip = await zipBackup.create(snapshot);
    saveZipButton.hidden = false;
    zipExportMessage.textContent =
      `${preparedZip.manifest.counts.games}件のゲーム、${preparedZip.manifest.counts.genres}件のジャンル、${preparedZip.manifest.counts.photos}枚の写真をZIPにまとめました。「ZIPを共有・保存する」を押してください。`;
  } catch (error) {
    zipExportMessage.textContent = zipErrorText(error,
      'ZIPを作成できませんでした。保存データ・写真・空き容量を確認してください。既存データは変更していません。');
  } finally { setBusy(false); }
});

saveZipButton.addEventListener('click', async () => {
  if (busy || loadFailed || !preparedZip) return;
  const archive = preparedZip;
  let sharing;
  try {
    const file = new File([archive.blob], archive.fileName, { type: 'application/zip' });
    if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
      sharing = navigator.share({ files: [file], title: 'ボードゲームのバックアップ' });
    }
  } catch { sharing = null; }
  setBusy(true);
  try {
    if (sharing) {
      try {
        await sharing;
        preparedZip = null;
        saveZipButton.hidden = true;
        zipExportMessage.textContent = 'ZIPを共有シートへ渡しました。保存先を選択してください。';
        return;
      } catch (error) {
        if (error?.name === 'AbortError') {
          zipExportMessage.textContent = '共有をキャンセルしました。作成済みZIPは保持しています。';
          return;
        }
      }
    }
    const url = URL.createObjectURL(archive.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = archive.fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    preparedZip = null;
    saveZipButton.hidden = true;
    zipExportMessage.textContent = 'ZIPの保存を開始しました。ブラウザーの保存先をご確認ください。';
  } catch (error) {
    zipExportMessage.textContent = zipErrorText(error,
      'ZIPを保存できませんでした。端末の空き容量とブラウザーの保存設定を確認してください。');
  } finally { setBusy(false); }
});

restoreZipInput.addEventListener('change', async () => {
  if (busy || loadFailed) return;
  const file = restoreZipInput.files?.[0];
  if (!file) return;
  const jobId = newZipJobId();
  let success = false;
  let wasCancelled = false;
  setBusy(true);
  zipRestoreMessage.textContent = 'ZIPをストリーミングで検証しています。既存データはまだ変更していません。';
  try {
    const imported = await zipBackup.restore(file, {
      stageImage: (fileName, image) => storage.stageZipImage(jobId, fileName, image)
    });
    const restoredGames = parseSavedGames(JSON.stringify(imported.data.games));
    const restoredGenres = imported.data.genres;
    storage.validateRelations(restoredGames, restoredGenres);
    let current = await storage.zipSnapshot();
    let replaced;
    for (let attempt = 0; attempt < 2; attempt++) {
      const staleNotice = attempt === 0 ? '' : '別タブでデータ変更を検出したため、最新状態で再確認してください。\n\n';
      const confirmed = confirm(
        `${staleNotice}現在の${current.games.length}件のゲーム・${current.genres.length}件のジャンル・${current.images.length}枚の写真を、` +
        `ZIPの${restoredGames.length}件のゲーム・${restoredGenres.length}件のジャンル・${imported.manifest.photos.length}枚の写真で置き換えます。\n\n` +
        'ZIPに含まれない既存写真も削除されます。この操作はJSON復元と異なり、端末内だけに残る写真も削除します。復元しますか？'
      );
      if (!confirmed) {
        wasCancelled = true;
        zipRestoreMessage.textContent = '復元をキャンセルしました。現在のデータは変更していません。';
        break;
      }
      try {
        replaced = await storage.replaceFromZip({
          games: restoredGames,
          genres: restoredGenres,
          photoCount: imported.manifest.photos.length
        }, jobId, current.revision);
        success = true;
        break;
      } catch (error) {
        if (error?.code !== 'ZIP_STALE' || attempt > 0) throw error;
        current = await storage.zipSnapshot();
      }
    }
    if (success) {
      games = replaced.games;
      genres = replaced.genres;
      for (const id of [...photoUrls.keys()]) revokePhotoUrl(id);
      photoUrls.clear();
      brokenPhotoIds.clear();
      photoRecords = new Map(replaced.images.map(image => [image.gameId, image]));
      let renderNotice = '';
      try {
        resetSearchFilters();
        renderGenres();
        render();
      } catch {
        renderNotice = '画面表示を更新できませんでした。ページを再読み込みしてください。';
      }
      zipRestoreMessage.textContent =
        `${restoredGames.length}件のゲーム、${restoredGenres.length}件のジャンル、${imported.manifest.photos.length}枚の写真を復元しました。${renderNotice}`;
    } else if (!wasCancelled) {
      zipRestoreMessage.textContent = 'ZIPを復元できませんでした。再度ファイルを選択して確認してください。';
    }
  } catch (error) {
    zipRestoreMessage.textContent = zipErrorText(error,
      'ZIPを復元できませんでした。既存データは変更していません。ファイル形式・保存容量・ブラウザー設定を確認してください。');
  } finally {
    let cleanupError = null;
    try { await storage.cleanupZipStaging(jobId); } catch (error) { cleanupError = error; }
    if (cleanupError) {
      zipRestoreMessage.textContent +=
        ' 一時データを片付けられませんでした。既存データは保持されています。空き容量を確認し、ページを再読み込みしてください。';
    }
    setBusy(false);
    restoreZipInput.value = '';
  }
});
setBusy(true);
message.textContent = '保存データを読み込んでいます。';
const ready = storage.open().then(async () => {
  try { await storage.cleanupExpiredZipStaging(); }
  catch { zipCleanupNotice = '古いZIP一時データを削除できませんでした。空き容量を確認してください。'; }
  const snapshot = await storage.snapshot();
  games = snapshot.games;
  genres = snapshot.genres;
  try {
    const records = await storage.readImages();
    photoRecords = new Map(records.filter(record => storage.validImage(record)).map(record => [record.gameId, record]));
    if (photoRecords.size !== records.length) {
      photoLoadNotice = '一部の保存済み写真を読み込めませんでした。ゲームデータは保持しています。';
    }
  } catch {
    photoLoadNotice = '写真を読み込めませんでした。ゲーム情報は引き続き利用できます。写真の保存設定を確認してください。';
  }
  renderGenres();
  message.textContent = [viewPreferenceNotice, photoLoadNotice, zipCleanupNotice].filter(Boolean).join(' ');
  render();
}).catch(failStorage).finally(() => setBusy(false));
