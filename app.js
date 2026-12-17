const storageKey = 'boardgame-manager-v1';
const viewPreferenceKey = 'boardgame-manager-view';
const guideStateKey = 'boardgame-manager-onboarding-v1';
const APP_INFO = Object.freeze({
  name: 'ボドゲ管理',
  version: '1.2.0',
  codeVersion: '2026.12.04-public-export.1',
  sourceUrl: 'https://github.com/bsi26034-png/boardgame-manager'
});
const EXPECTED_SHELL_CACHE = 'boardgame-manager-shell-v11';
const APP_SHARE_URL = 'https://bsi26034-png.github.io/boardgame-manager/';
const APP_SHARE_INTRO = 'お気に入りのボードゲームを、ひとつの棚に。ゲームのコレクションを手軽に管理できるアプリです。';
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
let guidePageIndex = 0;

function hasLegacyInstallMarker() {
  try {
    return Boolean(localStorage.getItem(storageKey) ||
      localStorage.getItem(viewPreferenceKey));
  } catch {
    return false;
  }
}

const legacyInstallMarker = hasLegacyInstallMarker();

function readGuideState() {
  try { return localStorage.getItem(guideStateKey); }
  catch { return null; }
}

function saveGuideState(value) {
  try {
    localStorage.setItem(guideStateKey, value);
    return true;
  } catch (error) {
    console.error('Unable to save onboarding state:', error);
    return false;
  }
}

const guideDialog = document.querySelector('#first-run-guide');
const guidePages = [
  document.querySelector('#guide-page-1'),
  document.querySelector('#guide-page-2'),
  document.querySelector('#guide-page-3'),
  document.querySelector('#guide-page-4')
];

function renderGuidePage() {
  guidePages.forEach((page, index) => { page.hidden = index !== guidePageIndex; });
  document.querySelector('#guide-page-counter').textContent = `${guidePageIndex + 1} / ${guidePages.length}`;
  document.querySelector('#guide-back').hidden = guidePageIndex === 0;
  document.querySelector('#guide-next').hidden = guidePageIndex === guidePages.length - 1;
  document.querySelector('#guide-start').hidden = guidePageIndex !== guidePages.length - 1;
}

function openGuide() {
  guidePageIndex = 0;
  renderGuidePage();
  document.querySelector('#guide-save-message').textContent = '';
  if (!guideDialog.open) guideDialog.showModal();
}

function finishGuide() {
  const saved = saveGuideState('completed');
  guideDialog.close();
  if (!saved) {
    message.textContent = 'ガイドを閉じましたが完了状態を保存できませんでした。次回もガイドが表示される場合があります。';
  }
}

document.querySelector('#guide-next').addEventListener('click', () => {
  guidePageIndex = Math.min(guidePageIndex + 1, guidePages.length - 1);
  renderGuidePage();
});
document.querySelector('#guide-back').addEventListener('click', () => {
  guidePageIndex = Math.max(guidePageIndex - 1, 0);
  renderGuidePage();
});
document.querySelector('#guide-skip').addEventListener('click', finishGuide);
document.querySelector('#guide-start').addEventListener('click', finishGuide);
document.querySelector('#review-guide').addEventListener('click', openGuide);
guideDialog.addEventListener('cancel', event => {
  event.preventDefault();
  finishGuide();
});

function selectInstallPlatform(platform) {
  const isIPhone = platform === 'iphone';
  document.querySelector('#platform-iphone').setAttribute('aria-selected', String(isIPhone));
  document.querySelector('#platform-android').setAttribute('aria-selected', String(!isIPhone));
  document.querySelector('#iphone-instructions').hidden = !isIPhone;
  document.querySelector('#android-instructions').hidden = isIPhone;
}

document.querySelector('#platform-iphone').addEventListener('click', () => selectInstallPlatform('iphone'));
document.querySelector('#platform-android').addEventListener('click', () => selectInstallPlatform('android'));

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
  const gameTypeIsValid = Boolean(game && typeof game === 'object' &&
    (!('gameType' in game) || game.gameType === 'base' || game.gameType === 'expansion'));
  const expansionFieldsAreValid = game?.gameType !== 'expansion' ||
    (typeof game.baseGameId === 'string' && game.baseGameId.length > 0 &&
      ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
        .every(key => typeof game[key] === 'boolean'));
  return game && typeof game.id === 'string' && game.id.trim().length > 0 &&
    typeof game.title === 'string' && game.title.trim().length > 0 && game.title.length <= 100 &&
    typeof game.notes === 'string' && game.notes.length <= 1000 && ['owned', 'wishlist'].includes(game.status) &&
    gameTypeIsValid && expansionFieldsAreValid &&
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
    gameType: game.gameType ?? 'base',
    recommendedPlayers: [...(game.recommendedPlayers ?? [])].sort((a, b) => a - b) }));
}

function legacyGamesAsBases(items) {
  return items.map(game => {
    const { baseGameId, inheritPlayers, inheritRecommendedPlayers, inheritMinutes, inheritGenres, ...base } = game;
    return { ...base, gameType: 'base' };
  });
}

function parseBackupGames(items, version, currentVersion) {
  if (version === currentVersion && (!Array.isArray(items) ||
      items.some(game => !game || !['base', 'expansion'].includes(game.gameType)))) {
    throw new Error('新しいバックアップにはゲーム種類の指定が必要です。');
  }
  const parsed = parseSavedGames(JSON.stringify(items));
  return version < currentVersion ? legacyGamesAsBases(parsed) : parsed;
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
  document.querySelector('#public-export-open').disabled = true;
  document.querySelector('#empty').hidden = true;
  for (const button of list.querySelectorAll('button')) button.disabled = true;
  setGenreControlsBusy();
}
const storage = new BoardStorage(parseSavedGames);
storage.onfailure = failStorage;
const publicDataExport = new BoardGamePublicExport(fflate, {
  catalog: BoardGameCatalog,
  validateRelations: (savedGames, savedGenres) => storage.validateRelations(savedGames, savedGenres)
});

const { gameTypeOf } = BoardGameCatalog;

function extensionsFor(baseGameId) {
  return BoardGameCatalog.extensionsFor(games, baseGameId);
}

function baseGameFor(game) {
  return BoardGameCatalog.baseGameFor(games, game);
}

function inherited(inputForm, key) {
  return inputForm.elements.namedItem(key)?.checked === true;
}

function populateBaseGameSelect(inputForm, selectedId, excludeId) {
  const isRegistration = inputForm === form;
  const select = inputForm.elements.namedItem('baseGameId');
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '基本ゲームを選択してください';
  select.append(placeholder);
  for (const game of games.filter(item => gameTypeOf(item) === 'base' && item.id !== excludeId)
    .sort((a, b) => a.title.localeCompare(b.title, 'ja', { sensitivity: 'base' }))) {
    const option = document.createElement('option');
    option.value = game.id;
    option.textContent = game.title;
    select.append(option);
  }
  select.value = selectedId ?? '';
  if (![...select.options].some(option => option.value === select.value)) select.value = '';
  const hint = document.querySelector(isRegistration ? '#expansion-registration-hint' : '#edit-expansion-hint');
  if (select.options.length === 1) {
    hint.textContent = '拡張セットを登録するには、先に基本ゲームを登録してください。';
  } else if (!select.value) {
    hint.textContent = '紐づけ先の基本ゲームを選択してください。';
  } else {
    hint.textContent = '';
  }
}

function syncInheritedValues(inputForm) {
  if (inputForm.elements.namedItem('gameType').value !== 'expansion') return;
  const base = games.find(game => game.id === inputForm.elements.namedItem('baseGameId').value &&
    gameTypeOf(game) === 'base');
  if (!base) return;
  if (inherited(inputForm, 'inheritPlayers')) {
    inputForm.elements.namedItem('minPlayers').value = String(base.minPlayers);
    inputForm.elements.namedItem('maxPlayers').value = String(base.maxPlayers);
  }
  if (inherited(inputForm, 'inheritMinutes')) {
    inputForm.elements.namedItem('minutes').value = String(base.minutes);
  }
  const selectedRecommended = inherited(inputForm, 'inheritRecommendedPlayers') ?
    [...(base.recommendedPlayers ?? [])] : selectedRecommendedPlayers(inputForm);
  refreshRecommendedPlayers(inputForm, selectedRecommended);
  const selectedGenres = inherited(inputForm, 'inheritGenres') ?
    [...(base.genreIds ?? [])] : selectedGenreIds(inputForm);
  refreshGenreOptions(inputForm, selectedGenres);
}

function refreshExpansionForm(inputForm, excludeId = null) {
  const isRegistration = inputForm === form;
  const typeSelect = inputForm.elements.namedItem('gameType');
  const isExpansion = typeSelect.value === 'expansion';
  const wrapper = document.querySelector(isRegistration ? '#expansion-registration-fields' : '#edit-expansion-fields');
  const baseSelect = inputForm.elements.namedItem('baseGameId');
  const previousBaseId = baseSelect.value;
  populateBaseGameSelect(inputForm, previousBaseId, excludeId);
  wrapper.hidden = !isExpansion;
  baseSelect.required = isExpansion;
  baseSelect.disabled = loadFailed || busy || !isExpansion || baseSelect.options.length <= 1;
  for (const key of ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']) {
    inputForm.elements.namedItem(key).disabled = loadFailed || busy || !isExpansion;
  }
  const playersInherited = isExpansion && inherited(inputForm, 'inheritPlayers');
  const minutesInherited = isExpansion && inherited(inputForm, 'inheritMinutes');
  const genresInherited = isExpansion && inherited(inputForm, 'inheritGenres');
  inputForm.elements.namedItem('minPlayers').disabled = loadFailed || busy || playersInherited;
  inputForm.elements.namedItem('maxPlayers').disabled = loadFailed || busy || playersInherited;
  inputForm.elements.namedItem('minutes').disabled = loadFailed || busy || minutesInherited;
  for (const input of recommendedOptions(inputForm).querySelectorAll('input')) {
    input.disabled = loadFailed || busy || (isExpansion && inherited(inputForm, 'inheritRecommendedPlayers'));
  }
  document.querySelector(isRegistration ? '#genre-toggle' : '#edit-genre-toggle').disabled =
    loadFailed || busy || genresInherited;
  for (const input of genreOptions(inputForm).querySelectorAll('input')) {
    input.disabled = loadFailed || busy || genresInherited;
  }
  if (!isRegistration) {
    const hint = document.querySelector('#edit-game-type-hint');
    const linked = editingGame && gameTypeOf(editingGame) === 'base' ? extensionsFor(editingGame.id) : [];
    const expansionOption = typeSelect.querySelector('option[value="expansion"]');
    expansionOption.disabled = linked.length > 0;
    hint.textContent = linked.length ?
      `拡張が紐づいているため種類を変更できません: ${linked.map(item => item.title).join('、')}` : '';
  }
}

for (const inputForm of [form, editForm]) {
  inputForm.elements.namedItem('gameType').addEventListener('change', () => {
    refreshExpansionForm(inputForm, inputForm === editForm ? editingGame?.id ?? null : null);
    syncInheritedValues(inputForm);
  });
  inputForm.elements.namedItem('baseGameId').addEventListener('change', () => {
    syncInheritedValues(inputForm);
    refreshExpansionForm(inputForm, inputForm === editForm ? editingGame?.id ?? null : null);
  });
  for (const key of ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']) {
    inputForm.elements.namedItem(key).addEventListener('change', () => {
      syncInheritedValues(inputForm);
      refreshExpansionForm(inputForm, inputForm === editForm ? editingGame?.id ?? null : null);
    });
  }
}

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
  document.querySelector('#public-export-open').disabled = loadFailed || busy;
  for (const id of ['#run-photo-diagnostics', '#inspect-zip', '#inspect-zip-button', '#copy-diagnostic-report']) {
    document.querySelector(id).disabled = busy || diagnosticRunning;
  }
  for (const button of list.querySelectorAll('button')) button.disabled = loadFailed || busy;
  setGenreControlsBusy();
  refreshExpansionForm(form);
  refreshExpansionForm(editForm, editingGame?.id ?? null);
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
diagnosticAppVersion.textContent = `アプリのコード版: ${APP_INFO.codeVersion}`;
document.querySelector('#app-info-name').textContent = APP_INFO.name;
document.querySelector('#app-info-version').textContent = APP_INFO.version;
document.querySelector('#app-info-release-version').textContent = APP_INFO.version;
document.querySelector('#app-source-link').href = APP_INFO.sourceUrl;
document.querySelector('#app-share-name').textContent = APP_INFO.name;

function renderAppShareQr() {
  const canvas = document.querySelector('#app-share-qr-code');
  const status = document.querySelector('#app-share-message');
  try {
    const qr = qrcode(0, 'M');
    qr.addData(APP_SHARE_URL);
    qr.make();
    const moduleCount = qr.getModuleCount();
    const quietZone = 4;
    const moduleSize = 6;
    const dimension = (moduleCount + quietZone * 2) * moduleSize;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canvas 2D context is unavailable');
    canvas.width = dimension;
    canvas.height = dimension;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, dimension, dimension);
    context.fillStyle = '#273c36';
    for (let row = 0; row < moduleCount; row++) {
      for (let column = 0; column < moduleCount; column++) {
        if (qr.isDark(row, column)) {
          context.fillRect((column + quietZone) * moduleSize,
            (row + quietZone) * moduleSize, moduleSize, moduleSize);
        }
      }
    }
  } catch (error) {
    status.textContent = 'QRコードを表示できませんでした。公開URLをご確認ください。';
    console.error('App share QR generation failed:', error);
  }
}

renderAppShareQr();

document.querySelector('#app-share-button').addEventListener('click', async () => {
  const status = document.querySelector('#app-share-message');
  if (typeof navigator.share !== 'function') {
    status.textContent = 'このブラウザーでは共有機能を利用できません。公開URLをコピーして共有してください。';
    return;
  }
  try {
    await navigator.share({ text: `${APP_SHARE_INTRO}\n${APP_SHARE_URL}` });
    status.textContent = '共有画面を開きました。';
  } catch (error) {
    if (error?.name === 'AbortError') {
      status.textContent = '共有をキャンセルしました。';
      return;
    }
    status.textContent = '共有できませんでした。公開URLをコピーして共有してください。';
    console.error('App sharing failed:', error);
  }
});

document.querySelector('#copy-app-url').addEventListener('click', async () => {
  const input = document.querySelector('#app-share-url');
  const status = document.querySelector('#app-share-message');
  try {
    let copied = false;
    if (typeof navigator.clipboard?.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(APP_SHARE_URL);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      input.focus();
      input.select();
      copied = document.execCommand('copy');
    }
    if (!copied) throw new Error('Clipboard copy was not available');
    status.textContent = '公開URLをコピーしました。';
  } catch (error) {
    status.textContent = 'URLをコピーできませんでした。URL欄を長押ししてコピーしてください。';
    console.error('App URL copy failed:', error);
  }
});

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
      `ボドゲ管理 診断 / アプリコード版 ${APP_INFO.codeVersion}`,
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
      `ボドゲ管理 診断 / アプリコード版 ${APP_INFO.codeVersion}`,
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
    const inspected = await zipBackup.inspect(file, {
      validateData: (data, manifest) => {
        const gamesToValidate = parseBackupGames(data.games, manifest.version, 2);
        storage.validateRelations(gamesToValidate, data.genres, {
          requireExplicitTypes: manifest.version === 2
        });
      }
    });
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

async function save(nextGames, nextGenres, expectedGenres, options = {}) {
  if (loadFailed) {
    message.textContent = loadErrorMessage;
    return false;
  }
  try {
    games = await storage.replace(nextGames, games, nextGenres, expectedGenres, options);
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

function formatPlayers(game) {
  return game.minPlayers === game.maxPlayers
    ? `${game.minPlayers}人専用`
    : `${game.minPlayers}〜${game.maxPlayers}人`;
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
    checkbox.disabled = loadFailed || busy ||
      (inputForm.elements.namedItem('gameType').value === 'expansion' &&
        inherited(inputForm, 'inheritRecommendedPlayers'));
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
    input.disabled = busy || loadFailed ||
      (inputForm.elements.namedItem('gameType').value === 'expansion' && inherited(inputForm, 'inheritGenres'));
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
  const gameType = editForm.elements.namedItem('gameType').value;
  const relationChanged = gameType !== gameTypeOf(editingGame) ||
    (gameType === 'expansion' && (
      editForm.elements.namedItem('baseGameId').value !== editingGame.baseGameId ||
      ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']
        .some(key => editForm.elements.namedItem(key).checked !== editingGame[key])));
  const selectedGenres = [...selectedGenreIds(editForm)].sort();
  const originalGenres = [...(editingGame.genreIds ?? [])].sort();
  const selectedPlayers = selectedRecommendedPlayers(editForm).sort((a, b) => a - b);
  const originalPlayers = [...(editingGame.recommendedPlayers ?? [])].sort((a, b) => a - b);
  return fieldsChanged || relationChanged || JSON.stringify(selectedGenres) !== JSON.stringify(originalGenres) ||
    JSON.stringify(selectedPlayers) !== JSON.stringify(originalPlayers) || editPhotoChange !== undefined;
}

function clearEdit() {
  editDialog.close();
  editingGame = null;
  editForm.reset();
  refreshExpansionForm(editForm);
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
  editForm.elements.namedItem('gameType').value = gameTypeOf(game);
  for (const key of ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']) {
    editForm.elements.namedItem(key).checked = gameTypeOf(game) !== 'expansion' || game[key] === true;
  }
  populateBaseGameSelect(editForm,
    gameTypeOf(game) === 'expansion' ? game.baseGameId : '', game.id);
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
  refreshExpansionForm(editForm, game.id);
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
  if (loadFailed || busy) return;
  const children = extensionsFor(game.id);
  if (children.length) {
    message.textContent = `「${game.title}」には拡張が紐づいているため削除できません。先に拡張の紐づけを変更してください: ${children.map(item => item.title).join('、')}`;
    return;
  }
  if (!confirm(`「${game.title}」を削除しますか？`)) return;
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
  } catch (error) {
    message.textContent = `ゲームの削除を保存できませんでした。${error.message || ''} ゲームと写真は保持しています。別のタブで変更された場合は再読み込みしてください。`;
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
  const isExpansion = gameTypeOf(game) === 'expansion';
  const inheritedLabel = (key, label) => `${label}${isExpansion && game[key] ? '（基本ゲームから引き継ぎ）' : ''}`;
  content.append(
    photo,
    element('span', `badge ${game.status}`, game.status === 'owned' ? '持っている' : '気になる'),
    element('span', 'badge game-type-badge', isExpansion ? '拡張セット' : '基本ゲーム'),
    element('h1', 'detail-title', game.title),
    element('p', 'details', `${inheritedLabel('inheritPlayers', '対応人数')}：${formatPlayers(game)}`),
    element('p', 'details', `${inheritedLabel('inheritRecommendedPlayers', 'おすすめ人数')}：${(game.recommendedPlayers ?? []).length ?
      [...game.recommendedPlayers].sort((a, b) => a - b).map(value => `${value}人`).join('・') : '未設定'}`),
    element('p', 'details', `${inheritedLabel('inheritMinutes', 'プレイ時間')}：${game.minutes} 分`),
    element('p', 'details game-genres', `${inheritedLabel('inheritGenres', 'ジャンル')}：${genreNames.length ? genreNames.join('・') : '未設定'}`));
  if (game.notes) content.append(element('p', 'notes detail-notes', game.notes));
  if (isExpansion) {
    const base = baseGameFor(game);
    const baseSection = element('section', 'detail-base-game', '');
    baseSection.append(element('h2', '', '必要な基本ゲーム'));
    if (base) {
      const link = element('button', 'secondary', base.title);
      link.type = 'button';
      link.addEventListener('click', () => openGameDetails(base));
      baseSection.append(link);
    } else {
      baseSection.append(element('p', 'details', '紐づけ先の基本ゲームが見つかりません。再読み込みしてください。'));
    }
    content.append(baseSection);
  } else {
    const children = BoardGameCatalog.sortGamesByName(extensionsFor(game.id));
    const section = element('section', 'detail-expansions', '');
    section.append(element('h2', '', `紐づけられた拡張（${children.length}件）`));
    const add = element('button', 'secondary', '拡張を登録する');
    add.type = 'button';
    add.disabled = loadFailed || busy;
    add.addEventListener('click', () => openExpansionRegistration(game.id));
    section.append(add);
    for (const child of children) {
      const row = element('article', 'expansion-row', '');
      const thumbnail = element('div', 'expansion-thumbnail', '⚄');
      if (attachPhoto(thumbnail, child, `${child.title}の写真`)) thumbnail.removeAttribute('aria-hidden');
      else thumbnail.setAttribute('aria-hidden', 'true');
      const info = element('div', 'expansion-row-info', '');
      const title = element('button', 'secondary expansion-link', child.title);
      title.type = 'button';
      title.addEventListener('click', () => openGameDetails(child));
      info.append(title,
        element('span', `badge ${child.status}`, child.status === 'owned' ? '持っている' : '気になる'));
      row.append(thumbnail, info);
      section.append(row);
    }
    content.append(section);
  }
  const favorite = document.querySelector('#detail-favorite');
  favorite.textContent = game.favorite === true ? '♥ お気に入り解除' : '♡ お気に入り登録';
  favorite.setAttribute('aria-pressed', String(game.favorite === true));
  favorite.disabled = loadFailed || busy;
  document.querySelector('#detail-edit').disabled = loadFailed || busy;
  document.querySelector('#detail-delete').disabled = loadFailed || busy;
}

function openExpansionRegistration(baseGameId) {
  const base = games.find(game => game.id === baseGameId && gameTypeOf(game) === 'base');
  if (!base) {
    message.textContent = '拡張を登録する前に、基本ゲームを先に登録してください。';
    return;
  }
  form.reset();
  clearNewPhoto();
  form.elements.namedItem('gameType').value = 'expansion';
  for (const key of ['inheritPlayers', 'inheritRecommendedPlayers', 'inheritMinutes', 'inheritGenres']) {
    form.elements.namedItem(key).checked = true;
  }
  populateBaseGameSelect(form, base.id);
  syncInheritedValues(form);
  refreshExpansionForm(form);
  refreshRecommendedPlayers(form);
  refreshGenreOptions(form);
  message.textContent = '';
  switchScreen('register');
}

function releaseUnusedPhotoUrls(visible) {
  const keep = new Map(visible.map(game => [game.id, game]));
  if (activeScreen === 'detail' && activeGameId) {
    const game = games.find(item => item.id === activeGameId);
    if (game) {
      keep.set(game.id, game);
      if (gameTypeOf(game) === 'base') {
        for (const child of extensionsFor(game.id)) keep.set(child.id, child);
      }
    }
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
  refreshExpansionForm(form);
  refreshExpansionForm(editForm, editingGame?.id ?? null);
  const playerValue = playerCount.value === '' ? null : Number(playerCount.value);
  const minutesValue = minutesMode.value === 'limit' && minutesLimit.value !== '' ?
    Number(minutesLimit.value) : null;
  const searchResults = BoardGameCatalog.sortGamesByName(BoardGameCatalog.filterGames(games, {
    query: search.value,
    status: filter.value,
    favoritesOnly: favoritesOnly.checked,
    includeExpansions: document.querySelector('#search-include-expansions').checked,
    playerMode: playerMode.value,
    playerCount: Number.isInteger(playerValue) && playerValue >= 1 ? playerValue : null,
    minutesLimit: Number.isInteger(minutesValue) && minutesValue >= 1 ? minutesValue : null,
    minutesCategory: minutesCategory.value,
    genreIds: selectedSearchGenreIds()
  }));
  const visible = activeScreen === 'search' ? searchResults :
    activeScreen === 'favorites' ? BoardGameCatalog.sortGamesByName(BoardGameCatalog.favoriteGames(games)) :
      activeScreen === 'home' ? BoardGameCatalog.sortGamesByName(BoardGameCatalog.baseGames(games)) : [];
  resultsHeading.textContent = activeScreen === 'search' ? '検索結果' :
    activeScreen === 'favorites' ? 'お気に入り' : 'マイコレクション';
  list.className = `games games--${viewMode}`;
  document.querySelector('#view-list').setAttribute('aria-pressed', String(viewMode === 'list'));
  document.querySelector('#view-cards').setAttribute('aria-pressed', String(viewMode === 'cards'));
  list.replaceChildren();
  const visibleCounts = BoardGameCatalog.countGameTypes(visible);
  const totalCounts = BoardGameCatalog.countGameTypes(games);
  document.querySelector('#count').textContent = activeScreen === 'home' ?
    `基本ゲーム ${totalCounts.base}件 / 拡張セット ${totalCounts.expansion}件` :
    `基本 ${visibleCounts.base}件 / 拡張 ${visibleCounts.expansion}件`;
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
    const isExpansion = gameTypeOf(game) === 'expansion';
    const childCount = isExpansion ? 0 : extensionsFor(game.id).length;
    const card = element('article', isExpansion ? 'card expansion-card' : 'card', '');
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
      body.append(element('span', 'badge game-type-badge', isExpansion ? '拡張セット' : '基本ゲーム'));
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
        element('p', 'details', `${formatPlayers(game)}　 /　 ${game.minutes} 分`));
      if (isExpansion) {
        body.append(element('p', 'details expansion-base-name', `基本ゲーム：${baseGameFor(game)?.title ?? '不明'}`));
      } else {
        body.append(element('p', 'details', `拡張：${childCount}件`));
      }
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
        element('span', 'badge game-type-badge', isExpansion ? '拡張セット' : '基本ゲーム'),
        title,
        element('p', 'details', `${formatPlayers(game)}　 /　 ${game.minutes} 分`));
      if (isExpansion) {
        body.append(element('p', 'details expansion-base-name', `基本ゲーム：${baseGameFor(game)?.title ?? '不明'}`));
      } else {
        body.append(element('p', 'details', `拡張：${childCount}件`));
      }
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
  const field = name => inputForm.elements.namedItem(name).value;
  const title = field('title').trim();
  const gameType = field('gameType') || 'base';
  if (!title) { notice.textContent = 'ゲーム名を入力してください。'; return; }
  const base = gameType === 'expansion' ?
    games.find(item => item.id === field('baseGameId') && gameTypeOf(item) === 'base') : null;
  if (gameType === 'expansion' && !base) {
    notice.textContent = '拡張セットを登録する前に、基本ゲームを先に登録して紐づけてください。';
    return;
  }
  const flags = gameType === 'expansion' ? {
    inheritPlayers: inherited(inputForm, 'inheritPlayers'),
    inheritRecommendedPlayers: inherited(inputForm, 'inheritRecommendedPlayers'),
    inheritMinutes: inherited(inputForm, 'inheritMinutes'),
    inheritGenres: inherited(inputForm, 'inheritGenres')
  } : null;
  const minPlayers = gameType === 'expansion' && flags.inheritPlayers ?
    base.minPlayers : Number(field('minPlayers'));
  const maxPlayers = gameType === 'expansion' && flags.inheritPlayers ?
    base.maxPlayers : Number(field('maxPlayers'));
  const recommendedPlayers = gameType === 'expansion' && flags.inheritRecommendedPlayers ?
    [...(base.recommendedPlayers ?? [])] : selectedRecommendedPlayers(inputForm);
  const genreIds = gameType === 'expansion' && flags.inheritGenres ?
    [...(base.genreIds ?? [])] : selectedGenreIds(inputForm);
  const minutes = gameType === 'expansion' && flags.inheritMinutes ?
    base.minutes : Number(field('minutes'));
  if (minPlayers > maxPlayers) { notice.textContent = '最多人数は最少人数以上にしてください。'; return; }
  const game = {
    id, title, minPlayers, maxPlayers, recommendedPlayers, genreIds, minutes,
    status: field('status'), notes: field('notes').trim(), gameType
  };
  if (gameType === 'expansion') Object.assign(game, { baseGameId: base.id, ...flags });
  if (!validRecommendedPlayers(game)) {
    notice.textContent = 'おすすめ人数は対応人数の範囲内の整数を重複なく選択してください。範囲外のチェックを外すか、対応人数を修正してください。';
    return;
  }
  if (!validGame(game)) { notice.textContent = '入力内容を確認してください。'; return; }
  try { storage.validateRelations(gameType === 'expansion' ? [base, game] : [game], genres); }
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
    const saved = await storage.update(game, editingGame, imageChange);
    const updated = saved.game;
    games = saved.games;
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
  } catch (error) {
    editMessage.textContent = `保存できませんでした。${error.message || ''} 入力内容は保持しています。別のタブで変更・削除した場合は、キャンセルして再読み込みしてください。`;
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
    refreshExpansionForm(form);
    message.textContent = `「${game.title}」を登録しました。`;
    clearNewPhoto();
    render();
    renderGenres();
  } catch (error) {
    message.textContent = `ゲームを保存できませんでした。${error.message || ''} ゲーム情報と写真は変更していません。保存容量やブラウザーの保存設定を確認してください。`;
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
document.querySelector('#search-include-expansions').addEventListener('change', render);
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
  document.querySelector('#search-include-expansions').checked = true;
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
      version: 3,
      sourceKey: storageKey,
      exportedAt: new Date().toISOString(),
      genres: snapshot.genres,
      games: saved.map(game => ({ ...game, gameType: game.gameType ?? 'base',
        favorite: game.favorite ?? false,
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
    if (!backup || backup.format !== 'boardgame-manager-backup' || ![1, 2, 3].includes(backup.version) ||
        backup.sourceKey !== storageKey || typeof backup.exportedAt !== 'string' ||
        !Number.isFinite(Date.parse(backup.exportedAt)) || !Array.isArray(backup.games)) {
      throw new Error('Invalid backup');
    }
    if (backup.version >= 2 && !Array.isArray(backup.genres)) throw new Error('Invalid genres');
    const restored = parseBackupGames(backup.games, backup.version, 3);
    // Validate the current storage again after the asynchronous file read.
    let current;
    try { current = await storage.snapshot(); } catch (error) { failStorage(); throw error; }
    // Legacy backups keep the current genre definitions; unknown IDs are never discarded.
    const restoredGenres = 'genres' in backup ? backup.genres : current.genres;
    storage.validateRelations(restored, restoredGenres, {
      requireExplicitTypes: backup.version === 3
    });
    if (!confirm(`現在の${current.games.length}件のゲームを、バックアップの${restored.length}件で置き換えます。${'genres' in backup ? 'ジャンル一覧もバックアップの内容で置き換えます。' : 'ジャンル一覧は現在の内容を保持します。'}写真はJSONに含まれず、この端末の写真データは削除しません。復元後はゲームIDと名前が一致する写真だけ表示し、一致しない写真も保持します。復元しますか？`)) {
      notice.textContent = '復元をキャンセルしました。現在のデータは変更していません。';
      return;
    }
    // Games and genres commit or roll back together.
    if (!await save(restored, restoredGenres, current.genres, {
      requireExplicitTypes: backup.version === 3
    })) {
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
      stageImage: (fileName, image) => storage.stageZipImage(jobId, fileName, image),
      validateData: (data, manifest) => {
        const gamesToValidate = parseBackupGames(data.games, manifest.version, 2);
        storage.validateRelations(gamesToValidate, data.genres, {
          requireExplicitTypes: manifest.version === 2
        });
      }
    });
    const restoredGames = parseBackupGames(imported.data.games, imported.manifest.version, 2);
    const restoredGenres = imported.data.genres;
    storage.validateRelations(restoredGames, restoredGenres, {
      requireExplicitTypes: imported.manifest.version === 2
    });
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
          photoCount: imported.manifest.photos.length,
          requireExplicitTypes: imported.manifest.version === 2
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

const publicExportOpenButton = document.querySelector('#public-export-open');
const publicExportDialog = document.querySelector('#public-export-dialog');
const publicExportCounts = document.querySelector('#public-export-counts');
const publicExportSize = document.querySelector('#public-export-size');
const publicExportDetails = document.querySelector('#public-export-details');
const publicExportGames = document.querySelector('#public-export-games');
const publicExportConsent = document.querySelector('#public-export-consent');
const publicExportApprove = document.querySelector('#public-export-approve');
const publicExportSave = document.querySelector('#public-export-save');
const publicExportCancel = document.querySelector('#public-export-cancel');
const publicExportDialogMessage = document.querySelector('#public-export-dialog-message');
const publicExportMessage = document.querySelector('#public-export-message');
let publicExportPlan = null;
let preparedPublicArchive = null;
let publicExportPhotoUrls = [];
let publicExportPreviewFailed = false;

function formatPublicExportSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clearPublicExportPreview() {
  for (const url of publicExportPhotoUrls) URL.revokeObjectURL(url);
  publicExportPhotoUrls = [];
  publicExportPlan = null;
  preparedPublicArchive = null;
  publicExportPreviewFailed = false;
  publicExportGames.replaceChildren();
  publicExportSave.hidden = true;
  publicExportApprove.hidden = false;
  publicExportApprove.disabled = true;
  publicExportConsent.checked = false;
}

function renderPublicExportGames(plan) {
  const gamesById = new Map(plan.games.map(game => [game.id, game]));
  const genresById = new Map(plan.genres.map(genre => [genre.id, genre]));
  const photosByGameId = new Map(plan.photos.map(photo => [photo.gameId, photo]));
  const fragment = document.createDocumentFragment();
  for (const game of plan.games) {
    const item = element('article', 'public-export-game');
    const content = document.createElement('div');
    const title = element('h3', '', game.title);
    const type = game.gameType === 'expansion' ? '拡張セット' : '基本ゲーム';
    const details = [
      type,
      formatPlayers(game),
      `おすすめ：${game.recommendedPlayers.length ? `${game.recommendedPlayers.join('・')}人` : '未設定'}`,
      `${game.minutes}分`,
      game.status === 'owned' ? '所有' : '気になる',
      game.favorite ? 'お気に入り' : 'お気に入りではない',
      `ジャンル：${game.genreIds.map(id => genresById.get(id)?.name ?? id).join('・') || 'なし'}`
    ];
    if (game.gameType === 'expansion') {
      details.push(`基本ゲーム：${gamesById.get(game.baseGameId)?.title ?? game.baseGameId}`);
      details.push(`引き継ぎ：${[
        game.inheritPlayers && '人数',
        game.inheritRecommendedPlayers && 'おすすめ人数',
        game.inheritMinutes && '時間',
        game.inheritGenres && 'ジャンル'
      ].filter(Boolean).join('・') || 'なし'}`);
    }
    content.append(title, element('p', '', details.join(' / ')),
      element('p', '', `メモ：${game.notes || '（なし）'}`));
    item.append(content);
    const photo = photosByGameId.get(game.id);
    if (photo) {
      const image = document.createElement('img');
      image.alt = `${game.title}の公開予定写真`;
      image.loading = 'lazy';
      const photoUrl = URL.createObjectURL(photo.blob);
      publicExportPhotoUrls.push(photoUrl);
      image.addEventListener('error', () => {
        publicExportPreviewFailed = true;
        publicExportDialogMessage.textContent = '写真のプレビューを表示できません。公開内容を確認できる状態で再試行してください。';
        publicExportConsent.checked = false;
        publicExportApprove.disabled = true;
      }, { once: true });
      image.src = photoUrl;
      item.append(image);
    }
    fragment.append(item);
  }
  publicExportGames.replaceChildren(fragment);
}

async function updatePublicExportPreview(snapshot, notice = '') {
  clearPublicExportPreview();
  const plan = await publicDataExport.prepare(snapshot);
  publicExportPlan = plan;
  const counts = plan.counts;
  publicExportCounts.textContent =
    `基本ゲーム ${counts.baseGames}件・拡張 ${counts.expansions}件・ジャンル ${counts.genres}件・写真 ${counts.photos}枚`;
  publicExportSize.textContent = `推定ファイル容量：約${formatPublicExportSize(plan.estimatedBytes)}（ZIP作成後に実際の容量を表示）`;
  publicExportDialogMessage.textContent = notice;
  publicExportDetails.open = false;
  publicExportApprove.hidden = false;
  publicExportSave.hidden = true;
  publicExportConsent.checked = false;
  publicExportApprove.disabled = true;
  if (!publicExportDialog.open) publicExportDialog.showModal();
}

async function readPublicExportSnapshot() {
  try { return await storage.zipSnapshot(); }
  catch (error) {
    failStorage();
    throw error;
  }
}

function closePublicExport(messageText) {
  if (publicExportDialog.open) publicExportDialog.close();
  clearPublicExportPreview();
  publicExportMessage.textContent = messageText;
}

publicExportDetails.addEventListener('toggle', () => {
  if (publicExportDetails.open && publicExportPlan && !publicExportGames.childElementCount) {
    try { renderPublicExportGames(publicExportPlan); }
    catch {
      publicExportPreviewFailed = true;
      publicExportDialogMessage.textContent = '写真のプレビューを表示できません。内容を確認できる状態で再試行してください。';
      publicExportConsent.checked = false;
      publicExportApprove.disabled = true;
    }
  }
});

publicExportOpenButton.addEventListener('click', async () => {
  if (busy || loadFailed) return;
  setBusy(true);
  publicExportMessage.textContent = '公開予定の情報と写真を読み取り、検証しています…';
  try {
    const snapshot = await readPublicExportSnapshot();
    await updatePublicExportPreview(snapshot);
    publicExportMessage.textContent = '';
  } catch (error) {
    publicExportMessage.textContent = zipErrorText(error,
      '公開内容を確認できませんでした。ゲーム情報・写真・空き容量を確認してください。既存データは変更していません。');
  } finally { setBusy(false); }
});

publicExportConsent.addEventListener('change', () => {
  publicExportApprove.disabled = !publicExportConsent.checked || !publicExportPlan ||
    publicExportPreviewFailed || busy;
});

publicExportApprove.addEventListener('click', async () => {
  if (busy || loadFailed || !publicExportPlan || !publicExportConsent.checked) return;
  const plan = publicExportPlan;
  setBusy(true);
  publicExportApprove.disabled = true;
  publicExportCancel.disabled = true;
  publicExportConsent.disabled = true;
  publicExportDialogMessage.textContent = '内容の変更がないか確認してから、公開用ZIPを作成しています…';
  try {
    const current = await readPublicExportSnapshot();
    if (current.revision !== plan.revision) {
      await updatePublicExportPreview(current,
        'プレビュー後にゲーム情報が変更されました。新しい内容を確認し、もう一度承認してください。');
      return;
    }
    const archive = await publicDataExport.create(plan);
    const afterCreate = await readPublicExportSnapshot();
    if (afterCreate.revision !== plan.revision) {
      await updatePublicExportPreview(afterCreate,
        'ZIP作成中にゲーム情報が変更されました。新しい内容を確認し、もう一度承認してください。');
      return;
    }
    preparedPublicArchive = archive;
    publicExportApprove.hidden = true;
    publicExportSave.hidden = false;
    publicExportSize.textContent = `作成したZIPの容量：${formatPublicExportSize(archive.blob.size)}`;
    publicExportDialogMessage.textContent =
      'ZIPを作成しました。まだインターネットには公開されていません。続けて共有・保存してください。';
  } catch (error) {
    publicExportDialogMessage.textContent = zipErrorText(error,
      '公開用ZIPを作成できませんでした。既存データは変更していません。写真形式・保存容量・ブラウザー設定を確認してください。');
    publicExportApprove.disabled = !publicExportConsent.checked;
  } finally {
    publicExportCancel.disabled = false;
    publicExportConsent.disabled = false;
    setBusy(false);
  }
});

publicExportSave.addEventListener('click', async () => {
  if (busy || loadFailed || !preparedPublicArchive) return;
  const archive = preparedPublicArchive;
  let sharing;
  try {
    const file = new File([archive.blob], archive.fileName, { type: 'application/zip' });
    if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
      sharing = navigator.share({ files: [file], title: '閲覧用の公開データ' });
    }
  } catch { sharing = null; }
  setBusy(true);
  publicExportSave.disabled = true;
  publicExportCancel.disabled = true;
  try {
    if (sharing) {
      try {
        await sharing;
        closePublicExport('公開用ZIPを共有シートへ渡しました。保存先を選択してください。');
        return;
      } catch (error) {
        if (error?.name === 'AbortError') {
          publicExportDialogMessage.textContent = '共有をキャンセルしました。作成済みZIPは保持しています。';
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
    closePublicExport('公開用ZIPの保存を開始しました。公開するには、別途公開先へアップロードしてください。');
  } catch (error) {
    publicExportDialogMessage.textContent = zipErrorText(error,
      'ZIPを保存できませんでした。端末の空き容量とブラウザーの保存設定を確認してください。');
  } finally {
    publicExportSave.disabled = false;
    publicExportCancel.disabled = false;
    setBusy(false);
  }
});

publicExportCancel.addEventListener('click', () => {
  if (!busy) closePublicExport('公開用データの書き出しをキャンセルしました。ゲーム・写真は変更していません。');
});

publicExportDialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
  else closePublicExport('公開用データの書き出しをキャンセルしました。ゲーム・写真は変更していません。');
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
  if (readGuideState() === null) {
    if (storage.databaseExisted || legacyInstallMarker || games.length > 0) {
      saveGuideState('existing-user');
    } else openGuide();
  }
}).catch(failStorage).finally(() => setBusy(false));
