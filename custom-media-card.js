const RETRY_BACKOFF_MS = 60000;
const FEATURE_SEEK = 2;
const FEATURE_VOLUME_SET = 4;
const FEATURE_VOLUME_MUTE = 8;
const FEATURE_PREVIOUS = 16;
const FEATURE_NEXT = 32;
const FEATURE_STOP = 4096;
const FEATURE_SHUFFLE = 32768;
const FEATURE_BROWSE = 131072;
const FEATURE_REPEAT = 262144;
const FEATURE_GROUPING = 524288;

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
  },
};

class CustomMediaCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._hass = null;
    this._config = {
      entity: '',
      players: [],
      layout: 'wide',
      title: 'MUSIC',
      subtitle: '',
      auto_discover_players: true,
      show_artwork: true,
      show_seek: true,
      show_volume: true,
      show_speakers: true,
      max_speakers: 2,
      browse_path: '',
    };
    this._selectedEntity = null;
    this._rendered = false;
    this._lastSig = '';
    this._tickTimer = null;
    this._draggingVol = false;
    this._draggingSeek = false;
    this._overlay = null;
    this._browseStack = [];
    this._browseToken = 0;
    this._browseInFlight = null;
    this._browseFailAt = new Map();
    this._queueToken = 0;
    this._queueInFlight = null;
    this._queueFailAt = new Map();
    this._boundKeydown = (e) => {
      if (e.key === 'Escape' && this._overlay) {
        this._closeOverlay();
      }
    };
  }

  static getConfigElement() {
    return document.createElement('custom-media-card-editor');
  }

  static getStubConfig(hass) {
    let entity = '';
    if (hass && hass.states) {
      const ids = Object.keys(hass.states).filter((id) => id.startsWith('media_player.'));
      entity = ids.find((id) => hass.states[id] && hass.states[id].state !== 'unavailable') || ids[0] || '';
    }
    return {
      entity,
      layout: 'wide',
      show_artwork: true,
      show_seek: true,
      show_volume: true,
      show_speakers: true,
    };
  }

  setConfig(config) {
    const raw = config || {};
    const entity = raw.entity || raw.primary || '';
    const players = Array.isArray(raw.players) ? raw.players.filter(Boolean) : [];
    const layout = ['wide', 'compact', 'stacked'].includes(raw.layout) ? raw.layout : 'wide';
    const maxSpeakers = Number.isFinite(Number(raw.max_speakers))
      ? Math.max(0, Math.min(12, Math.floor(Number(raw.max_speakers))))
      : 2;
    this._config = {
      entity,
      players,
      layout,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'MUSIC',
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle.trim() : '',
      auto_discover_players: raw.auto_discover_players !== false,
      show_artwork: raw.show_artwork !== false,
      show_seek: raw.show_seek !== false,
      show_volume: raw.show_volume !== false,
      show_speakers: raw.show_speakers !== false,
      max_speakers: maxSpeakers,
      browse_path: typeof raw.browse_path === 'string' ? raw.browse_path.trim() : '',
    };
    this._selectedEntity = null;
    this._lastSig = '';
    if (!this._rendered) this._renderShell();
    this._applyLayoutClasses();
    this._update();
  }

  getCardSize() {
    if (this._config.layout === 'stacked') return 5;
    return 3;
  }

  getGridOptions() {
    if (this._config.layout === 'stacked') {
      return { columns: 6, rows: 6, min_columns: 3, min_rows: 1 };
    }
    if (this._config.layout === 'compact') {
      return { columns: 9, rows: 4, min_columns: 3, min_rows: 1 };
    }
    return { columns: 12, rows: 7, min_columns: 3, min_rows: 1 };
  }


  connectedCallback() {
    if (!this._rendered) this._renderShell();
    if (!this._tickTimer) {
      this._tickTimer = setInterval(() => this._tickProgress(), 1000);
    }
    this._applyLayoutClasses();
    this._update();
    this._watchSize();
  }

  disconnectedCallback() {
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    this._closeOverlay();
    this._draggingVol = false;
    this._draggingSeek = false;
    this._browseToken++;
    this._queueToken++;
    this._browseInFlight = null;
    this._queueInFlight = null;
  }

  _isPickerPreview() {
    if (typeof this.closest === 'function') {
      if (this.closest('hui-card-picker')) return true;
      if (this.closest('hui-card-preview') && !this._config.entity) return true;
    }
    if (!this._hass || !this._hass.states) return true;
    if (!this._config.entity && !this._config.players.length && !this._config.auto_discover_players) {
      return true;
    }
    return false;
  }

  _discoverPlayers() {
    if (this._isPickerPreview()) {
      return [DEMO_STATE.entity_id, DEMO_OTHER.entity_id];
    }
    const out = [];
    const seen = new Set();
    const missing = [];
    const states = this._hass && this._hass.states ? this._hass.states : null;
    const add = (id) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      if (states && !states[id]) {
        missing.push(id);
        return;
      }
      out.push(id);
    };
    add(this._config.entity);
    for (const id of this._config.players) add(id);
    this._missingConfigured = missing;
    if (this._config.auto_discover_players && this._hass && this._hass.states) {
      const primarySt = this._config.entity ? this._hass.states[this._config.entity] : null;
      const primaryIsMa = Boolean(
        primarySt && primarySt.attributes && (primarySt.attributes.app_id === 'music_assistant' || primarySt.attributes.mass_player_type)
      );
      for (const [id, st] of Object.entries(this._hass.states)) {
        if (!id.startsWith('media_player.') || !st || st.state === 'unavailable') continue;
        const a = st.attributes || {};
        if (primaryIsMa) {
          if (a.app_id === 'music_assistant' || a.mass_player_type) add(id);
        } else {
          add(id);
        }
      }
    }
    if (!out.length && missing.length) out.push(missing[0]);
    return out;
  }

  _activeEntityId() {
    const players = this._discoverPlayers();
    if (this._selectedEntity && players.includes(this._selectedEntity)) {
      return this._selectedEntity;
    }
    if (!this._isPickerPreview() && this._hass && this._hass.states) {
      const playing = players.find((id) => this._hass.states[id] && this._hass.states[id].state === 'playing');
      if (playing) return playing;
    }
    return players[0] || this._config.entity || '';
  }

  _st(id) {
    if (this._isPickerPreview()) {
      if (id === DEMO_STATE.entity_id) return DEMO_STATE;
      if (id === DEMO_OTHER.entity_id) return DEMO_OTHER;
      return DEMO_STATE;
    }
    return this._hass && this._hass.states && this._hass.states[id] ? this._hass.states[id] : null;
  }

  _sig() {
    if (this._isPickerPreview()) {
      return 'preview|' + this._config.layout + '|' + this._config.title + '|' + this._config.subtitle + '|' +
        (this._config.show_artwork ? '1' : '0') + (this._config.show_seek ? '1' : '0') +
        (this._config.show_volume ? '1' : '0') + (this._config.show_speakers ? '1' : '0');
    }
    const players = this._discoverPlayers();
    let s = String(this._selectedEntity || '') + '|' + this._config.layout + '|' + this._config.title + '|' + this._config.subtitle;
    for (const id of players) {
      const st = this._st(id);
      const a = st && st.attributes ? st.attributes : {};
      s += '|' + id + ':' + (st ? st.state : '') + ':' +
        (a.media_title || '') + ':' + (a.media_artist || '') + ':' + (a.media_album_name || '') + ':' +
        (a.source || '') + ':' + (a.app_name || '') + ':' +
        (a.volume_level != null ? Math.round(Number(a.volume_level) * 100) : '') + ':' +
        (a.is_volume_muted ? '1' : '0') + ':' +
        (a.shuffle ? '1' : '0') + ':' + (a.repeat || '') + ':' +
        (a.media_position || 0) + ':' + (a.media_duration || 0) + ':' +
        (a.entity_picture_local || a.entity_picture || '') + ':' +
        (a.supported_features || 0) + ':' +
        (Array.isArray(a.group_members) ? a.group_members.join(',') : '');
    }
    return s;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._rendered) this._renderShell();
    const sig = this._sig();
    if (sig === this._lastSig) return;
    this._lastSig = sig;
    this._update();
  }

  _call(service, data) {
    if (this._isPickerPreview() || !this._hass || typeof this._hass.callService !== 'function') return;
    const target = data && data.entity_id;
    if (typeof target === 'string' && this._hass.states && this._isUnavailable(this._hass.states[target])) return;
    try {
      const p = this._hass.callService('media_player', service, data);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }

  _moreInfo(entityId) {
    if (!entityId || this._isPickerPreview()) return;
    this.dispatchEvent(new CustomEvent('hass-more-info', {
      bubbles: true,
      composed: true,
      detail: { entityId },
    }));
  }

  _navigate(path) {
    if (!path) return;
    try {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    } catch (_) {
      window.location.href = path;
    }
  }

  _fmtSec(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  _speakerName(id, st) {
    if (!st) return 'Missing player';
    return (st.attributes && st.attributes.friendly_name) ||
      String(id || '').replace(/^media_player\./, '').replace(/_/g, ' ') || 'Media player';
  }

  _isUnavailable(st) {
    return !st || st.state === 'unavailable';
  }

  _subtitleText(st) {
    if (this._config.subtitle) return this._config.subtitle;
    const a = st && st.attributes ? st.attributes : {};
    if (a.app_id === 'music_assistant' || a.mass_player_type) return 'Music Assistant';
    if (a.app_name) return String(a.app_name);
    if (a.source) return String(a.source);
    return 'Media Player';
  }

  _hasFeature(st, bit) {
    const f = st && st.attributes && Number.isFinite(Number(st.attributes.supported_features))
      ? Number(st.attributes.supported_features)
      : null;
    if (f === null) return true;
    return (f & bit) !== 0;
  }

  _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
      const fixed = (v) => !!v && v !== 'auto' && !/%\s*$/.test(v);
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
    const imposed = !!cell || this._heightImposed();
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

  _applyLayoutClasses() {
    if (!this._rendered) return;
    const panel = this.shadowRoot.getElementById('panel');
    if (!panel) return;
    const fit = this._fit || 'full';
    const showSpk = this._config.show_speakers && this._config.layout !== 'compact' && fit !== 'strip' && fit !== 'compact';
    panel.className = 'panel layout-' + this._config.layout + ' fit-' + fit +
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
          grid-template-columns: 112px minmax(0, 1fr) 236px;
          gap: 12px;
          padding: 9px 14px;
          align-items: center;
        }
        .panel.no-art { grid-template-columns: minmax(0, 1fr) 236px; }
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
          min-height: 104px;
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
        .compactSpk {
          display: none;
          align-items: center;
          gap: 5px;
          padding: 3px 10px;
          border-radius: 999px;
          background: rgba(56, 189, 248, 0.12);
          border: 1px solid rgba(56, 189, 248, 0.4);
          color: #7dd3fc;
          font-size: 11.5px;
          font-weight: 700;
          cursor: pointer;
          max-width: 170px;
          min-width: 0;
        }
        .compactSpkName {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          min-width: 0;
        }
        .compactSpk:hover { background: rgba(56, 189, 248, 0.22); color: #ffffff; }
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
        .spkList {
          display: flex;
          flex-direction: column;
          gap: 6px;
          min-width: 0;
          max-height: 130px;
          overflow-y: auto;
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

        .overlay {
          position: fixed;
          inset: 0;
          z-index: 999;
          background: rgba(2, 6, 23, 0.72);
          backdrop-filter: blur(6px);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
        }
        .overlay[hidden] { display: none; }
        .drawer {
          width: min(560px, 100%);
          max-height: min(520px, 85vh);
          background: linear-gradient(160deg, #0f192d, #091020);
          border: 1px solid rgba(56, 189, 248, 0.32);
          border-radius: 16px;
          box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .drawerHead {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 13px 16px;
          border-bottom: 1px solid rgba(148, 163, 184, 0.16);
        }
        .drawerTitle {
          flex: 1;
          font-size: 15px;
          font-weight: 800;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: #f8fafc;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .drawerBtn {
          height: 30px;
          padding: 0 10px;
          border-radius: 8px;
          background: rgba(30, 41, 59, 0.85);
          border: 1px solid rgba(148, 163, 184, 0.24);
          color: #e2e8f0;
          font-size: 12.5px;
          font-weight: 700;
          cursor: pointer;
        }
        .drawerBtn:hover { border-color: rgba(56, 189, 248, 0.55); color: #ffffff; }
        .drawerBody {
          padding: 12px 14px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 8px;
          min-height: 160px;
        }
        .drawerMsg {
          color: #94a3b8;
          font-size: 13.5px;
          padding: 18px 8px;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
        }
        .dItem {
          display: flex;
          align-items: center;
          gap: 11px;
          padding: 8px 11px;
          border-radius: 11px;
          background: rgba(15, 23, 42, 0.72);
          border: 1px solid rgba(148, 163, 184, 0.16);
          cursor: pointer;
          text-align: left;
          color: #f1f5f9;
          width: 100%;
          transition: border-color 0.14s ease, background 0.14s ease;
        }
        .dItem:hover { border-color: rgba(56, 189, 248, 0.5); background: rgba(30, 41, 59, 0.85); }
        .dItem.current { border-color: rgba(56, 189, 248, 0.6); background: rgba(56, 189, 248, 0.12); }
        .dThumb {
          width: 38px;
          height: 38px;
          border-radius: 8px;
          object-fit: cover;
          background: rgba(30, 58, 95, 0.7);
          flex: 0 0 38px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #7dd3fc;
          font-size: 16px;
          font-weight: 800;
        }
        .dMeta { flex: 1; min-width: 0; }
        .dName {
          font-size: 14px;
          font-weight: 700;
          color: #f8fafc;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .dSub {
          font-size: 12px;
          color: #94a3b8;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .dTag {
          font-size: 11px;
          font-weight: 800;
          color: #7dd3fc;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          flex: 0 0 auto;
        }


        @container (max-width: 640px) {
          .panel.layout-wide,
          .panel.layout-compact {
            grid-template-columns: minmax(0, 1fr);
            gap: 10px;
            padding: 12px;
          }
          .panel.layout-wide .art,
          .panel.layout-compact .art {
            width: 96px;
            justify-self: center;
          }
          .panel.layout-wide .art .artFallback,
          .panel.layout-compact .art .artFallback {
            padding: 6px;
            gap: 4px;
          }
          .panel.layout-wide .art svg.fbIcon,
          .panel.layout-compact .art svg.fbIcon {
            width: 38px;
            height: 38px;
          }
          .panel.layout-wide .art .tag,
          .panel.layout-compact .art .tag {
            font-size: 8px;
            letter-spacing: 0.04em;
            white-space: normal;
          }
          .panel.layout-wide .spk {
            border-left: none;
            border-top: 1px solid rgba(148, 163, 184, 0.14);
            padding-left: 0;
            padding-top: 10px;
          }
          .panel.layout-wide .trans,
          .panel.layout-compact .trans {
            flex-wrap: wrap;
            row-gap: 8px;
          }
          .panel.layout-wide .trans .volRow,
          .panel.layout-compact .trans .volRow {
            flex: 1 1 100%;
            max-width: none;
            margin-left: 0;
          }
        }
        .panel.layout-wide.fit-full .trans { gap: 6px; }
        .panel.layout-wide.fit-full .mTitle { font-size: 25px; }
        .panel.layout-wide.fit-full .mMain { gap: 5px; }

        .panel.layout-wide.fit-compact,
        .panel.layout-wide.no-spk.fit-compact,
        .panel.layout-compact.fit-compact {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr);
          gap: 10px;
          padding: 8px 12px;
          align-items: center;
          overflow: hidden;
        }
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
        .panel.fit-compact.fit-h-sm .mTop { display: flex; margin: 0; }
        .panel.fit-compact.fit-h-sm .compactSpk { padding-top: 1px; padding-bottom: 1px; }
        .panel.layout-wide.fit-compact.fit-h-sm .tb { width: 30px; height: 30px; min-width: 30px; min-height: 30px; max-width: 30px; max-height: 30px; flex-basis: 30px; }
        .panel.layout-wide.fit-compact.fit-h-sm .tb.play { width: 36px; height: 36px; min-width: 36px; min-height: 36px; max-width: 36px; max-height: 36px; flex-basis: 36px; }
        .panel.layout-wide.fit-compact.fit-h-sm .mTitle { font-size: 16px; }
        .panel.layout-wide.fit-compact.fit-h-sm .mSub { font-size: 12px; }
        .panel.fit-compact.fit-h-sm .mTop .ptitle,
        .panel.fit-compact.fit-h-sm .mState { display: none; }
        .panel.fit-compact.fit-h-sm .mTop:not(:has(.compactSpk.fitShow)) { display: none; }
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

        .panel .compactSpk.fitShow { display: inline-flex; }
        .panel.fit-strip .compactSpk { max-width: 120px; padding: 2px 8px; }
        .panel.fit-strip.fit-w-xs .compactSpk { display: none !important; }

        .panel.fit-strip {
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
        .panel.fit-narrow .spkList { width: 100%; max-height: none; align-items: stretch; }
        .panel.fit-narrow .sp { width: 100%; box-sizing: border-box; }
        .panel.fit-narrow .art { width: min(100%, 72px); }
        .panel.fit-narrow .art .tag { display: none; }
        .panel.fit-narrow .trans { flex-wrap: wrap; justify-content: center; gap: 5px; }
        .panel.fit-narrow .tb { width: 32px; height: 32px; min-width: 32px; min-height: 32px; max-width: 32px; max-height: 32px; flex-basis: 32px; }
        .panel.fit-narrow .tb.play { width: 40px; height: 40px; min-width: 40px; min-height: 40px; max-width: 40px; max-height: 40px; flex-basis: 40px; }
        .panel.fit-narrow .volRow { flex: 1 1 100%; max-width: none; margin-left: 0; }
        .panel.fit-narrow .mTitle { font-size: 18px; }
</style>
      <div class="panel layout-wide" id="panel">
        <div class="art" id="art" title="Browse media">
          <img id="art-img" hidden alt="Album art">
          <div class="artFallback" id="art-fb">
<svg class="fbIcon" viewBox="0 0 64 64" fill="none" stroke="#38bdf8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 38a10 10 0 0 1-.8-19.9A14 14 0 0 1 44 16a10 10 0 0 1 2 19.8H18z" fill="rgba(56,189,248,0.16)"/>
              <path d="M22 44v6M32 44v9M42 44v6M27 50v5M37 50v5" stroke="#7dd3fc"/>
            </svg>
            <div class="tag">SOUND · TAP FOR<br>BROWSE</div>
          </div>
        </div>

        <div class="mMain">
          <div class="mTop">
            <div class="ptitle"><span class="bar"></span><span id="p-title">MUSIC</span> <span class="sub" id="p-sub">Media Player</span></div>
            <div class="mRight">
              <button class="compactSpk" id="compact-spk" type="button" title="Switch speaker"></button>
              <div class="mState" id="m-state">IDLE</div>
            </div>
          </div>
          <div class="mInfo">
            <div class="mTitle" id="m-title">Nothing Playing</div>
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
            <button class="tb" id="b-queue" type="button" title="Queue &amp; Sources">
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
      </div>

      <div class="overlay" id="overlay" hidden>
        <div class="drawer" id="drawer" role="dialog" aria-modal="true">
          <div class="drawerHead">
            <button class="drawerBtn" id="d-back" type="button" hidden>Back</button>
            <div class="drawerTitle" id="d-title">Browse</div>
            <button class="drawerBtn" id="d-refresh" type="button" hidden>Refresh</button>
            <button class="drawerBtn" id="d-close" type="button">Close</button>
          </div>
          <div class="drawerBody" id="d-body"></div>
        </div>
      </div>
    `;

    const $ = (id) => this.shadowRoot.getElementById(id);

    $('art-img').addEventListener('error', () => {
      $('art-img').hidden = true;
      $('art-fb').style.display = 'flex';
    });

    const openBrowse = () => {
      if (this._config.browse_path) {
        this._navigate(this._config.browse_path);
        return;
      }
      this._openBrowse();
    };
    const openQueue = () => {
      if (this._config.browse_path) {
        this._navigate(this._config.browse_path);
        return;
      }
      this._openQueue();
    };

    $('art').addEventListener('click', openBrowse);
    $('b-browse').addEventListener('click', openBrowse);
    $('b-queue').addEventListener('click', openQueue);

    $('d-close').addEventListener('click', () => this._closeOverlay());
    $('overlay').addEventListener('click', (e) => {
      if (e.target === $('overlay')) this._closeOverlay();
    });
    $('d-back').addEventListener('click', () => {
      if (this._overlay !== 'browse' || this._browseStack.length <= 1) return;
      this._browseStack.pop();
      const top = this._browseStack[this._browseStack.length - 1];
      this._loadBrowse(top.contentType, top.contentId, top.title, true);
    });
    $('d-refresh').addEventListener('click', () => {
      if (this._overlay === 'queue') this._loadQueue(true);
    });

    $('compact-spk').addEventListener('click', () => {
      const players = this._discoverPlayers();
      if (players.length < 2) return;
      const cur = this._activeEntityId();
      const idx = players.indexOf(cur);
      this._selectedEntity = players[(idx + 1) % players.length];
      this._lastSig = '';
      this._update();
    });

    $('b-play').addEventListener('click', () => this._call('media_play_pause', { entity_id: this._activeEntityId() }));
    $('b-prev').addEventListener('click', () => this._call('media_previous_track', { entity_id: this._activeEntityId() }));
    $('b-next').addEventListener('click', () => this._call('media_next_track', { entity_id: this._activeEntityId() }));
    $('b-stop').addEventListener('click', () => this._call('media_stop', { entity_id: this._activeEntityId() }));
    $('b-shuf').addEventListener('click', () => {
      const id = this._activeEntityId();
      const st = this._st(id);
      const cur = Boolean(st && st.attributes && st.attributes.shuffle);
      this._call('shuffle_set', { entity_id: id, shuffle: !cur });
    });
    $('b-rep').addEventListener('click', () => {
      const id = this._activeEntityId();
      const st = this._st(id);
      const cur = (st && st.attributes && st.attributes.repeat) || 'off';
      const next = cur === 'off' ? 'all' : cur === 'all' ? 'one' : 'off';
      this._call('repeat_set', { entity_id: id, repeat: next });
    });
    $('b-mute').addEventListener('click', () => {
      const id = this._activeEntityId();
      const st = this._st(id);
      const muted = Boolean(st && st.attributes && st.attributes.is_volume_muted);
      this._call('volume_mute', { entity_id: id, is_volume_muted: !muted });
    });

    const volSlider = $('vol-slider');
    volSlider.addEventListener('input', () => {
      this._draggingVol = true;
      const v = Number(volSlider.value);
      $('vol-pct').textContent = v + '%';
      volSlider.style.background = `linear-gradient(90deg, #cbd5e1 ${v}%, rgba(148,163,184,0.22) ${v}%)`;
    });
    volSlider.addEventListener('change', () => {
      this._draggingVol = false;
      const v = Number(volSlider.value) / 100;
      this._call('volume_set', { entity_id: this._activeEntityId(), volume_level: v });
    });

    const seekSlider = $('seek-slider');
    seekSlider.addEventListener('input', () => {
      this._draggingSeek = true;
      const id = this._activeEntityId();
      const st = this._st(id);
      const dur = Number(st && st.attributes && st.attributes.media_duration) || 0;
      if (dur > 0) {
        const pos = (Number(seekSlider.value) / 100) * dur;
        $('t-cur').textContent = this._fmtSec(pos);
      }
    });
    seekSlider.addEventListener('change', () => {
      this._draggingSeek = false;
      const id = this._activeEntityId();
      const st = this._st(id);
      const dur = Number(st && st.attributes && st.attributes.media_duration) || 0;
      if (dur > 0 && this._hasFeature(st, FEATURE_SEEK)) {
        const pos = (Number(seekSlider.value) / 100) * dur;
        this._call('media_seek', { entity_id: id, seek_position: pos });
      }
    });
  }

  _closeOverlay() {
    this._overlay = null;
    this._browseStack = [];
    this._browseToken++;
    this._queueToken++;
    this._browseInFlight = null;
    this._queueInFlight = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._boundKeydown);
    }
    if (!this._rendered) return;
    const ov = this.shadowRoot.getElementById('overlay');
    if (ov) ov.hidden = true;
  }

  _openOverlay(mode, title) {
    this._overlay = mode;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._boundKeydown);
      window.addEventListener('keydown', this._boundKeydown);
    }
    const $ = (id) => this.shadowRoot.getElementById(id);
    $('d-title').textContent = title;
    $('d-back').hidden = mode !== 'browse' || this._browseStack.length <= 1;
    $('d-refresh').hidden = mode !== 'queue';
    $('overlay').hidden = false;
  }

  _openBrowse() {
    const id = this._activeEntityId();
    if (!id || this._isPickerPreview()) return;
    this._browseStack = [{ contentType: '', contentId: '', title: 'Browse Media' }];
    this._openOverlay('browse', 'Browse Media');
    this._loadBrowse('', '', 'Browse Media', false);
  }

  _isMaPlayer(st) {
    const a = st && st.attributes ? st.attributes : {};
    return Boolean(a.app_id === 'music_assistant' || a.mass_player_type);
  }

  _browseTargetId() {
    const activeId = this._activeEntityId();
    const activeSt = this._st(activeId);
    const canBrowse = (id) => {
      const st = this._hass && this._hass.states ? this._hass.states[id] : null;
      return !!st && st.state !== 'unavailable' && this._hasFeature(st, FEATURE_BROWSE);
    };
    if (canBrowse(activeId) && this._isMaPlayer(activeSt)) return { id: activeId, source: false };
    for (const id of this._discoverPlayers()) {
      const st = this._hass && this._hass.states ? this._hass.states[id] : null;
      if (canBrowse(id) && this._isMaPlayer(st)) return { id, source: false };
    }
    if (canBrowse(activeId)) return { id: activeId, source: false };
    for (const id of this._discoverPlayers()) {
      if (canBrowse(id)) return { id, source: false };
    }
    return { id: activeId, source: true };
  }

  async _loadBrowse(contentType, contentId, title, isBack) {
    const $ = (id) => this.shadowRoot.getElementById(id);
    const target = this._browseTargetId();
    const entityId = target.id;
    const st = this._st(entityId);
    $('d-title').textContent = title || 'Browse Media';
    $('d-back').hidden = this._browseStack.length <= 1;

    if (!this._hass || typeof this._hass.callWS !== 'function' || (!target.source && (!st || !this._hasFeature(st, FEATURE_BROWSE)))) {
      $('d-body').innerHTML = '<div class="drawerMsg"><div>This media player does not support browsing media.</div><button class="drawerBtn" id="d-more" type="button">Open Player Info</button></div>';
      const btn = $('d-more');
      if (btn) btn.addEventListener('click', () => { this._closeOverlay(); this._moreInfo(entityId); });
      return;
    }

    const key = entityId + '|' + (contentType || '') + '|' + (contentId || '');
    const lastFail = this._browseFailAt.get(key);
    if (lastFail && Date.now() - lastFail < RETRY_BACKOFF_MS) {
      $('d-body').innerHTML = '<div class="drawerMsg"><div>Browse temporarily unavailable. Try again in a moment.</div><button class="drawerBtn" id="d-more" type="button">Open Player Info</button></div>';
      const btn = $('d-more');
      if (btn) btn.addEventListener('click', () => { this._closeOverlay(); this._moreInfo(entityId); });
      return;
    }

    if (this._browseInFlight === key) return;
    this._browseInFlight = key;
    const token = ++this._browseToken;
    $('d-body').innerHTML = '<div class="drawerMsg">Loading media library…</div>';

    let payload;
    if (target.source) {
      payload = { type: 'media_source/browse_media' };
      if (contentId) payload.media_content_id = contentId;
    } else {
      payload = { type: 'media_player/browse_media', entity_id: entityId };
      if (contentType) payload.media_content_type = contentType;
      if (contentId) payload.media_content_id = contentId;
    }

    try {
      const res = await this._hass.callWS(payload);
      if (this._browseInFlight === key) this._browseInFlight = null;
      if (token !== this._browseToken || !this.isConnected || this._overlay !== 'browse') {
        return;
      }
      this._browseFailAt.delete(key);
      if (!isBack && title && this._browseStack.length) {
        this._browseStack[this._browseStack.length - 1].title = res && res.title ? res.title : title;
        $('d-title').textContent = this._browseStack[this._browseStack.length - 1].title;
      }
      const children = res && Array.isArray(res.children) ? res.children : [];
      if (!children.length) {
        $('d-body').innerHTML = '<div class="drawerMsg">No items found in this folder.</div>';
        return;
      }
      const body = $('d-body');
      body.innerHTML = '';
      for (const item of children.slice(0, 500)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'dItem';
        const thumb = item.thumbnail
          ? '<img class="dThumb" src="' + this._esc(item.thumbnail) + '" alt="">'
          : '<div class="dThumb">' + (item.can_expand ? '▸' : '♪') + '</div>';
        const tag = item.can_expand ? 'Open' : item.can_play ? 'Play' : '';
        row.innerHTML = thumb +
          '<div class="dMeta"><div class="dName">' + this._esc(item.title || 'Untitled') + '</div>' +
          '<div class="dSub">' + this._esc(item.media_class || item.media_content_type || '') + '</div></div>' +
          (tag ? '<span class="dTag">' + tag + '</span>' : '');
        row.addEventListener('click', () => {
          if (item.can_expand) {
            this._browseStack.push({
              contentType: item.media_content_type || '',
              contentId: item.media_content_id || '',
              title: item.title || 'Browse Media',
            });
            this._loadBrowse(item.media_content_type || '', item.media_content_id || '', item.title || 'Browse Media', false);
          } else if (item.can_play) {
            const playId = this._activeEntityId();
            this._call('play_media', {
              entity_id: this._st(playId) && !this._isUnavailable(this._st(playId)) ? playId : entityId,
              media_content_id: item.media_content_id,
              media_content_type: item.media_content_type,
            });
            this._closeOverlay();
          }
        });
        body.appendChild(row);
      }
    } catch (_) {
      if (this._browseInFlight === key) this._browseInFlight = null;
      this._browseFailAt.set(key, Date.now());
      if (token !== this._browseToken || !this.isConnected || this._overlay !== 'browse') return;
      $('d-body').innerHTML = '<div class="drawerMsg"><div>Could not load media library for this player.</div><button class="drawerBtn" id="d-more" type="button">Open Player Info</button></div>';
      const btn = $('d-more');
      if (btn) btn.addEventListener('click', () => { this._closeOverlay(); this._moreInfo(entityId); });
    }
  }

  async _maQueueItems(entityId, total) {
    const out = [];
    const page = 500;
    while (out.length < Math.min(total || page, 2000)) {
      let res;
      try {
        res = await this._hass.callWS({
          type: 'call_service',
          domain: 'music_assistant',
          service: 'get_queue',
          service_data: { entity_id: entityId, limit: page, offset: out.length },
          return_response: true,
        });
      } catch (_) {
        break;
      }
      const q = res && res.response ? res.response[entityId] || res.response : null;
      const items = q && Array.isArray(q.queue_items) ? q.queue_items : null;
      if (!items || !items.length) break;
      out.push(...items);
      if (items.length < page) break;
    }
    return out.length ? out : null;
  }

  _openQueue() {
    const id = this._activeEntityId();
    if (!id || this._isPickerPreview()) return;
    this._openOverlay('queue', 'Queue & Sources');
    this._loadQueue(false);
  }

  async _loadQueue(forceRefresh) {
    const $ = (id) => this.shadowRoot.getElementById(id);
    const entityId = this._activeEntityId();
    const st = this._st(entityId);
    const a = st && st.attributes ? st.attributes : {};
    const isMa = Boolean(a.app_id === 'music_assistant' || a.mass_player_type);
    const canFetchMa = Boolean(
      isMa &&
      this._hass &&
      typeof this._hass.callWS === 'function' &&
      this._hass.services &&
      this._hass.services.music_assistant &&
      this._hass.services.music_assistant.get_queue
    );

    const renderFallback = (note) => {
      const body = $('d-body');
      body.innerHTML = '';
      if (a.media_title) {
        const cur = document.createElement('div');
        cur.className = 'dItem current';
        cur.innerHTML = '<div class="dThumb">♪</div><div class="dMeta"><div class="dName">' +
          this._esc(a.media_title) + '</div><div class="dSub">' +
          this._esc([a.media_artist, a.media_album_name].filter(Boolean).join(' · ') || 'Now playing') +
          '</div></div><span class="dTag">Now</span>';
        body.appendChild(cur);
      }
      const sources = Array.isArray(a.source_list) ? a.source_list : [];
      if (sources.length) {
        const hdr = document.createElement('div');
        hdr.className = 'spkH';
        hdr.style.marginTop = '4px';
        hdr.textContent = 'SOURCES';
        body.appendChild(hdr);
        for (const src of sources) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'dItem' + (a.source === src ? ' current' : '');
          btn.innerHTML = '<div class="dThumb">◎</div><div class="dMeta"><div class="dName">' +
            this._esc(src) + '</div></div>' + (a.source === src ? '<span class="dTag">Active</span>' : '');
          btn.addEventListener('click', () => {
            this._call('select_source', { entity_id: entityId, source: src });
            this._closeOverlay();
          });
          body.appendChild(btn);
        }
      } else {
        const msg = document.createElement('div');
        msg.className = 'drawerMsg';
        msg.innerHTML = '<div>' + this._esc(note || 'Queue details are not available for this player.') + '</div>';
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'drawerBtn';
        more.textContent = 'Open Player Info';
        more.addEventListener('click', () => { this._closeOverlay(); this._moreInfo(entityId); });
        msg.appendChild(more);
        body.appendChild(msg);
      }
    };

    if (!canFetchMa) {
      renderFallback();
      return;
    }

    const lastFail = this._queueFailAt.get(entityId);
    if (!forceRefresh && lastFail && Date.now() - lastFail < RETRY_BACKOFF_MS) {
      renderFallback('Queue temporarily unavailable. Showing player sources.');
      return;
    }

    if (this._queueInFlight === entityId) return;
    this._queueInFlight = entityId;
    const token = ++this._queueToken;
    $('d-body').innerHTML = '<div class="drawerMsg">Loading queue…</div>';

    try {
      const res = await this._hass.callWS({
        type: 'call_service',
        domain: 'music_assistant',
        service: 'get_queue',
        service_data: { entity_id: entityId },
        return_response: true,
      });
      if (this._queueInFlight === entityId) this._queueInFlight = null;
      if (token !== this._queueToken || !this.isConnected || this._overlay !== 'queue' || this._activeEntityId() !== entityId) {
        return;
      }
      this._queueFailAt.delete(entityId);
      const q = res && res.response ? res.response[entityId] || res.response : null;
      const items = [];
      const total = q && typeof q.items === 'number' ? q.items : 0;
      let full = null;
      if (q && Array.isArray(q.items)) full = q.items;
      else if (total > 2) {
        full = await this._maQueueItems(entityId, total);
        if (token !== this._queueToken || !this.isConnected || this._overlay !== 'queue') return;
      }
      if (full && full.length) {
        const curId = q.current_item && q.current_item.queue_item_id;
        const curIdx = typeof q.current_index === 'number' ? q.current_index : -1;
        full.forEach((it, i) => {
          const isCur = curId ? it && it.queue_item_id === curId : i === curIdx;
          items.push({ item: it, current: isCur });
        });
      } else {
        if (q && q.current_item) items.push({ item: q.current_item, current: true });
        if (q && q.next_item) items.push({ item: q.next_item, current: false });
      }
      if (!items.length) {
        renderFallback('The queue is currently empty.');
        return;
      }
      const body = $('d-body');
      body.innerHTML = '';
      for (const entry of items.slice(0, 500)) {
        const it = entry.item || {};
        const name = it.name || (it.media_item && it.media_item.name) || 'Unknown track';
        const sub = (it.media_item && Array.isArray(it.media_item.artists) && it.media_item.artists.map((x) => x.name).join(', ')) ||
          it.stream_title || '';
        const dur = Number(it.duration) > 0 ? this._fmtSec(Number(it.duration)) : '';
        const row = document.createElement('div');
        row.className = 'dItem' + (entry.current ? ' current' : '');
        row.innerHTML = '<div class="dThumb">' + (entry.current ? '▶' : '♪') + '</div>' +
          '<div class="dMeta"><div class="dName">' + this._esc(name) + '</div>' +
          (sub ? '<div class="dSub">' + this._esc(sub) + '</div>' : '') + '</div>' +
          (entry.current ? '<span class="dTag">Now</span>' : dur ? '<span class="dTag">' + this._esc(dur) + '</span>' : '');
        body.appendChild(row);
      }
    } catch (_) {
      if (this._queueInFlight === entityId) this._queueInFlight = null;
      this._queueFailAt.set(entityId, Date.now());
      if (token !== this._queueToken || !this.isConnected || this._overlay !== 'queue') return;
      renderFallback('Could not load Music Assistant queue.');
    }
  }

  _tickProgress() {
    if (this._isPickerPreview() || !this._hass || this._draggingSeek) return;
    const id = this._activeEntityId();
    const st = this._st(id);
    if (!st || st.state !== 'playing') return;
    this._updateSeek(st);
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

    const mState = $('m-state');
    if (state === 'playing') {
      mState.textContent = 'PLAYING';
      mState.className = 'mState playing';
    } else if (state === 'paused') {
      mState.textContent = 'PAUSED';
      mState.className = 'mState paused';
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
    else if (a.media_content_id && String(a.media_content_id).includes('rain')) subParts.push('Rain sounds');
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

    $('ic-play').innerHTML = state === 'playing'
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

    if (!this._isPickerPreview() && this._isUnavailable(st)) {
      for (const bid of ['b-play', 'b-prev', 'b-next', 'b-stop', 'b-shuf', 'b-rep', 'b-mute', 'b-browse', 'b-queue', 'seek-slider', 'vol-slider']) {
        const b = $(bid);
        if (b) b.disabled = true;
      }
    } else {
      const bq = $('b-queue');
      if (bq) bq.disabled = false;
      const bp = $('b-play');
      if (bp) bp.disabled = false;
    }

    this._updateSeek(st);

    const vol = a.volume_level != null && Number.isFinite(Number(a.volume_level))
      ? Math.round(Number(a.volume_level) * 100)
      : 0;
    const muted = Boolean(a.is_volume_muted);
    $('b-mute').classList.toggle('muted', muted);
    $('b-mute').disabled = !this._hasFeature(st, FEATURE_VOLUME_MUTE);
    $('ic-vol').innerHTML = muted
      ? '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>'
      : '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/>';
    if (!this._draggingVol) {
      const volSlider = $('vol-slider');
      volSlider.disabled = !this._hasFeature(st, FEATURE_VOLUME_SET);
      volSlider.value = String(vol);
      volSlider.style.background = `linear-gradient(90deg, #cbd5e1 ${vol}%, rgba(148,163,184,0.22) ${vol}%)`;
      $('vol-pct').textContent = vol + '%';
    }

    const players = this._discoverPlayers();
    const others = players.filter((id) => id !== activeId);
    const activeName = this._speakerName(activeId, st);
    const activeVol = a.volume_level != null && Number.isFinite(Number(a.volume_level))
      ? Math.round(Number(a.volume_level) * 100) + '%'
      : '—';

    const compactBtn = $('compact-spk');
    const fitNow = this._fit || 'full';
    const wantSwitch = players.length > 1 && this._config.show_speakers &&
      (this._config.layout === 'compact' || fitNow === 'strip' || fitNow === 'compact');
    compactBtn.classList.toggle('fitShow', wantSwitch && this._config.layout !== 'compact');
    if (wantSwitch) {
      compactBtn.style.display = 'inline-flex';
      compactBtn.innerHTML = '<span class="compactSpkName">' + this._esc(activeName) + '</span><span>▾</span>';
    } else {
      compactBtn.style.display = 'none';
    }

    if (!this._config.show_speakers || this._config.layout === 'compact') return;

    const members = Array.isArray(a.group_members) ? a.group_members : [];
    const canGroup = this._hasFeature(st, FEATURE_GROUPING) || Array.isArray(a.group_members);

    let spkHtml = '<div class="spkH">PLAYING ON</div>' +
      '<div class="sp on" data-spk-more="' + this._esc(activeId) + '" title="Player details">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="6" y="3" width="12" height="18" rx="2"/><circle cx="12" cy="14" r="3"/><circle cx="12" cy="7" r="1"/></svg>' +
        '<span class="nm">' + this._esc(activeName) + '</span>' +
        '<span class="vv">' + this._esc(activeVol) + '</span>' +
      '</div>';

    if (others.length && this._config.max_speakers > 0) {
      spkHtml += '<div class="spkH" style="margin-top:2px">' + (canGroup ? 'ADD' : 'SPEAKERS') + '</div><div class="spkList">';
      for (const oid of others.slice(0, this._config.max_speakers)) {
        const ost = this._st(oid);
        const oa = ost && ost.attributes ? ost.attributes : {};
        const oname = this._speakerName(oid, ost);
        const ovol = oa.volume_level != null && Number.isFinite(Number(oa.volume_level))
          ? Math.round(Number(oa.volume_level) * 100) + '%'
          : '—';
        const isGrouped = members.includes(oid);
        const actionEl = canGroup
          ? '<button class="add" type="button" data-spk-join="' + this._esc(oid) + '" title="' + (isGrouped ? 'Ungroup speaker' : 'Join to group') + '">' + (isGrouped ? '✓' : '+') + '</button>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="6" y="3" width="12" height="18" rx="2"/><circle cx="12" cy="14" r="3"/><circle cx="12" cy="7" r="1"/></svg>';
        spkHtml += '<div class="sp" data-spk-select="' + this._esc(oid) + '" title="Control ' + this._esc(oname) + '">' +
          actionEl +
          '<span class="nm">' + this._esc(oname) + '</span>' +
          '<span class="vv">' + this._esc(ovol) + '</span>' +
        '</div>';
      }
      spkHtml += '</div>';
    }

    const spkCol = $('spk-col');
    spkCol.innerHTML = spkHtml;
    spkCol.querySelectorAll('[data-spk-more]').forEach((el) => {
      el.addEventListener('click', () => this._moreInfo(el.getAttribute('data-spk-more')));
    });
    spkCol.querySelectorAll('[data-spk-select]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('[data-spk-join]')) return;
        const nextId = el.getAttribute('data-spk-select');
        if (nextId !== this._selectedEntity) {
          this._selectedEntity = nextId;
          if (this._overlay) this._closeOverlay();
          this._lastSig = '';
          this._update();
        }
      });
    });
    spkCol.querySelectorAll('[data-spk-join]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const oid = btn.getAttribute('data-spk-join');
        if (members.includes(oid)) {
          this._call('unjoin', { entity_id: oid });
        } else {
          this._call('join', { entity_id: activeId, group_members: [oid] });
        }
      });
    });
  }
}

class LegacyMusicAssistantCustomCard extends CustomMediaCard {}

const EDITOR_SCHEMA = [
  { name: 'entity', required: true, selector: { entity: { domain: 'media_player' } } },
  { name: 'players', selector: { entity: { domain: 'media_player', multiple: true } } },
  {
    name: 'layout',
    selector: {
      select: {
        mode: 'dropdown',
        options: [
          { value: 'wide', label: 'Wide (3-column panel)' },
          { value: 'compact', label: 'Compact (no speaker column)' },
          { value: 'stacked', label: 'Stacked (vertical / narrow)' },
        ],
      },
    },
  },
  { name: 'title', selector: { text: {} } },
  { name: 'subtitle', selector: { text: {} } },
  { name: 'auto_discover_players', selector: { boolean: {} } },
  { name: 'show_artwork', selector: { boolean: {} } },
  { name: 'show_seek', selector: { boolean: {} } },
  { name: 'show_volume', selector: { boolean: {} } },
  { name: 'show_speakers', selector: { boolean: {} } },
  { name: 'max_speakers', selector: { number: { min: 0, max: 12, mode: 'box' } } },
  { name: 'browse_path', selector: { text: {} } },
];

const EDITOR_LABELS = {
  entity: 'Primary Media Player',
  players: 'Additional Speakers (for switching & grouping)',
  layout: 'Card Layout',
  title: 'Header Title',
  subtitle: 'Header Subtitle (optional override)',
  auto_discover_players: 'Auto-discover additional media players',
  show_artwork: 'Show album artwork',
  show_seek: 'Show seek bar',
  show_volume: 'Show inline volume slider',
  show_speakers: 'Show speakers & grouping column',
  max_speakers: 'Maximum additional speakers shown',
  browse_path: 'Custom browse navigation path (optional)',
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
        players: [],
        layout: 'wide',
        title: 'MUSIC',
        subtitle: '',
        auto_discover_players: true,
        show_artwork: true,
        show_seek: true,
        show_volume: true,
        show_speakers: true,
        max_speakers: 2,
        browse_path: '',
      },
      config || {}
    );
    if (!this._config.entity && this._config.primary) {
      this._config.entity = this._config.primary;
    }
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
      this._form.addEventListener('value-changed', (e) => {
        if (!e.detail || !e.detail.value) return;
        const next = Object.assign({}, this._config, e.detail.value);
        delete next.primary;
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
    description: 'Dark glass media player card with seek bar, circular transport controls, inline volume slider, speaker grouping, and built-in media browser & queue.',
    preview: true,
    documentationURL: 'https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card',
  });
}
