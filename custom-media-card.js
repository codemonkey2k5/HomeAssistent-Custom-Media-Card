const RETRY_BACKOFF_MS = 60000;
const BROWSE_PAGE_SIZE = 48;
const QUEUE_PAGE_SIZE = 50;
const BROWSE_CACHE_FRESH_MS = 20000;
const BROWSE_CACHE_MAX_MS = 600000;
const READY_WAIT_MS = 20000;
const GONE_MS = 20000;
const VOLUME_PENDING_MS = 5000;
const SKIP_THROTTLE_MS = 700;
const START_LEVEL = 0.2;
const PLAY_FROM_MAX = 500;
const UNIVERSAL_GROUP_MODEL = 'Universal Group';
const ACTIVE_STATES = ['playing', 'paused', 'buffering'];
const SELECTED_KEY = 'custom-media-card:selected';
const MIX_KEY = 'custom-media-card:speakers';
const SELECT_EVENT = 'custom-media-card-select';
const SHARED_EVENT = 'custom-media-card-shared';
const FEATURE_SEEK = 2;
const FEATURE_VOLUME_SET = 4;
const FEATURE_VOLUME_MUTE = 8;
const FEATURE_PREVIOUS = 16;
const FEATURE_NEXT = 32;
const FEATURE_STOP = 4096;
const FEATURE_CLEAR_PLAYLIST = 8192;
const FEATURE_SHUFFLE = 32768;
const FEATURE_REPEAT = 262144;
const FEATURE_GROUPING = 524288;

const _sharedState = new Map();
function _sharedFor(key) {
  let v = _sharedState.get(key);
  if (!v) {
    v = { pausedAt: null, userStopped: false, stoppedAt: 0 };
    _sharedState.set(key, v);
  }
  return v;
}
function _tellCards() {
  window.dispatchEvent(new Event(SHARED_EVENT));
}

const _browseCache = new Map();
const _seenBrowsers = new Map();
const _entityRegistryCache = new WeakMap();

function _errorText(err) {
  const m = (err && err.message) || (err && err.error && err.error.message) || String(err || 'Action failed');
  const text = String(m).trim().replace(/[.!?]+$/, '');
  return text + '.';
}

function _groupLevel(members) {
  let max = 0;
  for (const m of members) {
    const v = m && m.volume != null ? m.volume : 0;
    if (v > max) max = v;
  }
  return max;
}

function _groupVolumes(members, level) {
  const vols = members.filter((m) => m && m.volume !== null && m.volume !== undefined);
  const max = vols.reduce((a, b) => Math.max(a, b.volume), 0);
  return vols.map((m) => [m.id, max > 0 ? Math.min(1, (m.volume / max) * level) : level]);
}

class ActionQueue {
  constructor(onChange) {
    this._tail = Promise.resolve();
    this._running = 0;
    this._onChange = onChange || (() => {});
  }
  get busy() {
    return this._running > 0;
  }
  add(fn) {
    this._running++;
    this._onChange();
    const p = this._tail.then(fn, fn);
    this._tail = p.catch(() => undefined).finally(() => {
      this._running--;
      this._onChange();
    });
    return p;
  }
}

const BROWSE_TABS = [
  ['artists', 'Artists', 'artist'],
  ['albums', 'Albums', 'album'],
  ['songs', 'Songs', 'track'],
  ['playlists', 'Playlists', 'playlist'],
  ['radio', 'Radio', 'radio'],
];

const SORT_OPTIONS = [
  ['sort_name', 'A to Z'],
  ['timestamp_added_desc', 'Recently added'],
  ['last_played_desc', 'Recently played'],
  ['play_count_desc', 'Most played'],
  ['random', 'Random'],
];

const STATE_LABELS = {
  playing: 'Playing',
  paused: 'Paused',
  idle: 'Idle',
  off: 'Off',
  on: 'On',
  buffering: 'Buffering',
};

const DEMO_STATE = {
  entity_id: 'media_player.living_room',
  state: 'playing',
  attributes: {
    friendly_name: 'Living Room',
    media_title: 'Midnight Echoes',
    media_artist: 'Lumen Drift',
    media_album_name: 'Synthwave Sessions',
    source: 'Music Queue',
    app_name: 'Media Player',
    volume_level: 0.65,
    is_volume_muted: false,
    shuffle: true,
    repeat: 'all',
    media_duration: 258,
    media_position: 102,
    group_members: ['media_player.living_room', 'media_player.kitchen'],
    supported_features: 1048575,
  },
};

const DEMO_OTHER = {
  entity_id: 'media_player.kitchen',
  state: 'playing',
  attributes: {
    friendly_name: 'Kitchen',
    volume_level: 0.45,
    supported_features: 1048575,
  },
};

const SVG_MUSIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
const SVG_HOME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>';
const SVG_SORT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h14M3 12h10M3 18h6M19 8v10M16 15l3 3 3-3"/></svg>';
const SVG_MORE = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';

class CustomMediaCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._hass = null;
    this._config = {
      entity: '',
      layout: 'auto',
      title: 'MUSIC',
      subtitle: '',
      show_artwork: true,
      show_seek: true,
      show_volume: true,
    };
    this._selectedEntity = null;
    this._selectedFromLastTime = false;
    this._goneSince = null;
    this._chosenSpeakers = [];
    this._hasSavedChosen = false;
    this._rendered = false;
    this._lastSig = '';
    this._tickTimer = null;
    this._searchTimer = null;
    this._msgTimer = null;
    this._volTimer = null;
    this._volClearTimer = null;
    this._volLast = 0;
    this._sweepTimer = null;
    this._postPlayTimer = null;
    this._holdTimer = null;
    this._holdFired = false;
    this._draggingVol = false;
    this._draggingSeek = false;
    this._draggingFsSeek = false;
    this._draggingFsVol = false;
    this._pendingVolume = null;
    this._pendingVol = new Map();
    this._waiting = false;
    this._stopping = false;
    this._message = '';
    this._lastSkipAt = -Infinity;
    this._actions = new ActionQueue(() => {
      if (this._rendered) this._update();
      if (this._overlayOpen) {
        this._renderFsNowPlaying();
        this._renderFsSide();
        if (this._fsTab === 'speakers') this._renderFsCenter();
      }
    });

    this._overlayOpen = false;
    this._fsTab = 'browse';
    this._entryId = null;
    this._entryFailAt = 0;
    this._entryInFlight = false;

    this._browseTab = 'playlists';
    this._browseSource = 'all';
    this._browseSort = 'sort_name';
    this._browseQuery = '';
    this._browseScope = 'all';
    this._browseItems = [];
    this._browseResults = null;
    this._browseMore = false;
    this._browseLoading = false;
    this._browseStale = false;
    this._browseError = '';
    this._browseToken = 0;
    this._browseFailAt = new Map();
    this._detailStack = [];
    this._detailToken = 0;
    this._menuUri = null;

    this._queueData = null;
    this._queueItems = [];
    this._queueMore = false;
    this._queueLoading = false;
    this._queueError = '';
    this._queueToken = 0;
    this._queueInFlight = null;
    this._queueFailAt = new Map();
    this._lastQueueKey = '';

    this._boundKeydown = (e) => {
      if (e.key !== 'Escape' || !this._overlayOpen) return;
      if (this._menuUri) { this._menuUri = null; this._renderFsCenter(); return; }
      this._closeOverlay();
    };
    this._boundOtherSelect = (e) => {
      const d = e && e.detail;
      if (!d || d.from === this) return;
      if (d.id !== undefined && this._selectedEntity !== d.id) {
        this._selectedEntity = d.id || null;
        this._selectedFromLastTime = false;
        this._goneSince = null;
      }
      if (Array.isArray(d.chosen)) {
        this._chosenSpeakers = d.chosen.slice();
        this._hasSavedChosen = true;
      }
      this._lastSig = '';
      if (this._rendered) this._update();
      if (this._overlayOpen) this._syncOverlayOnHass();
    };
    this._boundShared = () => {
      this._lastSig = '';
      if (this._rendered) this._update();
      if (this._overlayOpen) {
        this._renderFsNowPlaying();
        this._renderFsSide();
        if (this._fsTab === 'speakers') this._renderFsCenter();
      }
    };
  }

  static getConfigElement() {
    return document.createElement('custom-media-card-editor');
  }

  static getStubConfig() {
    return {
      layout: 'auto',
      show_artwork: true,
      show_seek: true,
      show_volume: true,
    };
  }

  _sharedKey() {
    return MIX_KEY + ':' + ((this._config && (this._config.entity || this._config.title)) || 'default');
  }

  get _userStopped() {
    return _sharedFor(this._sharedKey()).userStopped;
  }

  set _userStopped(v) {
    const sh = _sharedFor(this._sharedKey());
    if (sh.userStopped === v) return;
    sh.userStopped = v;
    if (v) sh.stoppedAt = Date.now();
    _tellCards();
  }

  get _stoppedAt() {
    return _sharedFor(this._sharedKey()).stoppedAt;
  }

  get _pausedAt() {
    return _sharedFor(this._sharedKey()).pausedAt;
  }

  set _pausedAt(v) {
    _sharedFor(this._sharedKey()).pausedAt = v;
    _tellCards();
    try {
      const k = this._sharedKey() + ':paused';
      if (v) sessionStorage.setItem(k, JSON.stringify(v));
      else sessionStorage.removeItem(k);
    } catch (_) {}
  }

  _restorePersisted() {
    try {
      const sel = localStorage.getItem(SELECTED_KEY);
      if (sel) {
        this._selectedEntity = sel;
        this._selectedFromLastTime = true;
      }
      const raw = localStorage.getItem(MIX_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this._chosenSpeakers = parsed.filter((x) => typeof x === 'string');
          this._hasSavedChosen = true;
        }
      }
      const paused = JSON.parse(sessionStorage.getItem(this._sharedKey() + ':paused') || 'null');
      if (paused && typeof paused.pos === 'number' && !_sharedFor(this._sharedKey()).pausedAt) {
        _sharedFor(this._sharedKey()).pausedAt = paused;
      }
    } catch (_) {}
  }

  setConfig(config) {
    const raw = config || {};
    const layout = ['auto', 'wide', 'compact', 'stacked'].includes(raw.layout) ? raw.layout : 'auto';
    this._config = {
      entity: raw.entity || raw.primary || '',
      layout,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'MUSIC',
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle.trim() : '',
      show_artwork: raw.show_artwork !== false,
      show_seek: raw.show_seek !== false,
      show_volume: raw.show_volume !== false,
    };
    this._lastSig = '';
    if (!this._rendered) this._renderShell();
    this._applyLayoutClasses();
    this._update();
  }

  getCardSize() {
    return this._config.layout === 'stacked' ? 5 : 3;
  }

  getGridOptions() {
    if (this._config.layout === 'stacked') return { columns: 6, rows: 6, min_columns: 3, min_rows: 1 };
    if (this._config.layout === 'compact') return { columns: 9, rows: 4, min_columns: 3, min_rows: 1 };
    return { columns: 12, rows: 7, min_columns: 3, min_rows: 1 };
  }

  connectedCallback() {
    if (!this._rendered) this._renderShell();
    this._restorePersisted();
    window.addEventListener(SELECT_EVENT, this._boundOtherSelect);
    window.addEventListener(SHARED_EVENT, this._boundShared);
    if (!this._tickTimer) this._tickTimer = setInterval(() => this._tickProgress(), 1000);
    this._applyLayoutClasses();
    this._update();
    this._watchSize();
  }

  disconnectedCallback() {
    window.removeEventListener(SELECT_EVENT, this._boundOtherSelect);
    window.removeEventListener(SHARED_EVENT, this._boundShared);
    for (const k of ['_tickTimer', '_searchTimer', '_msgTimer', '_volTimer', '_volClearTimer', '_sweepTimer', '_postPlayTimer', '_holdTimer']) {
      if (this[k]) {
        if (k === '_tickTimer') clearInterval(this[k]);
        else clearTimeout(this[k]);
        this[k] = null;
      }
    }
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    this._closeOverlay();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._rendered) this._renderShell();
    this._reconcileState();
    const sig = this._sig();
    if (sig !== this._lastSig) {
      this._lastSig = sig;
      this._update();
      if (this._overlayOpen) this._syncOverlayOnHass();
    }
  }

  _reconcileState() {
    if (!this._hass || !this._hass.states) return;
    const scan = this._scanPlayers();
    this._noteBrowsers(scan.all);
    this._forgetGoneSelection(scan);
    const t = this._resolveTarget(scan).target;
    if (this._userStopped && !this._stopping && t && (!ACTIVE_STATES.includes(t.state) || Date.now() - this._stoppedAt > 40000)) {
      this._userStopped = false;
    }
    if (this._pendingVol.size) {
      const now = Date.now();
      let changed = false;
      for (const [id, p] of this._pendingVol) {
        const s = this._st(id);
        const cur = s && s.attributes && typeof s.attributes.volume_level === 'number' ? s.attributes.volume_level : null;
        if (!s || this._isUnavailable(s) || (cur !== null && Math.abs(cur - p.level) < 0.015) || now - p.at > VOLUME_PENDING_MS) {
          this._pendingVol.delete(id);
          changed = true;
        }
      }
      if (changed) this._lastSig = '';
      clearTimeout(this._sweepTimer);
      if (this._pendingVol.size) {
        this._sweepTimer = setTimeout(() => {
          this._sweepTimer = null;
          if (!this.isConnected) return;
          this._reconcileState();
          if (this._overlayOpen) {
            this._renderFsSide();
            if (this._fsTab === 'speakers') this._renderFsCenter();
          }
        }, 1000);
      }
    }
  }

  _forgetGoneSelection(scan) {
    const id = this._selectedEntity;
    if (!id) return;
    const st = this._hass && this._hass.states ? this._hass.states[id] : null;
    const listed = scan.visible.some((s) => s.id === id) || (scan.mixGroup && scan.mixGroup.id === id);
    if (listed) {
      this._goneSince = null;
      return;
    }
    if (!st) {
      this._clearSelection();
      return;
    }
    if (!this._goneSince) this._goneSince = Date.now();
    if (Date.now() - this._goneSince > GONE_MS) this._clearSelection();
  }

  _clearSelection() {
    this._goneSince = null;
    this._selectedEntity = null;
    try { localStorage.removeItem(SELECTED_KEY); } catch (_) {}
  }

  _selectPlayer(id) {
    this._selectedFromLastTime = false;
    if (!id) {
      this._clearSelection();
      return;
    }
    this._goneSince = null;
    const changed = this._selectedEntity !== id;
    this._selectedEntity = id;
    try { localStorage.setItem(SELECTED_KEY, id); } catch (_) {}
    if (changed) {
      window.dispatchEvent(new CustomEvent(SELECT_EVENT, { detail: { id, from: this } }));
    }
  }

  _saveChosen(ids, broadcast = true) {
    this._chosenSpeakers = Array.from(new Set(ids.filter((x) => typeof x === 'string' && x)));
    this._hasSavedChosen = true;
    try { localStorage.setItem(MIX_KEY, JSON.stringify(this._chosenSpeakers)); } catch (_) {}
    if (broadcast) {
      window.dispatchEvent(new CustomEvent(SELECT_EVENT, {
        detail: { id: this._selectedEntity, chosen: this._chosenSpeakers.slice(), from: this },
      }));
    }
  }

  _isPickerPreview() {
    if (this._hass && this._hass.states) {
      if (this._config.entity && this._hass.states[this._config.entity]) return false;
      if (this._scanPlayers().visible.length > 0) return false;
    }
    let node = this;
    for (let i = 0; i < 12 && node; i++) {
      if (node.tagName && node.tagName.toLowerCase().includes('card-picker')) return true;
      node = node.parentNode || node.host;
    }
    return !this._hass || !this._hass.states;
  }

  _isMaPlayer(st, id) {
    const reg = id && this._hass && this._hass.entities ? this._hass.entities[id] : null;
    if (reg && reg.platform === 'music_assistant') return true;
    const a = st && st.attributes ? st.attributes : {};
    return a.mass_player_type !== undefined || Boolean(a.active_queue);
  }

  _speakerKind(st) {
    const t = st && st.attributes ? st.attributes.mass_player_type : null;
    if (t === 'player' || t === 'stereo_pair' || t === 'group') return t;
    return 'other';
  }

  _speakerObj(id) {
    const st = this._hass && this._hass.states ? this._hass.states[id] || null : null;
    if (!st) return null;
    const reg = this._hass && this._hass.entities ? this._hass.entities[id] : null;
    const deviceId = (reg && reg.device_id) || null;
    const dev = deviceId && this._hass && this._hass.devices ? this._hass.devices[deviceId] : null;
    const areaId = (reg && reg.area_id) || (dev && dev.area_id) || null;
    const a = st.attributes || {};
    const vol = typeof a.volume_level === 'number' ? a.volume_level : null;
    const members = Array.isArray(a.group_members) ? a.group_members.slice() : [];
    return {
      id,
      name: a.friendly_name || id.replace(/^media_player./, '').replace(/_/g, ' '),
      state: st.state,
      available: !this._isUnavailable(st),
      kind: this._speakerKind(st),
      areaId,
      deviceId,
      model: (dev && dev.model) || '',
      volume: vol,
      muted: Boolean(a.is_volume_muted),
      members,
      features: Number(a.supported_features) || 0,
      entity: st,
    };
  }

  _disambiguate(list) {
    const counts = new Map();
    for (const s of list) counts.set(s.name, (counts.get(s.name) || 0) + 1);
    for (const s of list) {
      if ((counts.get(s.name) || 0) < 2) continue;
      const q = String((s.entity.attributes && s.entity.attributes.active_queue) || '');
      if (s.kind === 'stereo_pair') s.name = s.name + ' (stereo pair)';
      else if (s.kind === 'group') s.name = s.name + ' (group)';
      else if (q.startsWith('media_player.')) s.name = s.name + ' (through HA)';
      else s.name = s.name + ' (' + s.id.split('.')[1] + ')';
    }
  }

  _scanPlayers() {
    if (!this._hass || !this._hass.states) {
      return { all: [], visible: [], hidden: [], mixGroup: null };
    }
    const allIds = Object.keys(this._hass.states).filter((id) => id.startsWith('media_player.'));
    const maIds = allIds.filter((id) => this._isMaPlayer(this._hass.states[id], id));
    const poolIds = maIds.length > 0 ? maIds : allIds;
    if (this._config.entity && this._hass.states[this._config.entity] && !poolIds.includes(this._config.entity)) {
      poolIds.unshift(this._config.entity);
    }
    const all = poolIds.map((id) => this._speakerObj(id)).filter(Boolean);
    this._disambiguate(all);

    const entities = this._hass.entities || {};
    const hidden = [];
    const candidates = [];
    for (const s of all) {
      if (entities[s.id] && entities[s.id].hidden) hidden.push({ speaker: s, reason: 'hidden_in_ha' });
      else if (!s.available) hidden.push({ speaker: s, reason: 'unavailable' });
      else candidates.push(s);
    }

    const coveredBy = new Map();
    for (const s of all) {
      if (s.kind !== 'stereo_pair' || !s.available || (entities[s.id] && entities[s.id].hidden)) continue;
      for (const m of s.members) {
        if (m !== s.id && !coveredBy.has(m)) coveredBy.set(m, s.id);
      }
    }

    let visible = [];
    for (const s of candidates) {
      const pairId = coveredBy.get(s.id);
      if (pairId) hidden.push({ speaker: s, reason: 'pair_member', pairId });
      else visible.push(s);
    }

    const univGroups = all.filter((s) => s.available && s.kind === 'group' && s.model === UNIVERSAL_GROUP_MODEL && (s.features & FEATURE_GROUPING) === FEATURE_GROUPING);
    const mixGroup = univGroups.length === 1 ? univGroups[0] : null;
    if (mixGroup) visible = visible.filter((s) => s.id !== mixGroup.id);

    visible.sort((a, b) => a.name.localeCompare(b.name));
    return { all, visible, hidden, mixGroup };
  }

  _leaderOf(speaker, candidates) {
    if (!speaker) return null;
    if (speaker.kind === 'group') return speaker;
    if (speaker.members.filter((m) => m !== speaker.id).length) return speaker;
    for (const c of candidates) {
      if (c.id === speaker.id || !c.available) continue;
      if (!c.members.includes(speaker.id)) continue;
      if (c.kind === 'group' && !ACTIVE_STATES.includes(c.state)) continue;
      if (c.kind === 'player' && c.members.filter((m) => m !== c.id).length === 0) continue;
      return c;
    }
    return speaker;
  }

  _togetherIds(leader) {
    if (!leader) return [];
    if (leader.kind === 'group') return leader.members.filter((m) => m !== leader.id);
    const rest = leader.members.filter((m) => m !== leader.id);
    return [leader.id].concat(rest);
  }

  _resolveTarget(scan) {
    const sc = scan || this._scanPlayers();
    if (sc.mixGroup) {
      const ids = this._togetherIds(sc.mixGroup);
      const known = new Map(sc.all.map((s) => [s.id, s]));
      const mixQ = sc.mixGroup.entity.attributes && sc.mixGroup.entity.attributes.active_queue;
      if (mixQ) {
        for (const s of sc.visible) {
          if (!ids.includes(s.id) && ACTIVE_STATES.includes(s.state) && s.entity.attributes && s.entity.attributes.active_queue === mixQ) {
            ids.push(s.id);
          }
        }
      }
      const members = ids.map((id) => known.get(id) || this._speakerObj(id)).filter((s) => s && s.available);
      return { scan: sc, target: sc.mixGroup, members };
    }
    const visible = sc.visible;
    const byId = (id) => (id ? visible.find((s) => s.id === id) : null);
    let base = byId(this._selectedEntity);
    if (!base) {
      base =
        byId(this._config.entity) ||
        visible.find((s) => s.state === 'playing') ||
        visible.find((s) => s.state === 'paused') ||
        visible.find((s) => s.state === 'idle' && s.kind !== 'group') ||
        visible.find((s) => s.kind !== 'group') ||
        visible[0] ||
        null;
    }
    const target = base ? this._leaderOf(base, sc.all) : null;
    const known = new Map(sc.all.map((s) => [s.id, s]));
    const ids = target ? this._togetherIds(target) : [];
    const members = ids.map((id) => known.get(id) || this._speakerObj(id)).filter((s) => s && s.available);
    return { scan: sc, target, members };
  }

  _discoverPlayers() {
    if (this._isPickerPreview()) return [DEMO_STATE.entity_id, DEMO_OTHER.entity_id];
    const sc = this._scanPlayers();
    if (sc.visible.length) {
      const ids = sc.visible.map((s) => s.id);
      ids.sort((a, b) => {
        if (a === this._config.entity) return -1;
        if (b === this._config.entity) return 1;
        const sa = this._st(a);
        const sb = this._st(b);
        const rank = (s) => (s && s.state === 'playing' ? 0 : s && s.state === 'paused' ? 1 : 2);
        const dr = rank(sa) - rank(sb);
        if (dr !== 0) return dr;
        return this._speakerName(a, sa).localeCompare(this._speakerName(b, sb));
      });
      return ids;
    }
    return sc.hidden.map((h) => h.speaker.id);
  }

  _activeEntityId() {
    if (this._isPickerPreview()) return DEMO_STATE.entity_id;
    const { target } = this._resolveTarget();
    if (target) return target.id;
    const players = this._discoverPlayers();
    return players[0] || this._config.entity || '';
  }

  _st(id) {
    if (this._isPickerPreview()) return id === DEMO_OTHER.entity_id ? DEMO_OTHER : DEMO_STATE;
    return this._hass && this._hass.states ? this._hass.states[id] || null : null;
  }

  _sig() {
    if (this._isPickerPreview()) return 'demo';
    const players = this._discoverPlayers();
    const parts = [this._activeEntityId(), this._config.layout, this._fit || 'full'];
    for (const id of players) {
      const s = this._st(id);
      if (!s) {
        parts.push(id + ':none');
        continue;
      }
      const a = s.attributes || {};
      parts.push([
        id, s.state, a.media_title || '', a.media_artist || '', a.media_album_name || '',
        a.entity_picture_local || a.entity_picture || '',
        a.volume_level != null ? Math.round(Number(a.volume_level) * 100) : '',
        a.is_volume_muted ? 1 : 0, a.shuffle ? 1 : 0, a.repeat || '',
        a.media_duration || 0, Math.floor(Number(a.media_position) || 0),
        a.media_position_updated_at || '',
        Array.isArray(a.group_members) ? a.group_members.join(',') : '',
      ].join('|'));
    }
    return parts.join(';');
  }

  _call(service, data) {
    if (this._isPickerPreview() || !this._hass || !data || !data.entity_id) return Promise.resolve();
    const { entity_id, ...rest } = data;
    return Promise.resolve(this._hass.callService('media_player', service, rest, { entity_id }));
  }

  _fmtSec(sec) {
    const n = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(n / 60);
    const s = n % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  _speakerName(id, st) {
    if (st && st.attributes && st.attributes.friendly_name) return String(st.attributes.friendly_name);
    return String(id || '').replace(/^media_player./, '').replace(/_/g, ' ');
  }

  _isUnavailable(st) {
    return !st || st.state === 'unavailable' || st.state === 'unknown';
  }

  _subtitleText(st) {
    if (this._config.subtitle) return this._config.subtitle;
    if (!st) return 'No player';
    const a = st.attributes || {};
    return a.friendly_name || a.app_name || 'Media Player';
  }

  _hasFeature(st, bit) {
    if (this._isPickerPreview()) return true;
    const f = Number(st && st.attributes && st.attributes.supported_features);
    if (!Number.isFinite(f)) return true;
    return (f & bit) !== 0;
  }

  _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  _artistText(item) {
    if (!item) return '';
    if (Array.isArray(item.artists) && item.artists.length) {
      return item.artists.map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean).join(', ');
    }
    return item.artist || '';
  }

  _imgHtml(url, fallbackSvg) {
    const fb = fallbackSvg || SVG_MUSIC;
    if (!url) return fb;
    return fb + '<img src="' + this._esc(url) + '" alt="" loading="lazy" onerror="this.remove()">';
  }

  _watchSize() {
    if (this._ro || typeof ResizeObserver === 'undefined') {
      this._measureFit();
      return;
    }
    this._ro = new ResizeObserver(() => this._measureFit());
    this._ro.observe(this);
    const cell = this._sizedCell();
    if (cell) this._ro.observe(cell);
    this._measureFit();
  }

  _sizedCell() {
    let n = this.parentElement;
    for (let i = 0; n && i < 6; i++) {
      if (n.classList && n.classList.contains('fit-rows')) return n;
      if (n.parentElement) n = n.parentElement;
      else {
        const root = n.getRootNode && n.getRootNode();
        n = root && root.host ? root.host : null;
      }
    }
    return null;
  }

  _heightImposed() {
    let n = this;
    for (let i = 0; n && i < 4; i++) {
      if (n !== this && n.classList && n.classList.contains('fit-rows')) return true;
      const inl = n.style;
      const fixed = (v) => Boolean(v) && v !== 'auto' && !/%\s*$/.test(v);
      if (inl && (fixed(inl.height) || fixed(inl.maxHeight))) return true;
      if (n !== this) {
        const cs = getComputedStyle(n);
        if (cs.display === 'grid' && cs.gridTemplateRows && cs.gridTemplateRows !== 'none') {
          if (cs.alignItems === 'stretch' || getComputedStyle(this).height !== 'auto') {
            const parentH = n.getBoundingClientRect().height;
            if (Math.abs(parentH - this.getBoundingClientRect().height) < 2 && n.children.length === 1) return true;
          }
        }
      }
      if (n.parentElement) n = n.parentElement;
      else {
        const root = n.getRootNode && n.getRootNode();
        n = root && root.host ? root.host : null;
      }
    }
    return false;
  }

  _measureFit() {
    if (!this._rendered) return;
    const r = this.getBoundingClientRect();
    const w = Math.round(r.width);
    let h = Math.round(r.height);
    if (!w || !h) return;
    const cell = this._sizedCell();
    const imposed = Boolean(cell) || this._heightImposed();
    if (cell) {
      const ch = Math.round(cell.getBoundingClientRect().height);
      if (ch > 0) {
        h = ch;
        if (Math.abs(ch - r.height) > 1) this.style.height = ch + 'px';
      }
    } else if (this._filledFromCell) {
      this.style.height = this._filledFromCell;
      this._filledFromCell = null;
      h = Math.round(this.getBoundingClientRect().height) || h;
    }
    if (cell && this._filledFromCell === undefined) this._filledFromCell = this.style.height || '';
    let fit = 'full';
    if (imposed && h < 100) fit = 'strip';
    else if (w < 640 && imposed && h >= 300) fit = 'narrow';
    else if (w < 420 && !imposed) fit = 'narrow';
    else if ((imposed && h < 180) || w < 640) fit = 'compact';
    if (fit === this._fit && w === this._fitW && h === this._fitH) return;
    this._fit = fit;
    this._fitW = w;
    this._fitH = h;
    this._applyLayoutClasses();
    this._lastSig = '';
    this._update();
  }

  _canShowInlineSpeakers() {
    const fit = this._fit || 'full';
    if (this._config.layout === 'compact' || fit === 'strip' || fit === 'compact') return false;
    const players = this._discoverPlayers();
    if (players.length === 0) return false;
    if (this._fitW && this._fitW < 640 && this._config.layout !== 'stacked') return false;
    const imposed = Boolean(this._sizedCell()) || this._heightImposed();
    if (imposed && this._fitH) {
      const needed = 28 + players.length * 40;
      if (needed > this._fitH - 18) return false;
    }
    return true;
  }

  _applyLayoutClasses() {
    if (!this._rendered) return;
    const panel = this.shadowRoot.getElementById('panel');
    if (!panel) return;
    const fit = this._fit || 'full';
    const showSpk = this._canShowInlineSpeakers();
    panel.className = 'panel layout-' + (this._config.layout === 'auto' ? 'wide' : this._config.layout) + ' fit-' + fit +
      (this._config.show_artwork ? '' : ' no-art') +
      (showSpk ? '' : ' no-spk');
    if (this._fitW) {
      panel.classList.toggle('fit-w-sm', this._fitW < 560);
      panel.classList.toggle('fit-w-xs', this._fitW < 400);
      panel.classList.toggle('fit-h-sm', this._fitH < 140);
    }
    const art = this.shadowRoot.getElementById('art');
    const seek = this.shadowRoot.getElementById('seek-row');
    const vol = this.shadowRoot.getElementById('vol-row');
    const spk = this.shadowRoot.getElementById('spk-col');
    if (art) art.hidden = !this._config.show_artwork;
    if (seek) seek.hidden = !this._config.show_seek;
    if (vol) vol.hidden = !this._config.show_volume;
    if (spk) spk.hidden = !showSpk;
  }

  _renderShell() {
    this._rendered = true;
    this.shadowRoot.innerHTML = `
      <style>

        *, *::before, *::after { box-sizing: border-box; }
        svg { display: block; pointer-events: none; }
        :host {
          display: block;
          width: 100%;
          height: 100%;
          min-height: 0;
          margin: 0;
          padding: 0;
          box-sizing: border-box;
          overflow: visible;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
          color: #f1f5f9;
          container-type: inline-size;
        }
        .panel {
          position: relative;
          width: 100%;
          height: 100%;
          min-height: 0;
          box-sizing: border-box;
          overflow: visible;
          background: linear-gradient(160deg, #0f192d, #0a1222);
          border: 1px solid rgba(148, 163, 184, 0.16);
          border-radius: 16px;
          box-shadow: 0 8px 26px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.04);
          display: grid;
          grid-template-columns: 112px minmax(0, 1fr) 256px;
          gap: 12px;
          padding: 9px 14px;
          align-items: center;
        }
        .panel.no-art { grid-template-columns: minmax(0, 1fr) 256px; }
        .panel.no-spk { grid-template-columns: 112px minmax(0, 1fr); }
        .panel.no-art.no-spk { grid-template-columns: minmax(0, 1fr); }

        .panel.layout-stacked {
          grid-template-columns: minmax(0, 1fr);
          gap: 12px;
          padding: 14px 16px;
          align-items: stretch;
        }
        .panel.layout-stacked .art {
          width: 104px;
          height: 104px;
          min-height: 104px;
          aspect-ratio: 1 / 1;
          justify-self: center;
        }
        .panel.layout-stacked .art .artFallback {
          padding: 6px;
          gap: 5px;
        }
        .panel.layout-stacked .art svg.fbIcon {
          width: 40px;
          height: 40px;
        }
        .panel.layout-stacked .art .tag {
          font-size: 8.5px;
          letter-spacing: 0.04em;
          white-space: normal;
        }
        .panel.layout-stacked .spk {
          border-left: none;
          border-top: 1px solid rgba(148, 163, 184, 0.14);
          padding-left: 0;
          padding-top: 10px;
        }
        .panel.layout-stacked .trans {
          flex-wrap: wrap;
          row-gap: 8px;
        }
        .panel.layout-stacked .trans .volRow {
          flex: 1 1 100%;
          max-width: none;
          margin-left: 0;
          padding-top: 2px;
        }

        .art {
          width: 112px;
          aspect-ratio: 1 / 1;
          height: auto;
          max-height: 100%;
          align-self: center;
          border-radius: 14px;
          background: radial-gradient(circle at 40% 30%, #1e3a5f, #0b1a30 70%);
          border: 1px solid rgba(56, 189, 248, 0.3);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 8px;
          box-shadow: 0 0 24px rgba(56, 189, 248, 0.12);
          position: relative;
          overflow: hidden;
          cursor: pointer;
          transition: border-color 0.15s ease, transform 0.15s ease;
        }
        .art[hidden] { display: none; }
        .art:hover { border-color: rgba(56, 189, 248, 0.65); transform: translateY(-1px); }
        .art img {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .art .artFallback {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 10px;
          text-align: center;
        }
        .art svg.fbIcon { width: 58px; height: 58px; }
        .art .tag {
          white-space: nowrap;
          font-size: 11px;
          font-weight: 800;
          letter-spacing: 0.11em;
          color: #7dd3fc;
          text-transform: uppercase;
          line-height: 1.25;
        }

        .mMain {
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-self: center;
          min-width: 0;
          min-height: 0;
          max-height: 100%;
          gap: 8px;
        }
        .mTop {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          min-width: 0;
        }
        .ptitle {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 15px;
          font-weight: 800;
          letter-spacing: 0.11em;
          text-transform: uppercase;
          color: #e2e8f0;
          white-space: nowrap;
          min-width: 0;
        }
        .ptitle .bar {
          width: 4px;
          height: 18px;
          flex: 0 0 4px;
          border-radius: 3px;
          background: #38bdf8;
          box-shadow: 0 0 10px rgba(56, 189, 248, 0.8);
        }
        .ptitle .sub {
          font-size: 13.5px;
          font-weight: 600;
          letter-spacing: 0.02em;
          text-transform: none;
          color: #94a3b8;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mRight {
          display: flex;
          align-items: center;
          gap: 8px;
          flex: 0 0 auto;
        }
        .mState {
          font-size: 12.5px;
          font-weight: 800;
          letter-spacing: 0.11em;
          color: #94a3b8;
          white-space: nowrap;
        }
        .mState.playing { color: #38bdf8; }
        .mState.paused { color: #fbbf24; }

        .mInfo { min-width: 0; }
        .mTitle {
          font-size: 27px;
          font-weight: 800;
          line-height: 1.12;
          color: #f8fafc;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mSub {
          font-size: 15px;
          font-weight: 600;
          color: #cbd5e1;
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .seek {
          display: flex;
          align-items: center;
          gap: 9px;
          font-size: 12.5px;
          font-weight: 700;
          color: #94a3b8;
          font-variant-numeric: tabular-nums;
        }
        .seek[hidden] { display: none; }
        .rangeWrap {
          flex: 1;
          display: flex;
          align-items: center;
          min-width: 0;
        }
        input[type="range"].slider {
          -webkit-appearance: none;
          appearance: none;
          width: 100%;
          min-width: 0;
          height: 6px;
          border-radius: 5px;
          background: rgba(148, 163, 184, 0.22);
          outline: none;
          cursor: pointer;
        }
        input[type="range"].slider:disabled {
          opacity: 0.45;
          cursor: default;
        }
        input[type="range"].slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 14px;
          height: 14px;
          border-radius: 50%;
          background: #f8fafc;
          box-shadow: 0 0 8px rgba(255, 255, 255, 0.55);
          cursor: pointer;
        }
        input[type="range"].slider.seekSlider::-webkit-slider-thumb {
          width: 12px;
          height: 12px;
          background: #38bdf8;
          box-shadow: 0 0 8px rgba(56, 189, 248, 0.8);
        }

        .trans {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: nowrap;
          min-width: 0;
          max-width: 100%;
          overflow: visible;
        }
        .tb {
          width: 36px;
          height: 36px;
          min-width: 36px;
          min-height: 36px;
          max-width: 36px;
          max-height: 36px;
          flex: 0 0 36px;
          aspect-ratio: 1 / 1;
          border-radius: 50%;
          padding: 0;
          margin: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(30, 41, 59, 0.82);
          border: 1px solid rgba(148, 163, 184, 0.22);
          color: #e2e8f0;
          cursor: pointer;
          position: relative;
          transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;
        }
        .tb:hover:not(:disabled) { background: rgba(51, 65, 85, 0.92); border-color: rgba(148, 163, 184, 0.45); color: #ffffff; }
        .tb:active:not(:disabled) { transform: scale(0.95); }
        .tb:disabled { opacity: 0.35; cursor: default; }
        .tb.active { background: rgba(56, 189, 248, 0.2); border-color: rgba(56, 189, 248, 0.65); color: #7dd3fc; }
        .tb svg { width: 17px; height: 17px; }
        .tb .repOne {
          position: absolute;
          font-size: 9px;
          font-weight: 900;
          bottom: 4px;
          right: 5px;
          line-height: 1;
          color: #7dd3fc;
        }
        .tb.play {
          width: 44px;
          height: 44px;
          min-width: 44px;
          min-height: 44px;
          max-width: 44px;
          max-height: 44px;
          flex: 0 0 44px;
          background: linear-gradient(135deg, #38bdf8, #0ea5e9);
          color: #06121f;
          border-color: rgba(125, 211, 252, 0.85);
          box-shadow: 0 0 20px rgba(56, 189, 248, 0.45);
        }
        .tb.play:hover:not(:disabled) { filter: brightness(1.08); color: #06121f; }
        .tb.play svg { width: 22px; height: 22px; }

        .trans .volRow {
          display: flex;
          align-items: center;
          gap: 7px;
          margin-left: auto;
          flex: 1 1 120px;
          min-width: 104px;
          max-width: 220px;
          padding-top: 0;
        }
        .trans .volRow[hidden] { display: none; }
        .trans .volRow .rangeWrap { min-width: 24px; flex: 1 1 auto; }
        .trans .volBtn {
          width: 26px;
          height: 26px;
          min-width: 26px;
          min-height: 26px;
          flex: 0 0 26px;
          border-radius: 50%;
          padding: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: 1px solid transparent;
          color: #cbd5e1;
          cursor: pointer;
        }
        .trans .volBtn:hover:not(:disabled) { border-color: rgba(56, 189, 248, 0.5); color: #ffffff; }
        .trans .volBtn:disabled { opacity: 0.35; cursor: default; }
        .trans .volBtn.muted { color: #fb7185; border-color: rgba(244, 63, 94, 0.55); background: rgba(244, 63, 94, 0.14); }
        .trans .volBtn svg { width: 17px; height: 17px; }
        .trans .volPct {
          font-size: 14px;
          font-weight: 800;
          color: #e2e8f0;
          min-width: 34px;
          text-align: right;
          font-variant-numeric: tabular-nums;
        }

        .spk {
          border-left: 1px solid rgba(148, 163, 184, 0.14);
          padding-left: 14px;
          display: flex;
          flex-direction: column;
          justify-content: center;
          align-self: center;
          max-height: 100%;
          gap: 8px;
          min-width: 0;
        }
        .spk[hidden] { display: none; }
        .spkH {
          font-size: 12px;
          font-weight: 800;
          letter-spacing: 0.12em;
          color: #94a3b8;
          text-transform: uppercase;
        }
        .sp {
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 8px 10px;
          border-radius: 11px;
          background: rgba(15, 23, 42, 0.7);
          border: 1px solid rgba(148, 163, 184, 0.16);
          cursor: pointer;
          transition: border-color 0.15s ease, background 0.15s ease;
          min-width: 0;
        }
        .sp:hover { border-color: rgba(56, 189, 248, 0.4); background: rgba(30, 41, 59, 0.75); }
        .sp.on { border-color: rgba(56, 189, 248, 0.5); background: rgba(56, 189, 248, 0.11); }
        .sp .nm {
          font-size: 14.5px;
          font-weight: 700;
          color: #f1f5f9;
          flex: 1;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sp .vv {
          font-size: 13.5px;
          font-weight: 800;
          color: #cbd5e1;
          font-variant-numeric: tabular-nums;
          flex: 0 0 auto;
        }
        .sp .add {
          width: 24px;
          height: 24px;
          border-radius: 7px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(30, 41, 59, 0.9);
          border: 1px solid rgba(56, 189, 248, 0.3);
          color: #7dd3fc;
          font-weight: 800;
          font-size: 16px;
          flex: 0 0 auto;
          padding: 0;
          cursor: pointer;
        }
        .sp .add:hover { background: rgba(56, 189, 248, 0.2); color: #ffffff; }
        .sp svg { width: 18px; height: 18px; color: #7dd3fc; flex: 0 0 auto; }


.panel.fit-compact .art {
          width: auto;
          height: calc(100% - 4px);
          max-height: 104px;
          aspect-ratio: 1 / 1;
          align-self: center;
        }
        .panel.fit-compact .art svg.fbIcon { width: 34px; height: 34px; }
        .panel.fit-compact .mMain { gap: 4px; justify-content: center; }
        .panel.fit-compact .mTitle { font-size: 18px; }
        .panel.fit-compact .mSub { font-size: 13px; margin-top: 0; }
        .panel.fit-compact .spk { display: none; }
        .panel.fit-compact .trans { gap: 5px; flex-wrap: nowrap; }
        .panel.fit-compact .tb { width: 32px; height: 32px; min-width: 32px; min-height: 32px; max-width: 32px; max-height: 32px; flex-basis: 32px; }
        .panel.fit-compact .tb.play { width: 40px; height: 40px; min-width: 40px; min-height: 40px; max-width: 40px; max-height: 40px; flex-basis: 40px; }
        .panel.layout-wide.fit-compact.fit-h-sm,
        .panel.layout-wide.no-spk.fit-compact.fit-h-sm { padding-top: 4px; padding-bottom: 4px; }
        .panel.fit-compact.fit-h-sm .mMain { gap: 2px; }
        .panel.layout-wide.fit-compact.fit-h-sm .tb { width: 30px; height: 30px; min-width: 30px; min-height: 30px; max-width: 30px; max-height: 30px; flex-basis: 30px; }
        .panel.layout-wide.fit-compact.fit-h-sm .tb.play { width: 36px; height: 36px; min-width: 36px; min-height: 36px; max-width: 36px; max-height: 36px; flex-basis: 36px; }
        .panel.layout-wide.fit-compact.fit-h-sm .mTitle { font-size: 16px; }
        .panel.layout-wide.fit-compact.fit-h-sm .mSub { font-size: 12px; }
        .panel.fit-compact.fit-h-sm .mTop .ptitle,
        .panel.fit-compact.fit-h-sm .mState { display: none; }
        .panel.fit-compact.fit-h-sm .mTop { display: none; }
        .panel.fit-compact.fit-w-sm #b-shuf,
        .panel.fit-compact.fit-w-sm #b-rep,
        .panel.fit-compact.fit-w-sm #b-stop { display: none; }
        .panel.fit-compact.fit-w-xs .seek,
        .panel.fit-compact.fit-w-xs #b-browse,
        .panel.fit-compact.fit-w-xs #b-queue,
        .panel.fit-compact.fit-w-sm .volRow { display: none; }
        .panel.fit-compact .trans { min-width: 0; }
        .panel.fit-compact .trans .volRow { margin-left: 8px; flex: 0 1 180px; max-width: 180px; }
        .panel.fit-compact .mMain { overflow: hidden; }
        .panel.fit-compact .mTitle,
        .panel.fit-compact .mSub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .panel.fit-compact.fit-w-sm .ptitle .sub { display: none; }
        .panel.fit-compact .art .tag { font-size: 7.5px; letter-spacing: 0.02em; }
        .panel.fit-compact.fit-h-sm .art .tag { display: none; }


        .mTitle { cursor: pointer; }
        .panel.fit-strip { padding-right: 16px !important;
          display: flex;
          flex-direction: row;
          align-items: center;
          gap: 8px;
          padding: 4px 8px;
          overflow: hidden;
          border-radius: 12px;
        }
        .panel.fit-strip .art {
          width: auto;
          height: calc(100% - 2px);
          max-height: 84px;
          aspect-ratio: 1 / 1;
          flex: 0 0 auto;
          border-radius: 8px;
        }
        .panel.fit-strip .art .tag,
        .panel.fit-strip .art .artFallback { gap: 0; padding: 2px; }
        .panel.fit-strip .art .tag { display: none; }
        .panel.fit-strip .art svg.fbIcon { width: 24px; height: 24px; }
        .panel.fit-strip .mMain {
          flex: 1 1 auto;
          flex-direction: row;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .panel.fit-strip .mTop { display: flex; margin: 0; flex: 0 0 auto; }
        .panel.fit-strip .mTop .ptitle,
        .panel.fit-strip .mState { display: none; }
        .panel.fit-strip .mMain { flex-wrap: nowrap; }
        .panel.fit-strip.fit-w-xs .mTop { display: none; }
        .panel.fit-strip .mInfo { flex: 1 1 150px; min-width: 110px; }
        .panel.fit-strip .mTitle { font-size: 14px; line-height: 1.2; }
        .panel.fit-strip .mSub { font-size: 12px; margin-top: 0; }
        .panel.fit-strip .seek { flex: 2 1 160px; min-width: 0; }
        .panel.fit-strip .trans { flex: 0 0 auto; gap: 4px; flex-wrap: nowrap; }
        .panel.fit-strip .tb { width: 30px; height: 30px; min-width: 30px; min-height: 30px; max-width: 30px; max-height: 30px; flex-basis: 30px; }
        .panel.fit-strip .tb.play { width: 36px; height: 36px; min-width: 36px; min-height: 36px; max-width: 36px; max-height: 36px; flex-basis: 36px; }
        .panel.fit-strip .spk { display: none; }
        .panel.fit-strip #b-shuf,
        .panel.fit-strip #b-rep,
        .panel.fit-strip #b-stop { display: none; }
        .panel.fit-strip.fit-w-sm .seek,
        .panel.fit-strip.fit-w-sm #b-browse,
        .panel.fit-strip.fit-w-sm #b-queue { display: none; }
        .panel.fit-strip.fit-w-sm .volRow { display: none; }
        .panel.fit-strip.fit-w-xs .mInfo { min-width: 0; }
        .panel.fit-strip.fit-w-xs #b-prev,
        .panel.fit-strip.fit-w-xs #b-next,
        .panel.fit-strip.fit-w-xs .mSub { display: none; }

        .panel.fit-narrow {
          display: flex;
          flex-direction: column;
          align-items: stretch;
          gap: 8px;
          padding: 10px;
          overflow: hidden;
        }
        .panel.fit-narrow .art {
          align-self: center;
          order: 0;
        }
        .panel.fit-narrow .mMain { flex: 0 0 auto; max-height: none; }
        .panel.fit-narrow .spk { flex: 0 1 auto; min-height: 0; overflow: hidden; justify-content: flex-start; }
        .panel.fit-narrow .sp { padding-top: 4px; padding-bottom: 4px; }
        .panel.fit-narrow .spk { gap: 4px; }
        .panel.fit-narrow .mMain { gap: 4px; }
        .panel.fit-narrow .spk { display: flex; flex-direction: column; align-items: stretch; align-self: stretch; width: 100%; box-sizing: border-box; border-left: none; border-top: 1px solid rgba(148, 163, 184, 0.14); padding-left: 0; padding-top: 8px; overflow: visible; }
        .panel.fit-narrow .sp { width: 100%; box-sizing: border-box; }
        .panel.fit-narrow .art { width: 72px; height: 72px; min-height: 72px; aspect-ratio: 1 / 1; }
        .panel.fit-narrow .art .tag { display: none; }
        .panel.fit-narrow .trans { flex-wrap: wrap; justify-content: center; gap: 5px; }
        .panel.fit-narrow .tb { width: 32px; height: 32px; min-width: 32px; min-height: 32px; max-width: 32px; max-height: 32px; flex-basis: 32px; }
        .panel.fit-narrow .tb.play { width: 40px; height: 40px; min-width: 40px; min-height: 40px; max-width: 40px; max-height: 40px; flex-basis: 40px; }
        .panel.fit-narrow .volRow { flex: 1 1 100%; max-width: none; margin-left: 0; }
        .panel.fit-narrow .mTitle { font-size: 18px; }

        .fs-overlay {
          position: fixed;
          inset: 0;
          z-index: 9999;
          background: #141416;
          color: #f3f4f6;
          display: flex;
          flex-direction: column;
          font-family: inherit;
          -webkit-font-smoothing: antialiased;
        }
        .fs-overlay[hidden] { display: none !important; }
        .fs-topbar {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 10px 18px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07);
          background: #18181b;
          flex: 0 0 auto;
        }
        .fs-topbar-title { font-size: 17px; font-weight: 600; color: #f4f4f5; }
        .fs-head {
          display: flex;
          align-items: center;
          gap: 16px;
          padding: 8px 18px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          background: #141416;
          flex: 0 0 auto;
        }
        .fs-back {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 36px;
          height: 36px;
          border-radius: 50%;
          border: 0;
          background: transparent;
          color: #f3f4f6;
          font: inherit;
          cursor: pointer;
          padding: 0;
        }
        .fs-back:hover { background: rgba(255, 255, 255, 0.1); }
        .fs-back svg { width: 20px; height: 20px; }
        .fs-brand {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          font-size: 15px;
          font-weight: 700;
          color: #f8fafc;
        }
        .fs-brand svg { width: 20px; height: 20px; color: #f59e0b; }
        .fs-tabs {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px;
          border-radius: 12px;
          background: rgba(255, 255, 255, 0.06);
        }
        .fs-tab {
          height: 32px;
          padding: 0 14px;
          border: 0;
          border-radius: 8px;
          background: transparent;
          color: #a1a1aa;
          font: inherit;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .fs-tab:hover { color: #f4f4f5; }
        .fs-tab.on { background: #27272a; color: #ffffff; }
        .fs-head-grow { flex: 1; }
        .fs-body {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          overflow: hidden;
        }
        .fs-np {
          width: 344px;
          flex: 0 0 344px;
          padding: 16px 18px;
          border-right: 1px solid rgba(255, 255, 255, 0.08);
          display: flex;
          flex-direction: column;
          gap: 12px;
          overflow-y: auto;
        }
        .fs-art {
          width: 100%;
          aspect-ratio: 1 / 1;
          border-radius: 12px;
          overflow: hidden;
          background: #232327;
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #71717a;
          flex: 0 0 auto;
        }
        .fs-art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .fs-art svg { width: 56px; height: 56px; opacity: 0.6; }
        .fs-np-state { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #a1a1aa; }
        .fs-np-state.playing { color: #f59e0b; }
        .fs-np-title { font-size: 20px; font-weight: 700; line-height: 1.25; color: #ffffff; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .fs-np-artist { font-size: 13.5px; font-weight: 600; color: #f59e0b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-np-album { font-size: 12.5px; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-seek-wrap { display: flex; flex-direction: column; gap: 5px; }
        .fs-range {
          -webkit-appearance: none;
          appearance: none;
          width: 100%;
          height: 5px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.16);
          outline: none;
          cursor: pointer;
          margin: 0;
        }
        .fs-range::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 13px;
          height: 13px;
          border-radius: 50%;
          background: #f4f4f5;
          cursor: pointer;
          border: 0;
        }
        .fs-range::-moz-range-thumb {
          width: 13px;
          height: 13px;
          border-radius: 50%;
          background: #f4f4f5;
          cursor: pointer;
          border: 0;
        }
        .fs-seek-times { display: flex; justify-content: space-between; font-size: 11.5px; color: #a1a1aa; font-variant-numeric: tabular-nums; }
        .fs-trans { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 4px; }
        .fs-trans2 { display: flex; align-items: center; justify-content: center; gap: 16px; }
        .fs-btn {
          width: 38px;
          height: 38px;
          border-radius: 50%;
          border: 0;
          background: transparent;
          color: #e4e4e7;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          position: relative;
          padding: 0;
        }
        .fs-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); }
        .fs-btn:disabled { opacity: 0.35; cursor: default; }
        .fs-btn.on { color: #f59e0b; }
        .fs-btn svg { width: 20px; height: 20px; }
        .fs-btn.play { width: 46px; height: 46px; background: #f59e0b; color: #111113; }
        .fs-btn.play:hover:not(:disabled) { background: #fbbf24; }
        .fs-btn.play svg { width: 24px; height: 24px; }
        .fs-rep-one { position: absolute; font-size: 9px; font-weight: 800; bottom: 5px; right: 5px; color: #f59e0b; }
        .fs-vol { display: flex; align-items: center; gap: 10px; color: #a1a1aa; }
        .fs-vol svg { width: 17px; height: 17px; flex: 0 0 auto; }
        .fs-info {
          background: #1e1e22;
          border-radius: 12px;
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 12.5px;
        }
        .fs-label { font-size: 11px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: #71717a; margin-bottom: 2px; }
        .fs-irow { display: flex; gap: 10px; }
        .fs-irow span:first-child { width: 58px; flex: 0 0 58px; color: #a1a1aa; }
        .fs-irow span:last-child { flex: 1; min-width: 0; color: #f4f4f5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .fs-next { border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 8px; margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
        .fs-next-t { font-weight: 600; color: #f4f4f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-next-a { font-size: 12px; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

        .fs-mini {
          display: none;
          align-items: center;
          gap: 10px;
          padding: 10px 16px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          background: #18181b;
          flex: 0 0 auto;
        }
        .fs-mini-art { width: 44px; height: 44px; border-radius: 8px; overflow: hidden; background: #232327; position: relative; flex: 0 0 44px; display: flex; align-items: center; justify-content: center; color: #71717a; }
        .fs-mini-art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .fs-mini-meta { flex: 1; min-width: 0; }
        .fs-mini-t { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-mini-a { font-size: 12px; color: #f59e0b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

        .fs-center {
          flex: 1 1 auto;
          min-width: 0;
          min-height: 0;
          display: flex;
          flex-direction: column;
          padding: 16px 20px;
          overflow: hidden;
        }
        .fs-side {
          width: 344px;
          flex: 0 0 344px;
          padding: 16px 18px;
          border-left: 1px solid rgba(255, 255, 255, 0.08);
          overflow-y: auto;
        }
        .fs-side[hidden] { display: none !important; }

        .fs-search {
          display: flex;
          align-items: center;
          gap: 10px;
          height: 42px;
          padding: 0 14px;
          border-radius: 21px;
          background: #232327;
          color: #a1a1aa;
          flex: 0 0 auto;
          margin-bottom: 12px;
        }
        .fs-search svg { width: 18px; height: 18px; flex: 0 0 auto; }
        .fs-search input {
          flex: 1;
          min-width: 0;
          border: 0;
          background: transparent;
          color: #f4f4f5;
          font: inherit;
          font-size: 14px;
          outline: none;
        }
        .fs-search-clear {
          border: 0;
          background: transparent;
          color: #a1a1aa;
          cursor: pointer;
          font-size: 16px;
          padding: 4px;
        }
        .fs-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; flex: 0 0 auto; }
        .fs-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 14px; flex: 0 0 auto; }
        .fs-from { font-size: 12.5px; color: #a1a1aa; margin-right: 2px; }
        .fs-chip {
          height: 34px;
          padding: 0 14px;
          border-radius: 999px;
          border: 1px solid rgba(255, 255, 255, 0.1);
          background: #222226;
          color: #e4e4e7;
          font: inherit;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .fs-chip:hover { background: #2c2c31; }
        .fs-chip.on {
          background: rgba(245, 158, 11, 0.16);
          border-color: rgba(245, 158, 11, 0.65);
          color: #fbbf24;
        }
        .fs-chip.solid { background: #f59e0b; border-color: #f59e0b; color: #111113; }
        .fs-chip.solid:hover { background: #fbbf24; }
        .fs-chip.sm { height: 28px; padding: 0 12px; font-size: 12px; }
        .fs-sort {
          margin-left: auto;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          color: #d4d4d8;
          font-size: 13px;
        }
        .fs-sort svg { width: 16px; height: 16px; color: #a1a1aa; }
        .fs-sort select {
          border: 0;
          background: transparent;
          color: #e4e4e7;
          font: inherit;
          font-size: 13px;
          cursor: pointer;
          outline: none;
        }
        .fs-sort option { background: #1e1e22; color: #f4f4f5; }

        .fs-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-right: 4px; }
        .fs-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
          gap: 16px 14px;
        }
        .fs-tile {
          border: 0;
          background: transparent;
          color: inherit;
          text-align: left;
          padding: 0;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 7px;
          min-width: 0;
        }
        .fs-tile:hover .fs-tart { transform: scale(1.02); }
        .fs-tart {
          width: 100%;
          aspect-ratio: 1 / 1;
          border-radius: 10px;
          overflow: hidden;
          background: #232327;
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #71717a;
          transition: transform 0.14s ease;
        }
        .fs-tart.round { border-radius: 50%; }
        .fs-tart img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .fs-tart svg { width: 34px; height: 34px; opacity: 0.65; }
        .fs-tname { font-size: 13px; font-weight: 600; color: #f4f4f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-tsub { font-size: 12px; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

        .fs-rows { display: flex; flex-direction: column; gap: 6px; }
        .fs-browse-rows { gap: 0; }
        .fs-browse-rows .fs-row { gap: 8px; padding: 0; border-radius: 0; background: transparent; border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
        .fs-browse-rows .fs-row:hover { background: rgba(255, 255, 255, 0.04); }
        .fs-browse-rows .fs-rmain { gap: 10px; min-height: 52px; }
        .fs-browse-rows .fs-rart { width: 36px; height: 36px; flex-basis: 36px; border-radius: 4px; }
        .fs-browse-rows .fs-rname { font-size: 13px; font-weight: 400; }
        .fs-browse-rows .fs-rsub { font-size: 11.5px; }
        .fs-browse-rows .fs-row.current { background: transparent; }
        .fs-browse-rows .fs-row.current .fs-rname { color: #f59e0b; }
        .fs-browse-rows [data-menu] { width: 36px; height: 36px; min-width: 36px; background: transparent; border: 0; box-shadow: none; }
        .fs-row {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 10px 12px;
          border-radius: 10px;
          background: #1d1d21;
          position: relative;
        }
        .fs-row:hover { background: #242429; }
        .fs-row.now { box-shadow: inset 0 0 0 1.5px rgba(245, 158, 11, 0.75); background: rgba(245, 158, 11, 0.08); }
        .fs-rnum { width: 24px; text-align: right; font-size: 12px; color: #71717a; flex: 0 0 24px; font-variant-numeric: tabular-nums; }
        .fs-rmain {
          flex: 1;
          min-width: 0;
          border: 0;
          background: transparent;
          color: inherit;
          display: flex;
          align-items: center;
          gap: 12px;
          text-align: left;
          cursor: pointer;
          padding: 0;
          font: inherit;
        }
        .fs-rart { width: 48px; height: 48px; border-radius: 6px; overflow: hidden; background: #27272c; position: relative; flex: 0 0 48px; display: flex; align-items: center; justify-content: center; color: #71717a; }
        .fs-rart img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .fs-rart svg { width: 20px; height: 20px; }
        .fs-rtext { flex: 1; min-width: 0; }
        .fs-rname { font-size: 13.5px; font-weight: 600; color: #f4f4f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-rsub { font-size: 12px; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-rdur { font-size: 12px; color: #a1a1aa; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
        .fs-menu {
          position: absolute;
          right: 10px;
          top: calc(100% - 2px);
          z-index: 30;
          background: #27272c;
          border: 1px solid rgba(255, 255, 255, 0.14);
          border-radius: 10px;
          padding: 4px;
          min-width: 164px;
          box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
          display: flex;
          flex-direction: column;
        }
        .fs-menu button {
          border: 0;
          background: transparent;
          color: #f4f4f5;
          font: inherit;
          font-size: 13px;
          padding: 8px 10px;
          border-radius: 7px;
          text-align: left;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .fs-menu button:hover { background: rgba(255, 255, 255, 0.09); }

        .fs-dhead { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
        .fs-dart { width: 64px; height: 64px; border-radius: 8px; overflow: hidden; background: #232327; position: relative; flex: 0 0 64px; display: flex; align-items: center; justify-content: center; color: #71717a; }
        .fs-dart.round { border-radius: 50%; }
        .fs-dart img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .fs-dtext { flex: 1; min-width: 140px; }
        .fs-dname { font-size: 16px; font-weight: 500; color: #e1e1e1; }
        .fs-dsub { font-size: 12px; color: #9b9b9b; }
        .fs-dact { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .fs-dact .fs-chip { height: 44px; border: 0; border-radius: 22px; background: rgba(255, 255, 255, 0.1); font-weight: 500; gap: 8px; }
        .fs-dact .fs-chip.ghost { background: transparent; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); color: #9b9b9b; }
        .fs-dact .fs-chip.solid { background: #f59e0b; color: #1b1206; }
        .fs-dact svg, #fs-d-back svg { width: 18px; height: 18px; }

        .fs-group { margin-bottom: 22px; }
        .fs-ghead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
        .fs-gname { font-size: 15px; font-weight: 700; color: #f4f4f5; }
        .fs-more { margin: 16px auto 4px; display: flex; }

        .fs-qhead { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; flex: 0 0 auto; }
        .fs-qtitle { font-size: 16px; font-weight: 700; color: #ffffff; }
        .fs-qsub { font-size: 12.5px; color: #a1a1aa; }
        .fs-qsec { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #71717a; margin: 10px 0 4px; }

        .fs-rooms { display: flex; flex-direction: column; gap: 16px; }
        .fs-rhead { cursor: pointer; display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; color: #e4e4e7; margin-bottom: 8px; }
        .fs-rhead.on { color: #f59e0b; }
        .fs-rhead svg { width: 18px; height: 18px; opacity: 0.8; }
        .fs-stiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 10px; }
        .fs-stile {
          border-radius: 12px;
          background: #1e1e22;
          border: 1px solid rgba(255, 255, 255, 0.08);
          padding: 10px 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .fs-stile.on {
          background: rgba(245, 158, 11, 0.1);
          border-color: rgba(245, 158, 11, 0.65);
        }
        .fs-stop { display: flex; align-items: flex-start; gap: 8px; }
        .fs-spick {
          flex: 1;
          min-width: 0;
          border: 0;
          background: transparent;
          color: inherit;
          text-align: left;
          padding: 0;
          cursor: pointer;
          font: inherit;
        }
        .fs-snm { font-size: 14px; font-weight: 700; color: #f4f4f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fs-stile.on .fs-snm { color: #fbbf24; }
        .fs-ssub { font-size: 12px; color: #a1a1aa; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
        .fs-stag { font-size: 10.5px; padding: 1px 6px; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.12); color: #a1a1aa; }
        .fs-stile.pending { opacity: 0.65; }
        .fs-list.stale, .fs-results.stale { opacity: 0.45; pointer-events: none; transition: opacity 150ms ease; }
        .fs-row.current { background: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.35); }
        .toast, .fs-toast {
          position: absolute;
          left: 50%;
          bottom: 14px;
          transform: translateX(-50%);
          z-index: 20;
          max-width: calc(100% - 28px);
          padding: 8px 14px;
          border-radius: 10px;
          font-size: 12.5px;
          line-height: 1.4;
          background: #27272a;
          color: #f4f4f5;
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
          pointer-events: none;
        }
        .toast[hidden], .fs-toast[hidden] { display: none; }
        .fs-svol { display: flex; align-items: center; gap: 10px; }
        .fs-svol-num { width: 26px; text-align: right; font-size: 12px; color: #a1a1aa; font-variant-numeric: tabular-nums; }
        .fs-hidden { margin-top: 8px; }
        .fs-hidden summary { font-size: 12.5px; color: #a1a1aa; cursor: pointer; padding: 6px 0; }
        .fs-hrow { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; padding: 5px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
        .fs-hrow span:last-child { color: #71717a; }

        .fs-empty { padding: 36px 16px; text-align: center; color: #a1a1aa; font-size: 14px; }
        .fs-err { padding: 14px; border-radius: 10px; background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); color: #fca5a5; font-size: 13px; }

        @media (max-width: 899px) {
          .fs-np, .fs-side { display: none !important; }
          .fs-mini { display: flex; }
          .fs-body { flex-direction: column; }
        }

      </style>

      <div class="panel layout-wide" id="panel">
        <div class="art" id="art" title="Open full-size media player">
          <img id="art-img" alt="Album artwork" hidden>
          <div class="artFallback" id="art-fb">
            <svg class="fbIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
            <div class="tag">MUSIC</div>
          </div>
        </div>

        <div class="mMain">
          <div class="mTop">
            <div class="ptitle"><span class="bar"></span><span id="p-title">MUSIC</span> <span class="sub" id="p-sub">Media Player</span></div>
            <div class="mRight">
              <div class="mState" id="m-state">IDLE</div>
            </div>
          </div>
          <div class="mInfo">
            <div class="mTitle" id="m-title" role="button" tabindex="0" title="Open full-size media player">Nothing Playing</div>
            <div class="mSub" id="m-sub">Media Player</div>
          </div>
          <div class="seek" id="seek-row">
            <span id="t-cur">0:00</span>
            <div class="rangeWrap">
              <input type="range" class="slider seekSlider" id="seek-slider" min="0" max="100" value="0" aria-label="Seek">
            </div>
            <span id="t-dur">—</span>
          </div>
          <div class="trans">
            <button class="tb" id="b-shuf" type="button" title="Shuffle">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
            </button>
            <button class="tb" id="b-prev" type="button" title="Previous Track">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
            </button>
            <button class="tb play" id="b-play" type="button" title="Play / Pause">
              <svg id="ic-play" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </button>
            <button class="tb" id="b-next" type="button" title="Next Track">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
            </button>
            <button class="tb" id="b-rep" type="button" title="Repeat">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>
              <span class="repOne" id="rep-one" hidden>1</span>
            </button>
            <button class="tb" id="b-stop" type="button" title="Stop">
              <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
            </button>
            <button class="tb" id="b-browse" type="button" title="Browse Media">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
            </button>
            <button class="tb" id="b-queue" type="button" title="Queue">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 6h12M4 12h12M4 18h8"/><path d="M18 14v6M15 17h6"/></svg>
            </button>
            <div class="volRow" id="vol-row">
              <button class="volBtn" id="b-mute" type="button" title="Mute / Unmute">
                <svg id="ic-vol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/></svg>
              </button>
              <div class="rangeWrap">
                <input type="range" class="slider" id="vol-slider" min="0" max="100" value="50" aria-label="Volume">
              </div>
              <span class="volPct" id="vol-pct">50%</span>
            </div>
          </div>
        </div>

        <div class="spk" id="spk-col"></div>
        <div class="toast" id="card-toast" role="status" hidden></div>
      </div>

      <div class="fs-overlay" id="fs-overlay" role="dialog" aria-modal="true" aria-label="Media" hidden>
        <div class="fs-topbar">
          <button class="fs-back" id="fs-back" type="button" aria-label="Back">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          </button>
          <div class="fs-topbar-title">Media</div>
        </div>
        <div class="fs-head">
          <div class="fs-brand">
            ${SVG_MUSIC}
            <span>Music</span>
          </div>
          <div class="fs-tabs" role="tablist">
            <button class="fs-tab on" data-tab="browse" role="tab" type="button">Browse</button>
            <button class="fs-tab" data-tab="queue" role="tab" type="button">Queue</button>
            <button class="fs-tab" data-tab="speakers" role="tab" type="button">Speakers &amp; rooms</button>
          </div>
        </div>
        <div class="fs-mini" id="fs-mini"></div>
        <div class="fs-body">
          <aside class="fs-np" id="fs-np"></aside>
          <main class="fs-center" id="fs-center"></main>
          <aside class="fs-side" id="fs-side"></aside>
        </div>
        <div class="fs-toast" id="fs-toast" role="status" hidden></div>
      </div>
    `;

    const $ = (id) => this.shadowRoot.getElementById(id);

    $('art-img').addEventListener('error', () => {
      $('art-img').hidden = true;
      $('art-fb').style.display = 'flex';
    });

    $('art').addEventListener('click', () => this._openOverlay('browse'));
    $('m-title').addEventListener('click', () => this._openOverlay('browse'));
    $('m-title').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this._openOverlay('browse');
      }
    });
    $('b-browse').addEventListener('click', () => this._openOverlay('browse'));
    $('b-queue').addEventListener('click', () => this._openOverlay('queue'));

    $('fs-back').addEventListener('click', () => this._closeOverlay());

    this.shadowRoot.querySelectorAll('.fs-tab').forEach((btn) => {
      btn.addEventListener('click', () => this._setFsTab(btn.dataset.tab));
    });

    this._bindPlayButton($('b-play'));
    $('b-prev').addEventListener('click', () => this._skip('previous'));
    $('b-next').addEventListener('click', () => this._skip('next'));
    $('b-stop').addEventListener('click', () => this._stopTarget());
    $('b-shuf').addEventListener('click', () => this._toggleShuffle());
    $('b-rep').addEventListener('click', () => this._cycleRepeat());
    $('b-mute').addEventListener('click', () => {
      const id = this._activeEntityId();
      const st = this._st(id);
      const muted = Boolean(st && st.attributes && st.attributes.is_volume_muted);
      this._run(this._call('volume_mute', { entity_id: id, is_volume_muted: !muted }));
    });

    const volSlider = $('vol-slider');
    volSlider.addEventListener('input', () => {
      this._draggingVol = true;
      const v = Number(volSlider.value);
      $('vol-pct').textContent = v + '%';
      volSlider.style.background = `linear-gradient(90deg, #cbd5e1 ${v}%, rgba(148,163,184,0.22) ${v}%)`;
      this._setGroupVolume(v / 100, false);
    });
    volSlider.addEventListener('change', () => {
      this._draggingVol = false;
      this._setGroupVolume(Number(volSlider.value) / 100, true);
    });

    const seekSlider = $('seek-slider');
    seekSlider.addEventListener('input', () => {
      this._draggingSeek = true;
      const st = this._st(this._activeEntityId());
      const dur = Number(st && st.attributes && st.attributes.media_duration) || 0;
      if (dur > 0) $('t-cur').textContent = this._fmtSec((Number(seekSlider.value) / 100) * dur);
    });
    seekSlider.addEventListener('change', () => {
      this._draggingSeek = false;
      const id = this._activeEntityId();
      const st = this._st(id);
      const dur = Number(st && st.attributes && st.attributes.media_duration) || 0;
      if (dur > 0 && this._hasFeature(st, FEATURE_SEEK)) {
        this._call('media_seek', { entity_id: id, seek_position: (Number(seekSlider.value) / 100) * dur });
      }
    });
  }

  _bindPlayButton(btn) {
    if (!btn) return;
    const cancel = () => {
      if (this._holdTimer) {
        clearTimeout(this._holdTimer);
        this._holdTimer = null;
      }
    };
    btn.addEventListener('pointerdown', () => {
      this._holdFired = false;
      const st = this._st(this._activeEntityId());
      if (!this._hasFeature(st, FEATURE_STOP)) return;
      cancel();
      this._holdTimer = setTimeout(() => {
        this._holdTimer = null;
        this._holdFired = true;
        this._stopTarget();
      }, 600);
    });
    btn.addEventListener('pointerup', cancel);
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (this._holdFired) {
        this._holdFired = false;
        return;
      }
      this._playPause();
    });
  }

  _say(text) {
    this._message = text || '';
    if (this._msgTimer) {
      clearTimeout(this._msgTimer);
      this._msgTimer = null;
    }
    this._renderToasts();
    if (this._message) {
      this._msgTimer = setTimeout(() => {
        this._msgTimer = null;
        this._message = '';
        this._renderToasts();
      }, 6000);
    }
  }

  _renderToasts() {
    if (!this.shadowRoot) return;
    const ct = this.shadowRoot.getElementById('card-toast');
    const ft = this.shadowRoot.getElementById('fs-toast');
    if (ct) {
      ct.textContent = this._message;
      ct.hidden = !this._message || this._overlayOpen;
    }
    if (ft) {
      ft.textContent = this._message;
      ft.hidden = !this._message || !this._overlayOpen;
    }
  }

  _run(p) {
    Promise.resolve(p).catch((err) => this._say(_errorText(err)));
  }

  _queued(fn) {
    this._run(this._actions.add(fn));
  }

  _isActive() {
    if (this._userStopped) return false;
    const { target } = this._resolveTarget();
    return Boolean(target && ACTIVE_STATES.includes(target.state));
  }

  _sounding() {
    if (this._userStopped) return false;
    const { target, members } = this._resolveTarget();
    if (!target || target.state !== 'playing') return false;
    if (target.kind !== 'group') return true;
    const ms = members.filter((m) => m.id !== target.id);
    return !ms.length || ms.some((m) => m.state === 'playing');
  }

  _stateText(st) {
    if (this._waiting) return 'Waiting for speakers…';
    if (this._userStopped) return 'Stopped';
    if (this._stopping) return 'Stopping…';
    const s = st && st.state;
    if (s === 'paused' || (this._pausedAt && !this._sounding())) return 'Paused';
    if (s === 'buffering') return 'Loading';
    if (s && s !== 'playing' && st && st.attributes && st.attributes.media_title) return 'Stopped';
    return '';
  }

  _canPlay(st) {
    if (!st || this._isUnavailable(st)) return false;
    if (ACTIVE_STATES.includes(st.state)) return true;
    return Boolean((st.attributes && st.attributes.media_title) || (this._queueData && this._queueData.items));
  }

  _currentPosition(st) {
    const a = st && st.attributes ? st.attributes : {};
    const dur = Number(a.media_duration) || 0;
    if (this._pausedAt && !this._sounding()) return { pos: this._pausedAt.pos, dur };
    if (this._stopping || this._userStopped) return { pos: Number(a.media_position) || 0, dur };
    let pos = Number(a.media_position) || 0;
    if (st && st.state === 'playing' && a.media_position_updated_at) {
      const el = (Date.now() - new Date(a.media_position_updated_at).getTime()) / 1000;
      if (Number.isFinite(el) && el > 0) pos += el;
    }
    return { pos: Math.max(0, dur ? Math.min(pos, dur) : pos), dur };
  }

  _chosen() {
    const { scan, target } = this._resolveTarget();
    if (scan.mixGroup) {
      return this._chosenSpeakers.filter((id) => Boolean(this._hass && this._hass.states && this._hass.states[id]));
    }
    return target ? [target.id] : [];
  }

  _shownOn() {
    const { scan, members } = this._resolveTarget();
    if (this._isActive()) {
      return members.map((m) => m.id).filter((id) => !scan.mixGroup || id !== scan.mixGroup.id);
    }
    return this._chosen();
  }

  _isTogether(id) {
    return this._shownOn().includes(id);
  }

  _blockedWhilePlaying() {
    if (!this._isActive()) return false;
    this._say('Stop the music first, then change speakers.');
    return true;
  }

  _toggleSpeaker(sid) {
    if (this._blockedWhilePlaying()) return;
    const { scan } = this._resolveTarget();
    if (scan.mixGroup) {
      const cur = this._chosen();
      this._saveChosen(cur.includes(sid) ? cur.filter((x) => x !== sid) : cur.concat(sid));
    } else {
      this._selectPlayer(sid);
    }
    this._refreshSelection();
  }

  _toggleRoom(roomId) {
    if (this._blockedWhilePlaying()) return;
    const g = this._areaGroups().groups.find((x) => x.id === roomId);
    if (!g || !g.speakers.length) return;
    const { scan } = this._resolveTarget();
    if (scan.mixGroup) {
      const ids = g.speakers.map((x) => x.id);
      const cur = this._chosen();
      this._saveChosen(ids.every((id) => cur.includes(id)) ? cur.filter((x) => !ids.includes(x)) : cur.concat(ids));
    } else {
      this._selectPlayer(g.speakers[0].id);
    }
    this._refreshSelection();
  }

  _refreshSelection() {
    this._lastSig = '';
    this._queueData = null;
    this._queueItems = [];
    this._update();
    if (this._overlayOpen) {
      this._renderFsNowPlaying();
      this._renderFsSide();
      if (this._fsTab === 'speakers' || this._fsTab === 'queue') this._renderFsCenter();
      this._ensureQueueLoaded(true);
    }
  }

  _showSpeakers() {
    if (!this._overlayOpen) this._openOverlay('speakers');
    else if (this._fsTab !== 'speakers') this._setFsTab('speakers');
  }

  _isReady(id) {
    const st = this._st(id);
    return Boolean(st && !this._isUnavailable(st));
  }

  _names(ids) {
    return ids.map((id) => this._speakerName(id, this._st(id))).join(', ');
  }

  async _waitReady(ids) {
    const missing = () => ids.filter((id) => !this._isReady(id));
    if (!missing().length) return true;
    this._waiting = true;
    this._say('Waiting for speakers…');
    this._update();
    if (this._overlayOpen) this._renderFsNowPlaying();
    const end = Date.now() + READY_WAIT_MS;
    while (missing().length && Date.now() < end && this.isConnected) {
      await new Promise((r) => setTimeout(r, 250));
    }
    this._waiting = false;
    this._update();
    if (this._overlayOpen) this._renderFsNowPlaying();
    if (!this.isConnected) return false;
    const left = missing();
    if (!left.length) {
      this._say('');
      return true;
    }
    this._say(this._names(left) + " isn't ready. Nothing was played.");
    this._showSpeakers();
    return false;
  }

  _startOn(startFn) {
    if (this._isPickerPreview()) return;
    const ids = this._chosen();
    if (!ids.length) {
      this._say('Pick a speaker first');
      this._showSpeakers();
      return;
    }
    if (this._actions.busy) this._say('Starting after the last tap finishes…');
    const resuming = Boolean(this._pausedAt);
    this._userStopped = false;
    this._queued(async () => {
      if (!(await this._waitReady(ids))) return;
      const { scan } = this._resolveTarget();
      if (scan.mixGroup && this._hasFeature(scan.mixGroup.entity, FEATURE_GROUPING)) {
        await this._call('join', { entity_id: scan.mixGroup.id, group_members: ids }).catch(() => undefined);
      }
      const fresh = resuming ? [] : ids.filter((id) => !ACTIVE_STATES.includes((this._st(id) && this._st(id).state) || ''));
      const takesVolume = (id) => {
        const st = this._st(id);
        return Boolean(st && this._hasFeature(st, FEATURE_VOLUME_SET) && typeof (st.attributes && st.attributes.volume_level) === 'number');
      };
      const early = fresh.filter((id) => (this._st(id) && this._st(id).state) !== 'off' && takesVolume(id));
      for (const id of early) {
        await this._call('volume_set', { entity_id: id, volume_level: START_LEVEL }).catch(() => undefined);
      }
      await startFn();
      this._pausedAt = null;
      const late = fresh.filter((id) => !early.includes(id));
      if (late.length) this._volumeWhenPlaying(late, takesVolume);
    });
  }

  async _volumeWhenPlaying(ids, takesVolume) {
    const end = Date.now() + 15000;
    let left = ids.slice();
    while (left.length && Date.now() < end && this.isConnected) {
      const now = left.filter((id) => (this._st(id) && this._st(id).state) === 'playing' && takesVolume(id));
      for (const id of now) {
        await this._call('volume_set', { entity_id: id, volume_level: START_LEVEL }).catch(() => undefined);
      }
      left = left.filter((id) => !now.includes(id));
      if (left.length) await new Promise((r) => setTimeout(r, 200));
    }
  }

  _playOnTarget(startFn) {
    if (this._sounding()) {
      this._queued(startFn);
      return;
    }
    this._startOn(startFn);
  }

  _playPause() {
    const id = this._activeEntityId();
    const st = this._st(id);
    if (!id || !st) return;
    if (this._actions.busy) this._say('Working on the last tap…');
    if (this._sounding() || st.state === 'buffering') {
      this._pausedAt = {
        id: String((st.attributes && st.attributes.media_content_id) || ''),
        pos: this._currentPosition(st).pos,
      };
      const allIds = this._allSpeakerIds();
      this._queued(async () => {
        await this._call('media_pause', { entity_id: id });
        await this._silenceBrowsers(allIds).catch(() => undefined);
      });
      return;
    }
    this._startOn(() => this._resume(id));
  }

  async _resume(targetId) {
    const at = this._pausedAt;
    const st = this._st(targetId);
    await this._call('media_play', { entity_id: targetId });
    if (at && st && st.state === 'playing' && this._speakerKind(st) === 'group' && this._hasFeature(st, FEATURE_SEEK)) {
      await this._call('media_seek', { entity_id: targetId, seek_position: Math.floor(at.pos) }).catch(() => undefined);
    }
  }

  _skip(dir) {
    const now = Date.now();
    if (now - this._lastSkipAt < SKIP_THROTTLE_MS) return;
    this._lastSkipAt = now;
    const id = this._activeEntityId();
    if (!id) return;
    const svc = dir === 'next' ? 'media_next_track' : 'media_previous_track';
    if (!this._isActive()) {
      this._startOn(() => this._call(svc, { entity_id: id }));
      return;
    }
    this._queued(() => this._call(svc, { entity_id: id }));
  }

  _allSpeakerIds() {
    const { scan, target, members } = this._resolveTarget();
    if (!target) return [];
    const gm = (target.entity.attributes && Array.isArray(target.entity.attributes.group_members))
      ? target.entity.attributes.group_members
      : [];
    return Array.from(new Set([
      target.id,
      ...members.map((m) => m.id),
      ...gm,
      ...(scan.mixGroup ? this._chosenSpeakers : []),
      ...(scan.mixGroup ? [scan.mixGroup.id] : []),
    ]));
  }

  _stopTarget() {
    const id = this._activeEntityId();
    if (!id) return;
    const allIds = this._allSpeakerIds();
    this._pausedAt = null;
    this._stopping = true;
    this._update();
    if (this._overlayOpen) this._renderFsNowPlaying();
    this._queued(async () => {
      try {
        await this._call('media_stop', { entity_id: id });
        await this._silenceBrowsers(allIds).catch(() => undefined);
        this._userStopped = true;
        await this._stopStragglers(allIds, id);
        const going = () => ['playing', 'buffering'].includes((this._st(id) && this._st(id).state) || '');
        if (going()) {
          await this._call('media_stop', { entity_id: id }).catch(() => undefined);
          const end = Date.now() + 5000;
          while (going() && Date.now() < end && this.isConnected) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      } finally {
        this._stopping = false;
        if (this._userStopped && !ACTIVE_STATES.includes((this._st(id) && this._st(id).state) || '')) {
          this._userStopped = false;
        }
        if (this.isConnected) {
          this._update();
          if (this._overlayOpen) this._renderFsNowPlaying();
        }
      }
    });
  }

  async _stopStragglers(ids, targetId) {
    await new Promise((r) => setTimeout(r, 800));
    if (!this.isConnected) return;
    const { scan } = this._resolveTarget();
    const busyNow = (sid) => ['playing', 'buffering'].includes((this._st(sid) && this._st(sid).state) || '');
    const list = ids.filter((sid) => sid !== targetId && (!scan.mixGroup || sid !== scan.mixGroup.id) && busyNow(sid));
    for (const sid of list) {
      await this._hardStop(sid).catch(() => undefined);
    }
    if (!list.length) return;
    const end = Date.now() + 10000;
    while (Date.now() < end && list.some(busyNow) && this.isConnected) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const left = list.filter(busyNow);
    if (left.length && this.isConnected) this._say(this._names(left) + ' kept playing');
  }

  async _getEntityRegistry() {
    if (!this._hass || !this._hass.callWS) return [];
    const ws = this._hass.callWS;
    const cached = _entityRegistryCache.get(ws);
    if (cached) {
      if (cached.promise) return cached.promise;
      if (cached.failAt && Date.now() - cached.failAt < RETRY_BACKOFF_MS) return [];
    }
    const entry = { promise: null, failAt: 0 };
    entry.promise = Promise.resolve(ws.call(this._hass, { type: 'config/entity_registry/list' }))
      .then((res) => (Array.isArray(res) ? res : []))
      .catch(() => {
        entry.promise = null;
        entry.failAt = Date.now();
        return [];
      });
    _entityRegistryCache.set(ws, entry);
    return entry.promise;
  }

  async _deviceBehind(id) {
    const list = await this._getEntityRegistry();
    if (!Array.isArray(list)) return null;
    const me = list.find((e) => e && e.entity_id === id);
    if (!me || me.platform !== 'music_assistant') return null;
    return (
      list.find((e) => e && e.platform === 'cast' && e.unique_id === me.unique_id) ||
      list.find((e) => e && e.entity_id === me.unique_id && e.platform === 'browser_mod') ||
      null
    );
  }

  async _hardStop(id) {
    const behind = await this._deviceBehind(id);
    if (behind && behind.platform === 'cast') return this._call('media_stop', { entity_id: behind.entity_id });
    if (behind && behind.platform === 'browser_mod') return this._call('turn_off', { entity_id: behind.entity_id });
    return this._call('media_stop', { entity_id: id });
  }

  _browserBehind(s) {
    const q = s && s.entity && s.entity.attributes ? s.entity.attributes.active_queue : null;
    if (typeof q === 'string' && q !== s.id && this._hass && this._hass.entities && this._hass.entities[q] && this._hass.entities[q].platform === 'browser_mod') {
      _seenBrowsers.set(s.id, q);
      return q;
    }
    return _seenBrowsers.get(s.id) || null;
  }

  _noteBrowsers(speakers) {
    for (const s of speakers) this._browserBehind(s);
  }

  async _browsersFor(ids) {
    const out = new Set();
    for (const id of ids) {
      const b = await this._deviceBehind(id).catch(() => null);
      if (b && b.platform === 'browser_mod') out.add(b.entity_id);
      const seen = _seenBrowsers.get(id);
      if (seen) out.add(seen);
    }
    return Array.from(out);
  }

  async _silenceBrowsers(ids) {
    const tabs = (await this._browsersFor(ids)).filter((bid) => {
      const st = this._st(bid);
      return st && st.state !== 'off';
    });
    if (tabs.length) await this._call('turn_off', { entity_id: tabs });
  }

  _groupVolume() {
    if (this._pendingVolume !== null) return this._pendingVolume;
    const { target, members } = this._resolveTarget();
    const list = members.length ? members : target ? [target] : [];
    return _groupLevel(list);
  }

  _setGroupVolume(level, final = false) {
    this._pendingVolume = level;
    const { target, members } = this._resolveTarget();
    const list = (members.length ? members : target ? [target] : []).filter((s) => this._hasFeature(s.entity, FEATURE_VOLUME_SET));
    const send = () => {
      for (const [id, v] of _groupVolumes(list, level)) {
        const rounded = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
        this._run(this._call('volume_set', { entity_id: id, volume_level: rounded }));
      }
      this._volLast = Date.now();
    };
    if (this._volTimer) {
      clearTimeout(this._volTimer);
      this._volTimer = null;
    }
    if (final) {
      send();
      if (this._volClearTimer) clearTimeout(this._volClearTimer);
      this._volClearTimer = setTimeout(() => {
        this._volClearTimer = null;
        this._pendingVolume = null;
      }, 1500);
    } else if (Date.now() - this._volLast > 300) {
      send();
    } else {
      this._volTimer = setTimeout(() => {
        this._volTimer = null;
        send();
      }, 300);
    }
  }

  _speakerVolume(s) {
    const pend = this._pendingVol.get(s.id);
    return pend ? pend.level : (s.volume != null ? s.volume : 0);
  }

  _setSpeakerVolume(s, level) {
    const prev = this._pendingVol.get(s.id);
    const rounded = Math.round(Math.min(1, Math.max(0, level)) * 100) / 100;
    this._pendingVol.set(s.id, { level: rounded, at: Date.now() });
    this._call('volume_set', { entity_id: s.id, volume_level: rounded }).catch((err) => {
      if (prev) this._pendingVol.set(s.id, prev);
      else this._pendingVol.delete(s.id);
      this._say("Couldn't change the volume on " + s.name + '. ' + _errorText(err));
      if (this._overlayOpen) {
        this._renderFsSide();
        if (this._fsTab === 'speakers') this._renderFsCenter();
      }
    });
  }

  _toggleShuffle() {
    const id = this._activeEntityId();
    const st = this._st(id);
    this._run(this._call('shuffle_set', { entity_id: id, shuffle: !Boolean(st && st.attributes && st.attributes.shuffle) }));
  }

  _cycleRepeat() {
    const id = this._activeEntityId();
    const st = this._st(id);
    const cur = (st && st.attributes && st.attributes.repeat) || 'off';
    const next = cur === 'off' ? 'all' : cur === 'all' ? 'one' : 'off';
    this._run(this._call('repeat_set', { entity_id: id, repeat: next }));
  }

  _openOverlay(tab) {
    this._overlayOpen = true;
    this._fsTab = tab || 'browse';
    this._menuUri = null;
    const ov = this.shadowRoot.getElementById('fs-overlay');
    if (ov) ov.hidden = false;
    window.addEventListener('keydown', this._boundKeydown);
    this._updateFsTabs();
    this._renderToasts();
    this._renderFsNowPlaying();
    this._renderFsSide();
    this._renderFsCenter();
    this._ensureQueueLoaded(false);
    if (this._fsTab === 'browse' && !this._browseItems.length && !this._browseLoading) {
      this._loadBrowse(true);
    }
    this._resumeDetail();
  }

  _closeOverlay() {
    this._overlayOpen = false;
    this._menuUri = null;
    this._browseToken++;
    this._detailToken++;
    this._queueToken++;
    this._queueInFlight = null;
    this._browseLoading = false;
    this._queueLoading = false;
    const ov = this.shadowRoot && this.shadowRoot.getElementById('fs-overlay');
    if (ov) ov.hidden = true;
    this._renderToasts();
    window.removeEventListener('keydown', this._boundKeydown);
  }

  _setFsTab(tab) {
    if (!['browse', 'queue', 'speakers'].includes(tab)) return;
    this._fsTab = tab;
    this._menuUri = null;
    this._updateFsTabs();
    this._renderFsSide();
    this._renderFsCenter();
    if (tab === 'queue') this._loadQueue(true);
    if (tab === 'browse' && !this._browseItems.length && !this._browseResults && !this._browseLoading) {
      this._loadBrowse(true);
    }
  }

  _updateFsTabs() {
    this.shadowRoot.querySelectorAll('.fs-tab').forEach((btn) => {
      const on = btn.dataset.tab === this._fsTab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  _syncOverlayOnHass() {
    this._renderFsNowPlaying();
    this._renderFsSide();
    if (this._fsTab === 'speakers') this._renderFsCenter();
    const id = this._activeEntityId();
    const st = this._st(id);
    const a = st && st.attributes ? st.attributes : {};
    const qKey = [id, a.media_title || '', a.shuffle ? 1 : 0, a.repeat || ''].join('|');
    if (qKey !== this._lastQueueKey) {
      this._lastQueueKey = qKey;
      this._ensureQueueLoaded(false);
    }
  }

  async _ensureEntryId() {
    if (this._entryId) return this._entryId;
    if (!this._hass || !this._hass.callWS || this._entryInFlight) return null;
    if (this._entryFailAt && Date.now() - this._entryFailAt < RETRY_BACKOFF_MS) return null;
    this._entryInFlight = true;
    try {
      const entries = await this._hass.callWS({ type: 'config_entries/get', domain: 'music_assistant' });
      const active = Array.isArray(entries) && (entries.find((e) => e.state === 'loaded') || entries[0]);
      this._entryId = active ? active.entry_id : null;
      if (!this._entryId) this._entryFailAt = Date.now();
      return this._entryId;
    } catch (_) {
      this._entryFailAt = Date.now();
      return null;
    } finally {
      this._entryInFlight = false;
    }
  }

  _favoriteButtonId(entityId) {
    if (!this._hass || !this._hass.entities || !this._hass.states) return null;
    const reg = this._hass.entities[entityId];
    if (!reg || !reg.device_id) return null;
    for (const [eid, info] of Object.entries(this._hass.entities)) {
      if (info && info.device_id === reg.device_id && eid.startsWith('button.') && eid.includes('favorite') && this._hass.states[eid]) {
        return eid;
      }
    }
    return null;
  }

  _ensureQueueLoaded(force) {
    const id = this._activeEntityId();
    const st = this._st(id);
    if (!id || !this._isMaPlayer(st)) return;
    this._loadQueue(force);
  }

  async _loadQueue(force, append) {
    const id = this._activeEntityId();
    const st = this._st(id);
    if (!id || !this._hass || !this._isMaPlayer(st)) {
      this._queueData = null;
      this._queueItems = [];
      this._queueMore = false;
      if (this._overlayOpen && this._fsTab === 'queue') this._renderFsCenter();
      return;
    }
    if (!force && !append) {
      const failAt = this._queueFailAt.get(id);
      if (failAt && Date.now() - failAt < RETRY_BACKOFF_MS) return;
      if (this._queueInFlight === id) return;
    }
    const offset = append ? this._queueItems.length : 0;
    const token = ++this._queueToken;
    this._queueInFlight = id;
    this._queueLoading = true;
    this._queueError = '';
    if (this._overlayOpen && this._fsTab === 'queue' && !this._queueItems.length) this._renderFsCenter();
    try {
      const res = await this._hass.callService(
        'music_assistant',
        'get_queue',
        { limit: QUEUE_PAGE_SIZE, offset },
        { entity_id: id },
        false,
        true
      );
      if (this._queueInFlight === id) this._queueInFlight = null;
      if (token !== this._queueToken || !this.isConnected || !this._overlayOpen) return;
      const payload = res && res.response ? res.response : res;
      const q = payload && (payload[id] || Object.values(payload)[0]);
      if (q && typeof q === 'object') {
        this._queueData = q;
        const page = Array.isArray(q.queue_items) ? q.queue_items : [];
        this._queueItems = append ? this._queueItems.concat(page) : page;
        const total = Number(q.items) || this._queueItems.length;
        this._queueMore = this._queueItems.length < total && page.length > 0;
        this._queueFailAt.delete(id);
      } else {
        this._queueData = null;
        this._queueItems = [];
        this._queueMore = false;
      }
    } catch (_) {
      if (this._queueInFlight === id) this._queueInFlight = null;
      this._queueFailAt.set(id, Date.now());
      if (token !== this._queueToken || !this.isConnected || !this._overlayOpen) return;
      this._queueError = 'Queue unavailable for this speaker.';
    } finally {
      if (token === this._queueToken) {
        this._queueLoading = false;
        if (this._overlayOpen) {
          this._renderFsNowPlaying();
          if (this._fsTab === 'queue') this._renderFsCenter();
        }
      }
    }
  }

  async _loadBrowse(reset) {
    const token = ++this._browseToken;
    const q = this._browseQuery.trim();
    const tabKey = q ? this._browseScope : this._browseTab;
    const offset = reset ? 0 : this._browseItems.length;
    const cacheKey = [this._entryId || '', tabKey, this._browseSource, this._browseSort, q, offset].join('|');

    this._browseError = '';
    this._menuUri = null;
    if (reset) this._detailStack = [];

    if (reset && !(q && this._browseScope === 'all')) {
      const cached = _browseCache.get(cacheKey);
      if (cached && Date.now() - cached.at < BROWSE_CACHE_MAX_MS) {
        this._browseResults = null;
        this._browseItems = cached.items;
        this._browseMore = cached.more;
        this._browseStale = false;
        if (Date.now() - cached.at < BROWSE_CACHE_FRESH_MS) {
          this._browseLoading = false;
          if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
          return;
        }
      } else {
        this._browseStale = this._browseItems.length > 0;
      }
    } else if (reset && q && this._browseScope === 'all') {
      this._browseStale = Boolean(this._browseResults);
    }

    this._browseLoading = true;
    if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();

    const entryId = await this._ensureEntryId();
    if (token !== this._browseToken) return;
    if (!this.isConnected || !this._overlayOpen) {
      this._browseLoading = false;
      return;
    }

    if (!entryId) {
      this._browseStale = false;
      await this._loadFallbackBrowse(token);
      return;
    }

    const fullKey = [entryId, tabKey, this._browseSource, this._browseSort, q, offset].join('|');
    const failAt = this._browseFailAt.get(fullKey);
    if (failAt && Date.now() - failAt < RETRY_BACKOFF_MS) {
      this._browseLoading = false;
      this._browseStale = false;
      this._browseError = 'Could not load library right now.';
      if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
      return;
    }

    try {
      if (q && this._browseScope === 'all') {
        if (this._browseSource === 'favorites') {
          const results = { artists: [], albums: [], songs: [], playlists: [], radio: [] };
          await Promise.all(BROWSE_TABS.map(async ([k, , mtype]) => {
            const res = await this._hass.callService('music_assistant', 'get_library', {
              config_entry_id: entryId,
              media_type: mtype,
              favorite: true,
              search: q,
              limit: 8,
            }, undefined, false, true);
            const p = res && res.response ? res.response : res || {};
            results[k] = Array.isArray(p.items) ? p.items : [];
          }));
          if (token !== this._browseToken || !this.isConnected || !this._overlayOpen) return;
          this._browseResults = results;
        } else {
          const res = await this._hass.callService('music_assistant', 'search', {
            config_entry_id: entryId,
            name: q,
            media_type: BROWSE_TABS.map((t) => t[2]),
            limit: 8,
            library_only: this._browseSource === 'library',
          }, undefined, false, true);
          if (token !== this._browseToken || !this.isConnected || !this._overlayOpen) return;
          const p = res && res.response ? res.response : res || {};
          this._browseResults = {
            artists: p.artists || [],
            albums: p.albums || [],
            songs: p.tracks || [],
            playlists: p.playlists || [],
            radio: p.radio || [],
          };
        }
        this._browseItems = [];
        this._browseMore = false;
      } else {
        this._browseResults = null;
        const tabDef = BROWSE_TABS.find((t) => t[0] === tabKey) || BROWSE_TABS[3];
        if (q && this._browseSource !== 'favorites') {
          const limit = Math.min(100, offset + BROWSE_PAGE_SIZE);
          const res = await this._hass.callService('music_assistant', 'search', {
            config_entry_id: entryId,
            name: q,
            media_type: [tabDef[2]],
            limit,
            library_only: this._browseSource === 'library',
          }, undefined, false, true);
          if (token !== this._browseToken || !this.isConnected || !this._overlayOpen) return;
          const p = res && res.response ? res.response : res || {};
          const key = tabKey === 'songs' ? 'tracks' : tabKey;
          const all = Array.isArray(p[key]) ? p[key] : [];
          const page = all.slice(offset);
          this._browseItems = reset ? page : this._browseItems.concat(page);
          this._browseMore = all.length >= limit && limit < 100;
        } else {
          const data = {
            config_entry_id: entryId,
            media_type: tabDef[2],
            order_by: this._browseSort,
            limit: BROWSE_PAGE_SIZE,
            offset,
          };
          if (this._browseSource === 'favorites') data.favorite = true;
          if (q) data.search = q;
          const res = await this._hass.callService('music_assistant', 'get_library', data, undefined, false, true);
          if (token !== this._browseToken || !this.isConnected || !this._overlayOpen) return;
          const p = res && res.response ? res.response : res || {};
          const page = Array.isArray(p.items) ? p.items : [];
          this._browseItems = reset ? page : this._browseItems.concat(page);
          this._browseMore = page.length >= BROWSE_PAGE_SIZE;
        }
        if (reset) {
          _browseCache.set(fullKey, { at: Date.now(), items: this._browseItems.slice(), more: this._browseMore });
        }
      }
      this._browseFailAt.delete(fullKey);
    } catch (err) {
      if (token !== this._browseToken || !this.isConnected) return;
      this._browseFailAt.set(fullKey, Date.now());
      this._browseError = (err && err.message) || 'Could not load library.';
      if (reset) {
        this._browseItems = [];
        this._browseResults = null;
      }
    } finally {
      if (token === this._browseToken) {
        this._browseLoading = false;
        this._browseStale = false;
        if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
      }
    }
  }

  async _loadFallbackBrowse(token) {
    const id = this._activeEntityId();
    if (!id || !this._hass || !this._hass.callWS) {
      this._browseLoading = false;
      this._browseError = 'Browse unavailable for this player.';
      if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
      return;
    }
    try {
      const node = await this._hass.callWS({ type: 'media_player/browse_media', entity_id: id });
      if (token !== this._browseToken || !this.isConnected || !this._overlayOpen) return;
      const children = (node && Array.isArray(node.children)) ? node.children : [];
      this._browseItems = children.map((c) => ({
        uri: c.media_content_id,
        name: c.title,
        media_type: c.media_content_type || 'track',
        image: c.thumbnail || '',
        can_expand: Boolean(c.can_expand),
        can_play: Boolean(c.can_play),
      }));
      this._browseMore = false;
    } catch (err) {
      if (token !== this._browseToken) return;
      this._browseError = (err && err.message) || 'Browse unavailable.';
      this._browseItems = [];
    } finally {
      if (token === this._browseToken) {
        this._browseLoading = false;
        if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
      }
    }
  }

  _resumeDetail() {
    const detail = this._detailStack.length ? this._detailStack[this._detailStack.length - 1] : null;
    if (detail && !detail.children && !detail.error) this._loadDetail(detail);
  }

  async _openDetail(item) {
    const entry = { item, children: null, error: '' };
    this._detailStack.push(entry);
    this._menuUri = null;
    this._renderFsCenter();
    await this._loadDetail(entry);
  }

  async _loadDetail(entry) {
    const id = this._activeEntityId();
    const token = ++this._detailToken;
    const item = entry.item;
    if (!id || !this._hass || !this._hass.callWS) {
      entry.error = 'No speaker';
      this._renderFsCenter();
      return;
    }
    try {
      const node = await this._hass.callWS({
        type: 'media_player/browse_media',
        entity_id: id,
        media_content_id: item.uri,
        media_content_type: item.media_type,
      });
      if (token !== this._detailToken || !this.isConnected || !this._overlayOpen) return;
      if (node && node.media_content_id && node.media_content_id !== item.uri && node.title !== item.name) {
        throw new Error('Music Assistant answered with ' + node.title + ' instead of ' + item.name + '. Try again.');
      }
      entry.children = (node && Array.isArray(node.children)) ? node.children : [];
    } catch (err) {
      if (token !== this._detailToken) return;
      entry.error = (err && err.message) || 'Could not load items.';
    }
    if (this._overlayOpen && this._fsTab === 'browse') this._renderFsCenter();
  }

  _scheduleQueueRefresh() {
    if (this._postPlayTimer) clearTimeout(this._postPlayTimer);
    this._postPlayTimer = setTimeout(() => {
      this._postPlayTimer = null;
      if (this.isConnected && this._overlayOpen) this._loadQueue(true);
    }, 900);
  }

  _playMediaRaw(mediaId, mediaType, enqueue, opts) {
    const id = this._activeEntityId();
    const st = this._st(id);
    if (!id || !this._hass) return Promise.resolve();
    if (this._isMaPlayer(st, id)) {
      const data = { media_id: mediaId, enqueue: enqueue || 'play' };
      if (mediaType) data.media_type = mediaType;
      if (opts && opts.shuffle != null) data.shuffle = Boolean(opts.shuffle);
      if (opts && opts.start_item) data.start_item = opts.start_item;
      return Promise.resolve(this._hass.callService('music_assistant', 'play_media', data, { entity_id: id }))
        .then(() => this._scheduleQueueRefresh());
    }
    return this._call('play_media', {
      entity_id: id,
      media_content_id: mediaId,
      media_content_type: mediaType || 'music',
    }).then(() => this._scheduleQueueRefresh());
  }

  _playMedia(mediaId, mediaType, enqueue, opts) {
    if (this._isPickerPreview()) return;
    this._menuUri = null;
    this._playOnTarget(() => this._playMediaRaw(mediaId, mediaType, enqueue, opts));
  }

  _playList(item, shuffle) {
    if (this._isPickerPreview() || !item) return;
    this._menuUri = null;
    this._playOnTarget(async () => {
      const id = this._activeEntityId();
      if (id) await this._call('shuffle_set', { entity_id: id, shuffle: Boolean(shuffle) }).catch(() => undefined);
      await this._playMediaRaw(item.uri, item.media_type, 'replace', { shuffle: Boolean(shuffle) });
    });
  }

  _playFromTrack(children, index, parent) {
    const start = children[index] && children[index].media_content_id;
    if (!start) return;
    this._menuUri = null;
    const firstCopy = children.findIndex((ch) => ch.media_content_id === start) === index;
    if (parent && (parent.media_type === 'playlist' || parent.media_type === 'album') && firstCopy) {
      this._playMedia(parent.uri, parent.media_type, 'replace', { start_item: start, shuffle: false });
      return;
    }
    const uris = children
      .slice(index)
      .filter((ch) => ch.can_play !== false && ch.media_content_id)
      .map((ch) => ch.media_content_id)
      .slice(0, PLAY_FROM_MAX);
    this._playMedia(uris.length === 1 ? uris[0] : uris, 'track', 'replace');
  }

  _areaGroups() {
    const { scan } = this._resolveTarget();
    const areas = (this._hass && this._hass.areas) || {};
    const map = new Map();

    for (const s of scan.visible) {
      const areaId = s.areaId || '_other';
      const area = areaId !== '_other' ? areas[areaId] : null;
      const areaName = (area && area.name) || (areaId === '_other' ? 'Other speakers' : areaId);
      const areaIcon = (area && area.icon) || '';
      if (!map.has(areaId)) map.set(areaId, { id: areaId, name: areaName, icon: areaIcon, speakers: [] });
      map.get(areaId).speakers.push(s);
    }

    const groups = Array.from(map.values());
    groups.sort((a, b) => {
      if (a.id === '_other') return 1;
      if (b.id === '_other') return -1;
      return a.name.localeCompare(b.name);
    });
    return { groups, hidden: scan.hidden, scan };
  }

  _renderFsNowPlaying() {
    const np = this.shadowRoot.getElementById('fs-np');
    const mini = this.shadowRoot.getElementById('fs-mini');
    if (!np || !mini) return;
    const id = this._activeEntityId();
    const st = this._st(id);
    const a = st && st.attributes ? st.attributes : {};
    const playing = this._sounding();
    const pic = a.entity_picture_local || a.entity_picture || '';
    const title = a.media_title || ((st && (st.state === 'idle' || st.state === 'off')) || !st ? 'Nothing Playing' : this._speakerName(id, st));
    const artist = a.media_artist || '';
    const album = a.media_album_name || '';

    const q = this._queueData;
    const qPos = q && q.current_index != null && q.items ? `${Number(q.current_index) + 1} of ${q.items} in queue` : '';
    const albumLine = [album, qPos].filter(Boolean).join(' · ');

    const { pos, dur } = this._currentPosition(st);
    const pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
    const rem = dur > 0 ? '-' + this._fmtSec(Math.max(0, dur - pos)) : '—';
    const vol = Math.round(this._groupVolume() * 100);

    const curItem = q && q.current_item;
    const sd = curItem && curItem.stream_details;
    const quality = sd ? [
      sd.content_type ? String(sd.content_type).toUpperCase() : '',
      sd.sample_rate ? (Number(sd.sample_rate) / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz' : '',
      sd.bit_depth ? sd.bit_depth + ' bit' : '',
      sd.bit_rate ? sd.bit_rate + ' kbps' : '',
    ].filter(Boolean).join(' · ') : '';
    const source = (sd && sd.provider) || a.source || '';
    const nextItem = q && q.next_item;
    const nextTitle = nextItem ? ((nextItem.media_item && nextItem.media_item.name) || nextItem.name || '') : '';
    const nextArtist = nextItem && nextItem.media_item ? this._artistText(nextItem.media_item) : '';
    const favBtnId = this._favoriteButtonId(id);
    const isFav = Boolean(curItem && curItem.media_item && curItem.media_item.favorite);

    const playPath = playing
      ? '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>'
      : '<path d="M8 5v14l11-7z"/>';

    const stateTxt = this._stateText(st) || (playing ? 'Playing' : '');
    const canPlay = this._canPlay(st);
    const canStop = this._hasFeature(st, FEATURE_STOP);
    const playTitle = canStop ? (playing ? 'Pause (hold to stop)' : 'Play (hold to stop)') : (playing ? 'Pause' : 'Play');

    np.innerHTML = `
      <div class="fs-art">${this._imgHtml(pic)}</div>
      <div>
        ${stateTxt ? '<div class="fs-np-state">' + this._esc(stateTxt.toUpperCase()) + '</div>' : ''}
        <div class="fs-np-title">${this._esc(title)}</div>
        ${artist ? '<div class="fs-np-artist">' + this._esc(artist) + '</div>' : ''}
        ${albumLine ? '<div class="fs-np-album">' + this._esc(albumLine) + '</div>' : ''}
      </div>
      <div class="fs-seek-wrap">
        <input class="fs-range" id="fs-seek" type="range" min="0" max="100" value="${Math.round(pct)}" style="background:linear-gradient(90deg,#f59e0b ${pct}%,rgba(255,255,255,0.16) ${pct}%)" aria-label="Position" ${this._hasFeature(st, FEATURE_SEEK) ? '' : 'disabled'}>
        <div class="fs-seek-times"><span id="fs-t-cur">${this._fmtSec(pos)}</span><span id="fs-t-rem">${rem}</span></div>
      </div>
      <div class="fs-trans">
        <button class="fs-btn ${a.shuffle ? 'on' : ''}" data-act="shuffle" type="button" title="Shuffle" ${this._hasFeature(st, FEATURE_SHUFFLE) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
        </button>
        <button class="fs-btn" data-act="prev" type="button" title="Previous" ${this._hasFeature(st, FEATURE_PREVIOUS) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
        </button>
        <button class="fs-btn play" data-act="play" type="button" title="${playTitle}" ${canPlay ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="currentColor">${playPath}</svg>
        </button>
        <button class="fs-btn" data-act="next" type="button" title="Next" ${this._hasFeature(st, FEATURE_NEXT) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
        </button>
        <button class="fs-btn ${a.repeat && a.repeat !== 'off' ? 'on' : ''}" data-act="repeat" type="button" title="Repeat" ${this._hasFeature(st, FEATURE_REPEAT) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>
          ${a.repeat === 'one' ? '<span class="fs-rep-one">1</span>' : ''}
        </button>
      </div>
      <div class="fs-trans2">
        <button class="fs-btn" data-act="stop" type="button" title="Stop" ${canStop ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
        </button>
        ${favBtnId ? `<button class="fs-btn ${isFav ? 'on' : ''}" data-act="fav" type="button" title="${isFav ? 'In favorites' : 'Add to favorites'}" ${isFav ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
        </button>` : ''}
      </div>
      <div class="fs-vol">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9v6h4l5 4V5L8 9z"/></svg>
        <input class="fs-range" id="fs-vol" type="range" min="0" max="100" value="${vol}" style="background:linear-gradient(90deg,#e4e4e7 ${vol}%,rgba(255,255,255,0.16) ${vol}%)" aria-label="Volume" ${this._hasFeature(st, FEATURE_VOLUME_SET) ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M19 6a8 8 0 0 1 0 12"/></svg>
      </div>
      ${(album || artist || quality || source || nextTitle) ? `<div class="fs-info">
        <div class="fs-label">Track info</div>
        ${album ? '<div class="fs-irow"><span>Album</span><span>' + this._esc(album) + '</span></div>' : ''}
        ${artist ? '<div class="fs-irow"><span>Artists</span><span>' + this._esc(artist) + '</span></div>' : ''}
        ${quality ? '<div class="fs-irow"><span>Quality</span><span>' + this._esc(quality) + '</span></div>' : ''}
        ${source ? '<div class="fs-irow"><span>Source</span><span>' + this._esc(source) + '</span></div>' : ''}
        ${nextTitle ? `<div class="fs-next">
          <div class="fs-label">Up next</div>
          <div class="fs-next-t">${this._esc(nextTitle)}</div>
          ${nextArtist ? '<div class="fs-next-a">' + this._esc(nextArtist) + '</div>' : ''}
        </div>` : ''}
      </div>` : ''}
    `;

    mini.innerHTML = `
      <div class="fs-mini-art">${this._imgHtml(pic)}</div>
      <div class="fs-mini-meta">
        <div class="fs-mini-t">${this._esc(title)}</div>
        <div class="fs-mini-a">${this._esc(artist || this._speakerName(id, st))}</div>
      </div>
      <button class="fs-btn play" data-act="play" type="button" title="${playTitle}" ${canPlay ? '' : 'disabled'}><svg viewBox="0 0 24 24" fill="currentColor">${playPath}</svg></button>
      <button class="fs-btn" data-act="next" type="button" title="Next"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg></button>
    `;

    const bindActs = (root) => {
      root.querySelectorAll('[data-act]').forEach((b) => {
        const act = b.dataset.act;
        if (act === 'play') {
          this._bindPlayButton(b);
          return;
        }
        b.addEventListener('click', () => {
          if (act === 'prev') this._skip('previous');
          else if (act === 'next') this._skip('next');
          else if (act === 'stop') this._stopTarget();
          else if (act === 'shuffle') this._toggleShuffle();
          else if (act === 'repeat') this._cycleRepeat();
          else if (act === 'fav' && favBtnId && this._hass) {
            this._run(Promise.resolve(this._hass.callService('button', 'press', {}, { entity_id: favBtnId }))
              .then(() => this._scheduleQueueRefresh()));
          }
        });
      });
    };
    bindActs(np);
    bindActs(mini);

    const fsSeek = np.querySelector('#fs-seek');
    if (fsSeek) {
      fsSeek.addEventListener('input', () => {
        this._draggingFsSeek = true;
        const p = Number(fsSeek.value);
        fsSeek.style.background = `linear-gradient(90deg,#f59e0b ${p}%,rgba(255,255,255,0.16) ${p}%)`;
        if (dur > 0) {
          const cur = (p / 100) * dur;
          const tc = np.querySelector('#fs-t-cur');
          const tr = np.querySelector('#fs-t-rem');
          if (tc) tc.textContent = this._fmtSec(cur);
          if (tr) tr.textContent = '-' + this._fmtSec(Math.max(0, dur - cur));
        }
      });
      fsSeek.addEventListener('change', () => {
        this._draggingFsSeek = false;
        if (dur > 0) this._run(this._call('media_seek', { entity_id: id, seek_position: (Number(fsSeek.value) / 100) * dur }));
      });
    }

    const fsVol = np.querySelector('#fs-vol');
    if (fsVol) {
      fsVol.addEventListener('input', () => {
        this._draggingFsVol = true;
        const v = Number(fsVol.value);
        fsVol.style.background = `linear-gradient(90deg,#e4e4e7 ${v}%,rgba(255,255,255,0.16) ${v}%)`;
        this._setGroupVolume(v / 100, false);
      });
      fsVol.addEventListener('change', () => {
        this._draggingFsVol = false;
        this._setGroupVolume(Number(fsVol.value) / 100, true);
      });
    }
  }

  _hiddenReason(h) {
    if (h.reason === 'pair_member') {
      const pSt = h.pairId ? this._st(h.pairId) : null;
      return 'Part of ' + this._speakerName(h.pairId, pSt) + ', which is available';
    }
    if (h.reason === 'hidden_in_ha') return 'Hidden in Home Assistant';
    return 'Not available right now';
  }

  _renderSpeakersHtml() {
    const { groups, hidden, scan } = this._areaGroups();
    const { target, members } = this._resolveTarget(scan);

    if (!groups.length && !hidden.length) {
      return '<div class="fs-empty">No speakers found.</div>';
    }

    const roomHtml = groups.map((g) => {
      const anyOn = g.speakers.some((s) => this._isTogether(s.id));
      const tiles = g.speakers.map((s) => {
        const on = this._isTogether(s.id);
        const isTarget = Boolean(target && (s.id === target.id || (target.kind === 'group' && on && members.length <= 1)));
        const kindStr = s.kind === 'stereo_pair' ? 'Stereo pair' : s.kind === 'group' ? 'Group' : '';
        const liveState = (this._hass && this._hass.states && this._hass.states[s.id] && this._hass.states[s.id].state) || s.state;
        const stateStr = STATE_LABELS[liveState] || liveState || 'Off';
        const canAdd = !on && Boolean(scan.mixGroup) && s.available;
        const blocked = Boolean(target && !on && !canAdd && s.id !== target.id);
        const meta = [kindStr, stateStr, isTarget && members.length <= 1 ? 'Controls follow this' : ''].filter(Boolean).join(' · ');
        const vol = Math.round(this._speakerVolume(s) * 100);
        const hasVol = this._hasFeature(s.entity, FEATURE_VOLUME_SET);
        const label = on ? 'Stop playing on ' + s.name : 'Play on ' + s.name + ' too';

        return `<div class="fs-stile ${on ? 'on' : ''} ${this._actions.busy ? 'pending' : ''}">
          <div class="fs-stop">
            <button class="fs-spick" data-pick="${this._esc(s.id)}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${this._esc(label)}" title="${this._esc(label)}" type="button">
              <div class="fs-snm">${this._esc(s.name)}</div>
              <div class="fs-ssub">
                <span>${this._esc(meta)}</span>
                ${blocked ? '<span class="fs-stag">Can\'t join these</span>' : ''}
              </div>
            </button>
          </div>
          ${hasVol ? `<div class="fs-svol">
            <input class="fs-range" data-vol="${this._esc(s.id)}" type="range" min="0" max="100" value="${vol}" style="background:linear-gradient(90deg,#e4e4e7 ${vol}%,rgba(255,255,255,0.16) ${vol}%)" aria-label="Volume for ${this._esc(s.name)}">
            <span class="fs-svol-num">${vol}</span>
          </div>` : ''}
        </div>`;
      }).join('');

      const iconHtml = g.icon ? `<ha-icon icon="${this._esc(g.icon)}"></ha-icon>` : SVG_HOME;
      return `<section>
        <div class="fs-rhead ${anyOn ? 'on' : ''}" data-room="${this._esc(g.id)}" role="button" tabindex="0">${iconHtml}<span>${this._esc(g.name)}</span></div>
        <div class="fs-stiles">${tiles}</div>
      </section>`;
    }).join('');

    const hiddenHtml = hidden.length ? `<details class="fs-hidden">
      <summary>${hidden.length} not shown</summary>
      ${hidden.map((h) => `<div class="fs-hrow"><span>${this._esc(h.speaker.name)}</span><span>${this._esc(this._hiddenReason(h))}</span></div>`).join('')}
    </details>` : '';

    return `<div class="fs-rooms">${roomHtml}${hiddenHtml}</div>`;
  }

  _bindSpeakers(container) {
    container.querySelectorAll('[data-room]').forEach((head) => {
      head.addEventListener('click', () => this._toggleRoom(head.dataset.room));
      head.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this._toggleRoom(head.dataset.room);
        }
      });
    });
    container.querySelectorAll('[data-pick]').forEach((btn) => {
      btn.addEventListener('click', () => this._toggleSpeaker(btn.dataset.pick));
    });
    container.querySelectorAll('[data-vol]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        inp.style.background = `linear-gradient(90deg,#e4e4e7 ${v}%,rgba(255,255,255,0.16) ${v}%)`;
        const num = inp.parentElement && inp.parentElement.querySelector('.fs-svol-num');
        if (num) num.textContent = String(v);
      });
      inp.addEventListener('change', () => {
        const s = this._speakerObj(inp.dataset.vol);
        if (s) this._setSpeakerVolume(s, Number(inp.value) / 100);
      });
    });
  }

  _renderFsSide() {
    const side = this.shadowRoot.getElementById('fs-side');
    if (!side) return;
    if (this._fsTab === 'speakers') {
      side.hidden = true;
      return;
    }
    side.hidden = false;
    side.innerHTML = this._renderSpeakersHtml();
    this._bindSpeakers(side);
  }

  _renderFsCenter() {
    const center = this.shadowRoot.getElementById('fs-center');
    if (!center) return;
    if (this._fsTab === 'speakers') {
      center.innerHTML = '<div class="fs-scroll">' + this._renderSpeakersHtml() + '</div>';
      this._bindSpeakers(center);
      return;
    }
    if (this._fsTab === 'queue') {
      this._renderQueuePane(center);
      return;
    }
    this._renderBrowsePane(center);
  }

  _renderQueuePane(center) {
    const id = this._activeEntityId();
    const st = this._st(id);
    const a = st && st.attributes ? st.attributes : {};
    const q = this._queueData;
    const total = q ? Number(q.items) || this._queueItems.length : 0;
    const curIdx = q && q.current_index != null ? Number(q.current_index) : -1;
    const qName = (q && q.name) || this._speakerName(id, st);
    const sub = total > 0
      ? `${total} ${total === 1 ? 'item' : 'items'}${curIdx >= 0 ? ` · playing ${curIdx + 1} of ${total}` : ''}`
      : 'Queue empty';

    let bodyHtml = '';
    if (this._queueLoading && !this._queueItems.length) {
      bodyHtml = '<div class="fs-empty">Loading queue…</div>';
    } else if (this._queueError) {
      bodyHtml = '<div class="fs-err">' + this._esc(this._queueError) + '</div>';
    } else if (!this._queueItems.length) {
      bodyHtml = '<div class="fs-empty">Queue empty</div>';
    } else {
      const rows = this._queueItems.map((item, idx) => {
        const mi = item.media_item || {};
        const isNow = idx === curIdx;
        const sec = isNow ? '<div class="fs-qsec">Now playing</div>'
          : curIdx >= 0 && idx === curIdx + 1 ? '<div class="fs-qsec">Up next</div>' : '';
        const name = mi.name || item.name || 'Untitled';
        const meta = [this._artistText(mi), mi.album && mi.album.name].filter(Boolean).join(' · ');
        const dur = item.duration ? this._fmtSec(item.duration) : '';
        return `${sec}<div class="fs-row ${isNow ? 'now' : ''}">
          <div class="fs-rart">${this._imgHtml(mi.image)}</div>
          <div class="fs-rtext">
            <div class="fs-rname">${this._esc(name)}</div>
            ${meta ? '<div class="fs-rsub">' + this._esc(meta) + '</div>' : ''}
          </div>
          ${dur ? '<div class="fs-rdur">' + this._esc(dur) + '</div>' : ''}
        </div>`;
      }).join('');
      const moreBtn = this._queueMore
        ? `<button class="fs-chip fs-more" id="fs-q-more" type="button" ${this._queueLoading ? 'disabled' : ''}>${this._queueLoading ? 'Loading…' : 'Show more'}</button>`
        : '';
      bodyHtml = '<div class="fs-rows">' + rows + '</div>' + moreBtn;
    }

    center.innerHTML = `
      <div class="fs-qhead">
        <div>
          <div class="fs-qtitle">${this._esc(qName)}</div>
          <div class="fs-qsub">${this._esc(sub)}</div>
        </div>
        <div class="fs-head-grow"></div>
        <button class="fs-btn ${a.shuffle ? 'on' : ''}" id="fs-q-shuf" type="button" title="Shuffle" ${this._hasFeature(st, FEATURE_SHUFFLE) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
        </button>
        <button class="fs-btn ${a.repeat && a.repeat !== 'off' ? 'on' : ''}" id="fs-q-rep" type="button" title="Repeat" ${this._hasFeature(st, FEATURE_REPEAT) ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>
        </button>
        <button class="fs-chip" id="fs-q-clear" type="button" ${!total || !this._hasFeature(st, FEATURE_CLEAR_PLAYLIST) ? 'disabled' : ''}>Clear queue</button>
      </div>
      <div class="fs-scroll">${bodyHtml}</div>
    `;

    const sh = center.querySelector('#fs-q-shuf');
    if (sh) sh.addEventListener('click', () => this._toggleShuffle());
    const rp = center.querySelector('#fs-q-rep');
    if (rp) rp.addEventListener('click', () => this._cycleRepeat());
    const cl = center.querySelector('#fs-q-clear');
    if (cl) cl.addEventListener('click', () => {
      this._call('clear_playlist', { entity_id: id });
      setTimeout(() => { if (this.isConnected && this._overlayOpen) this._loadQueue(true); }, 700);
    });
    const more = center.querySelector('#fs-q-more');
    if (more) more.addEventListener('click', () => this._loadQueue(true, true));
  }

  _renderTileHtml(item, idx) {
    const isArtist = item.media_type === 'artist';
    const sub = isArtist ? '' : this._artistText(item);
    return `<button class="fs-tile" data-bidx="${idx}" data-buri="${this._esc(item.uri)}" type="button">
      <div class="fs-tart ${isArtist ? 'round' : ''}">${this._imgHtml(item.image)}</div>
      <div class="fs-tname">${this._esc(item.name)}</div>
      ${sub ? '<div class="fs-tsub">' + this._esc(sub) + '</div>' : ''}
    </button>`;
  }

  _renderTrackRowHtml(item, num, parentItem) {
    const uri = item.uri || item.media_content_id || '';
    const name = item.name || item.title || 'Untitled';
    const img = item.image || item.thumbnail || '';
    const meta = [this._artistText(item), item.album && item.album.name].filter(Boolean).join(' · ');
    const st = this._st(this._activeEntityId());
    const isCurrent = Boolean(st && st.attributes && st.attributes.media_title && st.attributes.media_title === name);
    const menuOpen = this._menuUri === uri && uri !== '';
    return `<div class="fs-row ${isCurrent ? 'current' : ''}">
      <span class="fs-rnum">${num}</span>
      <button class="fs-rmain" data-play-uri="${this._esc(uri)}" data-play-type="${this._esc(item.media_type || 'track')}" data-play-idx="${num - 1}" data-parent-uri="${this._esc(parentItem ? parentItem.uri : '')}" data-parent-type="${this._esc(parentItem ? parentItem.media_type : '')}" type="button">
        <div class="fs-rart">${this._imgHtml(img)}</div>
        <div class="fs-rtext">
          <div class="fs-rname">${this._esc(name)}</div>
          ${meta ? '<div class="fs-rsub">' + this._esc(meta) + '</div>' : ''}
        </div>
      </button>
      <button class="fs-btn" data-menu="${this._esc(uri)}" type="button" aria-label="More options">${SVG_MORE}</button>
      ${menuOpen ? `<div class="fs-menu" role="menu">
        <button data-mact="play" data-muri="${this._esc(uri)}" type="button">Play now</button>
        <button data-mact="next" data-muri="${this._esc(uri)}" type="button">Play next</button>
        <button data-mact="add" data-muri="${this._esc(uri)}" type="button">Add to queue</button>
        <button data-mact="replace" data-muri="${this._esc(uri)}" type="button">Replace queue</button>
      </div>` : ''}
    </div>`;
  }

  _renderBrowsePane(center) {
    const detail = this._detailStack.length ? this._detailStack[this._detailStack.length - 1] : null;
    const searching = Boolean(this._browseQuery.trim());
    const pills = (searching ? [['all', 'Everything']].concat(BROWSE_TABS.map(([k, l]) => [k, l])) : BROWSE_TABS.map(([k, l]) => [k, l]))
      .map(([k, label]) => {
        const active = searching ? this._browseScope === k : this._browseTab === k;
        return `<button class="fs-chip ${active ? 'on' : ''}" data-btab="${k}" type="button">${label}</button>`;
      }).join('');

    const sources = [['all', 'All sources'], ['library', 'Library'], ['favorites', 'Favorites']]
      .map(([k, label]) => `<button class="fs-chip sm ${this._browseSource === k ? 'on' : ''}" data-bsrc="${k}" type="button">${label}</button>`)
      .join('');

    const showSort = !searching || this._browseSource === 'favorites';
    const sortHtml = showSort ? `<label class="fs-sort">${SVG_SORT}<select id="fs-sort" aria-label="Sort">
      ${SORT_OPTIONS.map(([v, l]) => `<option value="${v}" ${v === this._browseSort ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>` : '';

    let contentHtml = '';
    const tileLookup = new Map();

    if (detail) {
      const h = detail.item;
      const isArtist = h.media_type === 'artist';
      const kids = detail.children || [];
      const countText = detail.children ? `${kids.length} ${isArtist ? 'albums' : 'tracks'}` : '';
      const subText = [this._artistText(h), countText].filter(Boolean).join(' · ');
      let body = '';
      if (detail.error) body = '<div class="fs-err">' + this._esc(detail.error) + '</div>';
      else if (!detail.children) body = '<div class="fs-empty">Loading…</div>';
      else if (isArtist) {
        const mapped = kids.map((c, i) => {
          const obj = { uri: c.media_content_id, name: c.title, media_type: 'album', image: c.thumbnail || '' };
          tileLookup.set(obj.uri, obj);
          return this._renderTileHtml(obj, i);
        }).join('');
        body = '<div class="fs-grid">' + mapped + '</div>';
      } else {
        body = '<div class="fs-rows fs-browse-rows">' + kids.map((c, i) => this._renderTrackRowHtml(c, i + 1, h)).join('') + '</div>';
      }
      contentHtml = `
        <div class="fs-dhead">
          <button class="fs-back" id="fs-d-back" type="button" aria-label="Back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></button>
          <div class="fs-dart ${isArtist ? 'round' : ''}">${this._imgHtml(h.image)}</div>
          <div class="fs-dtext">
            <div class="fs-dname">${this._esc(h.name)}</div>
            ${subText ? '<div class="fs-dsub">' + this._esc(subText) + '</div>' : ''}
          </div>
          <div class="fs-dact">
            ${isArtist ? '<button class="fs-chip" id="fs-d-play" type="button"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>Play</button>' : `
              <button class="fs-chip ghost" id="fs-d-shuf" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>Shuffle</button>
              <button class="fs-chip solid" id="fs-d-play" type="button"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>Play</button>
              <button class="fs-chip ghost" id="fs-d-add" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h13M3 11h13M3 16h8M18 13v8M14 17h8"/></svg>Add to queue</button>
            `}
          </div>
        </div>
        ${body}
      `;
    } else if (this._browseError) {
      contentHtml = '<div class="fs-err">' + this._esc(this._browseError) + '</div>';
    } else if (searching && this._browseScope === 'all') {
      if (!this._browseResults) {
        contentHtml = '<div class="fs-empty">Searching…</div>';
      } else {
        const sections = BROWSE_TABS.filter(([k]) => (this._browseResults[k] || []).length > 0).map(([k, label]) => {
          const arr = this._browseResults[k];
          const inner = k === 'songs'
            ? '<div class="fs-rows fs-browse-rows">' + arr.map((it, i) => this._renderTrackRowHtml(it, i + 1, null)).join('') + '</div>'
            : '<div class="fs-grid">' + arr.map((it, i) => { tileLookup.set(it.uri, it); return this._renderTileHtml(it, i); }).join('') + '</div>';
          return `<section class="fs-group">
            <div class="fs-ghead">
              <span class="fs-gname">${label}</span>
              ${arr.length >= 8 ? `<button class="fs-chip sm" data-showall="${k}" type="button">Show all ${label.toLowerCase()}</button>` : ''}
            </div>
            ${inner}
          </section>`;
        }).join('');
        contentHtml = sections || (this._browseLoading ? '<div class="fs-empty">Searching…</div>' : `<div class="fs-empty">Nothing found for "${this._esc(this._browseQuery)}".</div>`);
      }
    } else if (this._browseLoading && !this._browseItems.length) {
      contentHtml = '<div class="fs-empty">Loading…</div>';
    } else if (!this._browseItems.length) {
      contentHtml = `<div class="fs-empty">${searching ? `Nothing found for "${this._esc(this._browseQuery)}".` : 'No items found.'}</div>`;
    } else {
      const curTab = searching ? this._browseScope : this._browseTab;
      const staleCls = this._browseStale ? ' stale' : '';
      if (curTab === 'songs') {
        contentHtml = '<div class="fs-list' + staleCls + '"><div class="fs-rows">' + this._browseItems.map((it, i) => this._renderTrackRowHtml(it, i + 1, null)).join('') + '</div></div>';
      } else {
        contentHtml = '<div class="fs-list' + staleCls + '"><div class="fs-grid">' + this._browseItems.map((it, i) => { tileLookup.set(it.uri, it); return this._renderTileHtml(it, i); }).join('') + '</div></div>';
      }
      if (this._browseMore) {
        contentHtml += `<button class="fs-chip fs-more" id="fs-b-more" type="button" ${this._browseLoading ? 'disabled' : ''}>${this._browseLoading ? 'Loading…' : 'Show more'}</button>`;
      }
    }

    const activeEl = this.shadowRoot.activeElement;
    const keepFocus = activeEl && activeEl.id === 'fs-search-inp';
    const selPos = keepFocus ? activeEl.selectionStart : null;

    center.innerHTML = `
      <div class="fs-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
        <input id="fs-search-inp" type="search" placeholder="Search" value="${this._esc(this._browseQuery)}" aria-label="Search music">
        ${this._browseQuery ? '<button class="fs-search-clear" id="fs-search-clear" type="button" aria-label="Clear search">&times;</button>' : ''}
      </div>
      <div class="fs-pills">${pills}</div>
      <div class="fs-filters"><span class="fs-from">From</span>${sources}${sortHtml}</div>
      <div class="fs-scroll">${contentHtml}</div>
    `;

    const inp = center.querySelector('#fs-search-inp');
    if (inp) {
      if (keepFocus) {
        inp.focus();
        if (selPos != null) inp.setSelectionRange(selPos, selPos);
      }
      inp.addEventListener('input', () => {
        this._browseQuery = inp.value;
        if (!this._browseQuery.trim()) this._browseScope = 'all';
        this._browseStale = true;
        const sc = center.querySelector('.fs-list, .fs-results');
        if (sc) sc.classList.add('stale');
        clearTimeout(this._searchTimer);
        this._searchTimer = setTimeout(() => {
          this._searchTimer = null;
          this._loadBrowse(true);
        }, 350);
      });
    }
    const clr = center.querySelector('#fs-search-clear');
    if (clr) clr.addEventListener('click', () => {
      this._browseQuery = '';
      this._browseScope = 'all';
      this._loadBrowse(true);
    });

    center.querySelectorAll('[data-btab]').forEach((b) => {
      b.addEventListener('click', () => {
        if (this._browseQuery.trim()) this._browseScope = b.dataset.btab;
        else this._browseTab = b.dataset.btab;
        this._loadBrowse(true);
      });
    });
    center.querySelectorAll('[data-bsrc]').forEach((b) => {
      b.addEventListener('click', () => {
        this._browseSource = b.dataset.bsrc;
        this._loadBrowse(true);
      });
    });
    const sortSel = center.querySelector('#fs-sort');
    if (sortSel) sortSel.addEventListener('change', () => {
      this._browseSort = sortSel.value;
      this._loadBrowse(true);
    });
    center.querySelectorAll('[data-showall]').forEach((b) => {
      b.addEventListener('click', () => {
        this._browseScope = b.dataset.showall;
        this._loadBrowse(true);
      });
    });
    const more = center.querySelector('#fs-b-more');
    if (more) more.addEventListener('click', () => this._loadBrowse(false));

    center.querySelectorAll('[data-buri]').forEach((b) => {
      b.addEventListener('click', () => {
        if (this._browseStale) return;
        const it = tileLookup.get(b.dataset.buri);
        if (!it) return;
        if (it.media_type === 'radio' || (it.can_expand === false && it.can_play)) {
          this._playMedia(it.uri, it.media_type, 'play');
        } else {
          this._openDetail(it);
        }
      });
    });

    center.querySelectorAll('[data-play-uri]').forEach((b) => {
      b.addEventListener('click', () => {
        if (this._browseStale) return;
        const uri = b.dataset.playUri;
        const pUri = b.dataset.parentUri;
        const pType = b.dataset.parentType;
        if (detail && detail.children && pUri && (pType === 'playlist' || pType === 'album')) {
          const idx = Number(b.dataset.playIdx);
          if (Number.isFinite(idx) && detail.children[idx]) {
            this._playFromTrack(detail.children, idx, detail.item);
            return;
          }
          this._playMedia(pUri, pType, 'replace', { start_item: uri, shuffle: false });
        } else {
          this._playMedia(uri, b.dataset.playType || 'track', 'play');
        }
      });
    });

    center.querySelectorAll('[data-menu]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this._menuUri = this._menuUri === b.dataset.menu ? null : b.dataset.menu;
        this._renderFsCenter();
      });
    });
    center.querySelectorAll('[data-mact]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this._playMedia(b.dataset.muri, 'track', b.dataset.mact);
        this._renderFsCenter();
      });
    });

    if (detail) {
      const db = center.querySelector('#fs-d-back');
      if (db) db.addEventListener('click', () => { this._detailStack.pop(); this._renderFsCenter(); });
      const dp = center.querySelector('#fs-d-play');
      if (dp) dp.addEventListener('click', () => this._playList(detail.item, false));
      const ds = center.querySelector('#fs-d-shuf');
      if (ds) ds.addEventListener('click', () => this._playList(detail.item, true));
      const da = center.querySelector('#fs-d-add');
      if (da) da.addEventListener('click', () => this._playMedia(detail.item.uri, detail.item.media_type, 'add'));
    }
  }

  _tickProgress() {
    if (this._isPickerPreview() || !this._hass) return;
    const st = this._st(this._activeEntityId());
    if (!st || st.state !== 'playing') return;
    if (!this._draggingSeek) this._updateSeek(st);
    if (this._overlayOpen && !this._draggingFsSeek) this._updateFsSeek(st);
  }

  _updateFsSeek(st) {
    const a = st && st.attributes ? st.attributes : {};
    const dur = Number(a.media_duration) || 0;
    let pos = Number(a.media_position) || 0;
    if (st.state === 'playing' && a.media_position_updated_at) {
      const el = (Date.now() - new Date(a.media_position_updated_at).getTime()) / 1000;
      if (Number.isFinite(el) && el > 0) pos += el;
    }
    if (dur > 0 && pos > dur) pos = dur;
    const pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
    const s = this.shadowRoot.getElementById('fs-seek');
    const tc = this.shadowRoot.getElementById('fs-t-cur');
    const tr = this.shadowRoot.getElementById('fs-t-rem');
    if (s) {
      s.value = String(Math.round(pct));
      s.style.background = `linear-gradient(90deg,#f59e0b ${pct}%,rgba(255,255,255,0.16) ${pct}%)`;
    }
    if (tc) tc.textContent = this._fmtSec(pos);
    if (tr) tr.textContent = dur > 0 ? '-' + this._fmtSec(Math.max(0, dur - pos)) : '—';
  }

  _updateSeek(st) {
    const $ = (id) => this.shadowRoot.getElementById(id);
    const a = st && st.attributes ? st.attributes : {};
    const dur = Number(a.media_duration) || 0;
    let pos = Number(a.media_position) || 0;
    if (st && st.state === 'playing' && a.media_position_updated_at) {
      const elapsed = (Date.now() - new Date(a.media_position_updated_at).getTime()) / 1000;
      if (Number.isFinite(elapsed) && elapsed > 0) pos += elapsed;
    }
    if (dur > 0 && pos > dur) pos = dur;

    $('t-cur').textContent = st && st.state === 'idle' && dur === 0 ? '0:00' : this._fmtSec(pos);
    $('t-dur').textContent = dur > 0 ? this._fmtSec(dur) : '—';
    const pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
    const seekSlider = $('seek-slider');
    if (seekSlider) {
      seekSlider.disabled = !this._hasFeature(st, FEATURE_SEEK);
      if (!this._draggingSeek) {
        seekSlider.value = String(Math.round(pct));
        seekSlider.style.background = `linear-gradient(90deg, #38bdf8 ${pct}%, rgba(148,163,184,0.22) ${pct}%)`;
      }
    }
  }

  _update() {
    if (!this._rendered) return;
    this._applyLayoutClasses();
    const $ = (id) => this.shadowRoot.getElementById(id);
    const activeId = this._activeEntityId();
    const st = this._st(activeId);
    const a = st && st.attributes ? st.attributes : {};
    const state = st ? st.state : 'unavailable';

    $('p-title').textContent = this._config.title || 'MUSIC';
    const subLabel = this._subtitleText(st);
    $('p-sub').textContent = subLabel;

    const playing = this._sounding();
    const stTxt = this._stateText(st);
    const mState = $('m-state');
    if (playing) {
      mState.textContent = 'PLAYING';
      mState.className = 'mState playing';
    } else if (stTxt === 'Paused') {
      mState.textContent = 'PAUSED';
      mState.className = 'mState paused';
    } else if (stTxt) {
      mState.textContent = stTxt.toUpperCase();
      mState.className = 'mState';
    } else if (state === 'idle') {
      mState.textContent = a.media_title ? 'IDLE · LAST PLAYED' : 'IDLE';
      mState.className = 'mState';
    } else {
      mState.textContent = String(state || 'OFF').toUpperCase();
      mState.className = 'mState';
    }

    const title = a.media_title || (!st ? 'Player not found' : state === 'idle' || state === 'off' ? 'Nothing Playing' : this._speakerName(activeId, st));
    const subParts = [];
    if (a.media_artist) subParts.push(a.media_artist);
    if (a.source) subParts.push(a.source);
    else if (a.media_album_name && a.media_album_name !== title) subParts.push(a.media_album_name);
    $('m-title').textContent = title;
    $('m-sub').textContent = subParts.length ? subParts.join(' · ') : subLabel;

    const pic = a.entity_picture_local || a.entity_picture || '';
    const artImg = $('art-img');
    const artFb = $('art-fb');
    if (pic) {
      if (artImg.getAttribute('src') !== pic) artImg.src = pic;
      artImg.hidden = false;
      artFb.style.display = 'none';
    } else {
      artImg.hidden = true;
      artFb.style.display = 'flex';
    }

    $('ic-play').innerHTML = playing
      ? '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>'
      : '<path d="M8 5v14l11-7z"/>';

    $('b-shuf').classList.toggle('active', Boolean(a.shuffle));
    $('b-shuf').disabled = !this._hasFeature(st, FEATURE_SHUFFLE);
    $('b-prev').disabled = !this._hasFeature(st, FEATURE_PREVIOUS);
    $('b-next').disabled = !this._hasFeature(st, FEATURE_NEXT);
    $('b-stop').disabled = !this._hasFeature(st, FEATURE_STOP);
    $('b-rep').classList.toggle('active', Boolean(a.repeat) && a.repeat !== 'off');
    $('b-rep').disabled = !this._hasFeature(st, FEATURE_REPEAT);
    $('rep-one').hidden = a.repeat !== 'one';
    $('b-browse').disabled = false;
    $('b-queue').disabled = false;
    $('b-play').disabled = false;

    if (!this._isPickerPreview() && this._isUnavailable(st)) {
      for (const bid of ['b-play', 'b-prev', 'b-next', 'b-stop', 'b-shuf', 'b-rep', 'b-mute', 'b-browse', 'b-queue', 'seek-slider', 'vol-slider']) {
        const b = $(bid);
        if (b) b.disabled = true;
      }
    }

    this._updateSeek(st);

    const vol = Math.round(this._groupVolume() * 100);
    const muted = Boolean(a.is_volume_muted);
    $('b-mute').classList.toggle('muted', muted);
    $('b-mute').disabled = !this._hasFeature(st, FEATURE_VOLUME_MUTE);
    $('ic-vol').innerHTML = muted || vol === 0
      ? '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m16 9 5 6m0-6-5 6"/>'
      : '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/>';
    if (!this._draggingVol) {
      const vs = $('vol-slider');
      vs.disabled = !this._hasFeature(st, FEATURE_VOLUME_SET);
      vs.value = String(vol);
      vs.style.background = `linear-gradient(90deg, #cbd5e1 ${vol}%, rgba(148,163,184,0.22) ${vol}%)`;
      $('vol-pct').textContent = vol + '%';
    }

    const players = this._discoverPlayers();
    const spkCol = $('spk-col');
    if (!spkCol || spkCol.hidden) return;

    const groupMembers = Array.isArray(a.group_members) ? a.group_members : [];
    const canGroup = this._hasFeature(st, FEATURE_GROUPING);
    const spkRows = players.map((pid) => {
      const ps = this._st(pid);
      const isActive = pid === activeId;
      const inGroup = !isActive && groupMembers.includes(pid);
      const nm = this._speakerName(pid, ps);
      const pv = ps && ps.attributes && ps.attributes.volume_level != null
        ? Math.round(Number(ps.attributes.volume_level) * 100) + '%'
        : (ps ? ps.state : 'off');
      const joinBtn = !isActive && canGroup && this._hasFeature(ps, FEATURE_GROUPING)
        ? `<button class="add" data-join="${this._esc(pid)}" data-joined="${inGroup ? '1' : '0'}" type="button" title="${inGroup ? 'Remove from group' : 'Join group'}">${inGroup ? '−' : '+'}</button>`
        : '';
      return `<div class="sp ${isActive ? 'on' : ''}" data-pick="${this._esc(pid)}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/></svg>
        <div class="nm">${this._esc(nm)}</div>
        <div class="vv">${this._esc(pv)}</div>
        ${joinBtn}
      </div>`;
    }).join('');

    spkCol.innerHTML = '<div class="spkH">Speakers</div>' + spkRows;

    spkCol.querySelectorAll('.sp[data-pick]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target && e.target.closest('.add')) return;
        this._selectPlayer(row.dataset.pick);
        if (this._scanPlayers().mixGroup) this._saveChosen([row.dataset.pick]);
        this._lastSig = '';
        this._queueData = null;
        this._queueItems = [];
        this._update();
      });
    });

    spkCol.querySelectorAll('.add[data-join]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const oid = btn.dataset.join;
        if (btn.dataset.joined === '1') this._call('unjoin', { entity_id: oid });
        else this._call('join', { entity_id: activeId, group_members: [oid] });
      });
    });
  }
}

class LegacyMusicAssistantCustomCard extends CustomMediaCard {}

const EDITOR_SCHEMA = [
  {
    name: 'layout',
    selector: {
      select: {
        mode: 'dropdown',
        options: [
          { value: 'auto', label: 'Auto (adaptive)' },
          { value: 'stacked', label: 'Stacked (vertical)' },
        ],
      },
    },
  },
  { name: 'title', selector: { text: {} } },
  { name: 'subtitle', selector: { text: {} } },
  { name: 'show_artwork', selector: { boolean: {} } },
  { name: 'show_seek', selector: { boolean: {} } },
  { name: 'show_volume', selector: { boolean: {} } },
];

const EDITOR_LABELS = {
  layout: 'Card Layout',
  title: 'Header Title',
  subtitle: 'Header Subtitle (optional override)',
  show_artwork: 'Show album artwork',
  show_seek: 'Show seek bar',
  show_volume: 'Show inline volume slider',
};

const EDITOR_HELPERS = {
  show_artwork: 'When off, click the song title to open the full view.',
};

class CustomMediaCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._form = null;
  }

  setConfig(config) {
    this._config = Object.assign(
      {
        entity: '',
        layout: 'auto',
        title: 'MUSIC',
        subtitle: '',
        show_artwork: true,
        show_seek: true,
        show_volume: true,
      },
      config || {}
    );
    if (!this._config.entity && this._config.primary) this._config.entity = this._config.primary;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._form) this._form.hass = hass;
  }

  _render() {
    if (!this._form) {
      this.shadowRoot.innerHTML = '<style>:host{display:block;padding:4px 0;}</style><ha-form id="form"></ha-form>';
      this._form = this.shadowRoot.getElementById('form');
      this._form.schema = EDITOR_SCHEMA;
      this._form.computeLabel = (schema) => EDITOR_LABELS[schema.name] || schema.name;
      this._form.computeHelper = (schema) => EDITOR_HELPERS[schema.name] || '';
      this._form.addEventListener('value-changed', (e) => {
        if (!e.detail || !e.detail.value) return;
        const next = Object.assign({}, this._config, e.detail.value);
        delete next.primary;
        delete next.players;
        delete next.auto_discover_players;
        delete next.show_speakers;
        delete next.max_speakers;
        delete next.browse_path;
        this._config = next;
        this.dispatchEvent(new CustomEvent('config-changed', {
          bubbles: true,
          composed: true,
          detail: { config: next },
        }));
      });
    }
    this._form.hass = this._hass;
    this._form.data = this._config;
  }
}

if (!customElements.get('custom-media-card-editor')) {
  customElements.define('custom-media-card-editor', CustomMediaCardEditor);
}
if (!customElements.get('custom-media-card')) {
  customElements.define('custom-media-card', CustomMediaCard);
}
if (!customElements.get('music-assistant-custom-card')) {
  customElements.define('music-assistant-custom-card', LegacyMusicAssistantCustomCard);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'custom-media-card')) {
  window.customCards.push({
    type: 'custom-media-card',
    name: 'Custom Media Card',
    description: 'Dark glass media player card with adaptive sizing, auto-discovered speakers, and a full-size Music Assistant browse, queue, and rooms view.',
    preview: true,
    documentationURL: 'https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card',
  });
}
