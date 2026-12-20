import { normalizeEmbedDomains } from './community-plugin-shared'

/**
 * The custom plugin sandbox document (M4 + Phase A).
 *
 * Pure and shared by server & browser. Builds the `srcdoc` that runs an authored plugin
 * and injects the tiny SDK (`window.hic` / `window.hez`) that talks to the host over
 * postMessage.
 *
 * Security boundaries (never relax):
 *   - the iframe is an opaque origin: no `allow-same-origin`, ever;
 *   - the document's CSP starts from `default-src 'none'` and `connect-src 'none'`
 *     (no direct fetch/XHR/WS to our origin or anywhere else);
 *   - external iframe embeds (`frame-src`) are denied by default and only opened for
 *     validated host-approved domains (`embedDomains`);
 *   - the SDK is the only bridge. It cannot read cookies or call our APIs directly.
 */

export const PLUGIN_MESSAGE_CALL = 'call'
export const PLUGIN_MESSAGE_RESULT = 'result'
export const PLUGIN_MESSAGE_RESIZE = 'resize'
export const PLUGIN_MESSAGE_ERROR = 'error'
export const PLUGIN_MESSAGE_CLOSE = 'close'
export const PLUGIN_MESSAGE_THEME = 'theme'
export const PLUGIN_MESSAGE_CONFIG = 'config'
export const PLUGIN_MESSAGE_ROOM = 'room'
export const PLUGIN_MESSAGE_BUS = 'bus'
export const PLUGIN_MESSAGE_SKIN = 'skin'
export const PLUGIN_RPC_TIMEOUT_MS = 15_000

export type PluginRenderMode = 'page' | 'widget' | 'backdrop' | 'overlay' | 'skin'

export interface BuildPluginSrcDocOptions {
  /** Inlined local library sources (from `public/plugin-libs/`). */
  libSources?: string[]
  /** Validated hostnames allowed inside child iframes (e.g. music embeds). */
  embedDomains?: string[]
  /** Initial `--hc-*` CSS custom properties mirrored from the host shell. */
  themeVars?: Record<string, string>
  /** Host CSS color-scheme (`light` | `dark` | `normal`). Backdrops/widgets use `normal` to stay transparent. */
  colorScheme?: 'light' | 'dark' | 'normal'
  /** Real visual theme mode (`light` | `dark`) exposed via `data-theme` and `hic.theme`. */
  themeMode?: 'light' | 'dark'
  /** Initial module/instance config, also live-updated via postMessage. */
  instanceConfig?: Record<string, unknown>
  /** Enable automatic ResizeObserver height reporting (used by `widget` mode). */
  autoResize?: boolean
  /** Render surface mode exposed via `hic.ui.mode`. */
  mode?: PluginRenderMode
  /** Host origin (e.g. `http://121.41.230.183:3000`) allowed for same-site media/PDF preview. */
  hostOrigin?: string
}

const CSS_VAR_NAME_RE = /^--hc-[a-z0-9-]+$/
const CSS_VAR_VAL_BAD_RE = /[;{}<>\\]/

function sanitizeThemeVars(themeVars?: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {}
  if (!themeVars) return clean
  for (const [key, val] of Object.entries(themeVars)) {
    if (!CSS_VAR_NAME_RE.test(key)) continue
    if (typeof val !== 'string' || !val.trim() || val.length > 200) continue
    if (CSS_VAR_VAL_BAD_RE.test(val)) continue
    clean[key] = val.trim()
  }
  return clean
}

export function formatThemeVarsCss(
  themeVars?: Record<string, string>,
  colorScheme?: 'light' | 'dark' | 'normal',
): string {
  const lines: string[] = []
  if (colorScheme === 'light' || colorScheme === 'dark') {
    lines.push(`color-scheme:${colorScheme}`)
  } else if (colorScheme === 'normal') {
    lines.push('color-scheme:normal')
  }
  const clean = sanitizeThemeVars(themeVars)
  for (const [key, val] of Object.entries(clean)) {
    lines.push(`${key}:${val}`)
  }
  return lines.length > 0 ? `:root{${lines.join(';')}}` : ''
}

function sanitizeOrigin(raw?: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function buildPluginCsp(embedDomains?: string[], hostOrigin?: string): string {
  const allowedDomains = normalizeEmbedDomains(embedDomains)
  const safeOrigin = sanitizeOrigin(hostOrigin)
  const frameSources = [
    ...(safeOrigin ? [safeOrigin] : []),
    ...allowedDomains.map((d) => `https://${d}`),
  ]
  const frameSrc = frameSources.length > 0 ? `frame-src ${frameSources.join(' ')}` : "frame-src 'none'"
  const imgSrc = safeOrigin ? `img-src data: blob: https: ${safeOrigin}` : 'img-src data: blob: https:'
  const mediaSrc = safeOrigin ? `media-src data: blob: https: ${safeOrigin}` : 'media-src data: blob: https:'
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    imgSrc,
    mediaSrc,
    "font-src data:",
    "connect-src 'none'",
    frameSrc,
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}

function escapeInlineScript(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script')
}

function buildSdkScript(options: BuildPluginSrcDocOptions): string {
  const initialConfigJson = escapeInlineScript(JSON.stringify(options.instanceConfig ?? null))
  const initialThemeMode: 'light' | 'dark' =
    options.themeMode === 'dark' || options.themeMode === 'light'
      ? options.themeMode
      : options.colorScheme === 'dark'
        ? 'dark'
        : 'light'
  const initialThemeVarsJson = escapeInlineScript(JSON.stringify(sanitizeThemeVars(options.themeVars)))
  const mode = options.mode ?? 'page'
  const autoResize = options.autoResize === true

  return `(function () {
  'use strict';
  var seq = 0;
  var pending = Object.create(null);
  var configListeners = [];
  var themeListeners = [];
  var roomPresenceListeners = [];
  var roomEventListeners = [];
  var busListeners = Object.create(null);
  var localConfig = ${initialConfigJson};
  var currentTheme = { colorScheme: ${JSON.stringify(initialThemeMode)}, vars: ${initialThemeVarsJson} };
  var renderMode = ${JSON.stringify(mode)};

  try {
    document.documentElement.setAttribute('data-theme', currentTheme.colorScheme);
  } catch (e) {}

  function post(payload) {
    try { parent.postMessage(payload, '*'); } catch (e) {}
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.__hez_plugin === '${PLUGIN_MESSAGE_RESULT}') {
      var entry = pending[data.rid];
      if (!entry) return;
      delete pending[data.rid];
      clearTimeout(entry.timer);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(typeof data.error === 'string' ? data.error : '插件调用失败'));
      return;
    }
    if (data.__hez_plugin === '${PLUGIN_MESSAGE_THEME}') {
      var styleEl = document.getElementById('hc-theme-vars');
      if (styleEl && typeof data.css === 'string') styleEl.textContent = data.css;
      var nextScheme = data.colorScheme === 'dark' ? 'dark' : data.colorScheme === 'light' ? 'light' : currentTheme.colorScheme;
      var nextVars = data.vars && typeof data.vars === 'object' ? data.vars : currentTheme.vars;
      currentTheme = { colorScheme: nextScheme, vars: nextVars };
      document.documentElement.setAttribute('data-theme', nextScheme);
      for (var i = 0; i < themeListeners.length; i++) {
        try { themeListeners[i]({ colorScheme: nextScheme, vars: nextVars }); } catch (e) {}
      }
      return;
    }
    if (data.__hez_plugin === '${PLUGIN_MESSAGE_CONFIG}') {
      if (data.config && typeof data.config === 'object') {
        localConfig = data.config;
        for (var j = 0; j < configListeners.length; j++) {
          try { configListeners[j](localConfig); } catch (e) {}
        }
      }
      return;
    }
    if (data.__hez_plugin === '${PLUGIN_MESSAGE_ROOM}') {
      if (data.type === 'event') {
        for (var r1 = 0; r1 < roomEventListeners.length; r1++) {
          try { roomEventListeners[r1](data); } catch (e) {}
        }
      } else {
        var list = Array.isArray(data.participants) ? data.participants : [];
        for (var r2 = 0; r2 < roomPresenceListeners.length; r2++) {
          try { roomPresenceListeners[r2](list, data); } catch (e) {}
        }
      }
      return;
    }
    if (data.__hez_plugin === '${PLUGIN_MESSAGE_BUS}') {
      var topic = typeof data.topic === 'string' ? data.topic : '';
      var arr = topic && busListeners[topic];
      if (arr) {
        for (var b = 0; b < arr.length; b++) {
          try { arr[b](data.payload); } catch (e) {}
        }
      }
    }
  });

  window.addEventListener('error', function (event) {
    post({
      __hez_plugin: '${PLUGIN_MESSAGE_ERROR}',
      message: String((event && event.message) || '脚本运行错误').slice(0, 400),
      line: typeof event.lineno === 'number' ? event.lineno : 0,
      col: typeof event.colno === 'number' ? event.colno : 0
    });
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    var msg = reason && reason.message ? reason.message : String(reason || '未处理的异步异常');
    post({
      __hez_plugin: '${PLUGIN_MESSAGE_ERROR}',
      message: String(msg).slice(0, 400),
      line: 0,
      col: 0
    });
  });

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var rid = ++seq;
      var timer = setTimeout(function () {
        delete pending[rid];
        reject(new Error('接口调用超时'));
      }, ${PLUGIN_RPC_TIMEOUT_MS});
      pending[rid] = { resolve: resolve, reject: reject, timer: timer };
      try {
        parent.postMessage({
          __hez_plugin: '${PLUGIN_MESSAGE_CALL}',
          rid: rid,
          method: method,
          params: params || {}
        }, '*');
      } catch (error) {
        clearTimeout(timer);
        delete pending[rid];
        reject(error);
      }
    });
  }

  function reportHeight(explicitHeight) {
    var h = typeof explicitHeight === 'number' && isFinite(explicitHeight)
      ? explicitHeight
      : Math.max(
          document.body ? document.body.scrollHeight : 0,
          document.documentElement ? document.documentElement.scrollHeight : 0
        );
    if (h > 0) {
      post({ __hez_plugin: '${PLUGIN_MESSAGE_RESIZE}', height: Math.ceil(h) });
    }
  }

  var api = {
    call: call,
    space: { get: function () { return call('space.get'); } },
    me: { get: function () { return call('me.get'); } },
    members: { list: function () { return call('members.list'); } },
    config: {
      get: function () {
        if (localConfig !== null) return Promise.resolve(localConfig);
        return call('config.get');
      },
      onChange: function (cb) {
        if (typeof cb === 'function') configListeners.push(cb);
        return function () {
          var idx = configListeners.indexOf(cb);
          if (idx >= 0) configListeners.splice(idx, 1);
        };
      }
    },
    theme: {
      get: function () {
        return { colorScheme: currentTheme.colorScheme, vars: currentTheme.vars };
      },
      onChange: function (cb) {
        if (typeof cb === 'function') {
          themeListeners.push(cb);
          Promise.resolve().then(function () {
            if (themeListeners.indexOf(cb) >= 0) {
              try { cb({ colorScheme: currentTheme.colorScheme, vars: currentTheme.vars }); } catch (e) {}
            }
          });
        }
        return function () {
          var idx = themeListeners.indexOf(cb);
          if (idx >= 0) themeListeners.splice(idx, 1);
        };
      },
      setSkin: function (patch) {
        post({ __hez_plugin: '${PLUGIN_MESSAGE_SKIN}', patch: patch || null });
      }
    },
    ui: {
      mode: renderMode,
      resize: function (height) { reportHeight(height); },
      close: function () { post({ __hez_plugin: '${PLUGIN_MESSAGE_CLOSE}' }); },
      fullscreen: function (enable) { return call('ui.fullscreen', { enable: enable }); },
      open: function (url) { return call('ui.open', { url: url }); }
    },
    store: {
      get: function (key) { return call('store.get', { key: key }); },
      set: function (key, value) { return call('store.set', { key: key, value: value }); },
      remove: function (key) { return call('store.remove', { key: key }); },
      clear: function () { return call('store.clear'); },
      usage: function () { return call('store.usage'); }
    },
    content: {
      list: function (options) { return call('content.list', options || {}); },
      create: function (input) { return call('content.create', input || {}); },
      update: function (input) { return call('content.update', input || {}); },
      delete: function (id) { return call('content.delete', { id: id }); }
    },
    blog: {
      list: function (options) { return call('blog.list', options || {}); },
      get: function (id) { return call('blog.get', { id: id }); }
    },
    qa: {
      list: function (options) { return call('qa.list', options || {}); },
      get: function (id) { return call('qa.get', { id: id }); }
    },
    chat: {
      list: function (options) { return call('chat.list', options || {}); },
      send: function (input) { return call('chat.send', input || {}); }
    },
    friends: {
      list: function () { return call('friends.list'); }
    },
    dm: {
      send: function (input) { return call('dm.send', input || {}); }
    },
    mailbox: {
      send: function (input) { return call('mailbox.send', input || {}); },
      list: function (options) { return call('mailbox.list', options || {}); },
      get: function (threadId, options) {
        var opts = Object.assign({ threadId: threadId }, options || {});
        return call('mailbox.get', opts);
      },
      reply: function (threadId, input) {
        var payload = Object.assign({ threadId: threadId }, input || {});
        return call('mailbox.reply', payload);
      },
      recall: function (threadId, messageId) {
        return call('mailbox.recall', { threadId: threadId, messageId: messageId });
      },
      hide: function (threadId) { return call('mailbox.hide', { threadId: threadId }); },
      unread: function () { return call('mailbox.unread'); },
      papers: {
        list: function () { return call('mailbox.papers.list'); },
        save: function (papers) { return call('mailbox.papers.save', { papers: papers || [] }); }
      }
    },
    media: {
      upload: function (options) { return call('media.upload', options || {}); },
      preview: function (options) { return call('media.preview', options || {}); }
    },
    room: {
      join: function () { return call('room.join'); },
      leave: function () { return call('room.leave'); },
      setPresence: function (stateObj) { return call('room.presence', { state: stateObj || {} }); },
      emit: function (eventType, payload) { return call('room.emit', { eventType: eventType || 'message', payload: payload }); },
      onPresence: function (fn) {
        if (typeof fn === 'function') roomPresenceListeners.push(fn);
        return function () {
          var idx = roomPresenceListeners.indexOf(fn);
          if (idx >= 0) roomPresenceListeners.splice(idx, 1);
        };
      },
      onEvent: function (fn) {
        if (typeof fn === 'function') roomEventListeners.push(fn);
        return function () {
          var idx = roomEventListeners.indexOf(fn);
          if (idx >= 0) roomEventListeners.splice(idx, 1);
        };
      }
    },
    bus: {
      emit: function (topic, payload) {
        if (typeof topic === 'string' && topic) {
          post({ __hez_plugin: '${PLUGIN_MESSAGE_BUS}', topic: topic, payload: payload });
        }
      },
      on: function (topic, fn) {
        if (typeof topic !== 'string' || !topic || typeof fn !== 'function') return function () {};
        if (!busListeners[topic]) busListeners[topic] = [];
        busListeners[topic].push(fn);
        return function () {
          var list = busListeners[topic];
          if (!list) return;
          var idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        };
      }
    }
  };

  window.hic = api;
  window.hez = api;

  if (${autoResize ? 'true' : 'false'}) {
    var resizeTimer = null;
    function scheduleResize() {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { reportHeight(); }, 60);
    }
    window.addEventListener('DOMContentLoaded', function () {
      scheduleResize();
      if (typeof ResizeObserver !== 'undefined' && document.body) {
        try {
          new ResizeObserver(scheduleResize).observe(document.body);
        } catch (e) {}
      }
    });
    window.addEventListener('load', scheduleResize);
  }
})();`
}

const RESET_CSS = `html,body{margin:0;padding:0;background:transparent;color:var(--hc-text,#141820);font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}*,*::before,*::after{box-sizing:border-box}`

function injection(options: BuildPluginSrcDocOptions): string {
  const csp = buildPluginCsp(options.embedDomains, options.hostOrigin)
  const themeCss = formatThemeVarsCss(options.themeVars, options.colorScheme)
  const libsHtml = (options.libSources ?? [])
    .filter((src) => typeof src === 'string' && src.length > 0)
    .map((src) => `<script>${escapeInlineScript(src)}</script>`)
    .join('')
  return (
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style id="hc-theme-vars">${themeCss}</style>` +
    `<style>${RESET_CSS}</style>` +
    `<script>${buildSdkScript(options)}</script>` +
    libsHtml
  )
}

/**
 * Put the CSP, theme vars, SDK, and optional local libraries at the very start of the
 * document's head. A fragment becomes a proper document; a full document keeps its own
 * markup so plugins can use `<style>` in `<head>` normally.
 */
export function buildPluginSrcDoc(code: string, options: BuildPluginSrcDocOptions = {}): string {
  const inj = injection(options)
  const head = /<head[^>]*>/i.exec(code)
  if (head) {
    const at = head.index + head[0].length
    return code.slice(0, at) + inj + code.slice(at)
  }
  const html = /<html[^>]*>/i.exec(code)
  if (html) {
    const at = html.index + html[0].length
    return `${code.slice(0, at)}<head>${inj}</head>${code.slice(at)}`
  }
  // A bare fragment: wrap it. The SDK must run before the author's scripts.
  return `<!doctype html><html><head>${inj}</head><body>${code}</body></html>`
}
