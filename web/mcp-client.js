// Zero-dependency SEP-1865 MCP Apps client (wire-compatible with @modelcontextprotocol/ext-apps).

export const LATEST_PROTOCOL_VERSION = '2026-01-26';

const EVENT_METHODS = {
  toolinput: 'ui/notifications/tool-input',
  toolinputpartial: 'ui/notifications/tool-input-partial',
  toolresult: 'ui/notifications/tool-result',
  toolcancelled: 'ui/notifications/tool-cancelled',
  hostcontextchanged: 'ui/notifications/host-context-changed',
};

const METHOD_TO_EVENT = Object.fromEntries(
  Object.entries(EVENT_METHODS).map(([eventName, method]) => [method, eventName]),
);

export class PostMessageTransport {
  constructor(
    target = typeof window !== 'undefined' ? window.parent : null,
    source = typeof window !== 'undefined' ? window.parent : null,
  ) {
    this.eventTarget = target;
    this.eventSource = source;
    this.onmessage = undefined;
    this.onerror = undefined;
    this.onclose = undefined;
    this._started = false;
    this._listener = (event) => {
      if (this.eventSource && event.source !== this.eventSource) {
        return;
      }
      const data = event.data;
      if (data && typeof data === 'object' && data.jsonrpc === '2.0') {
        this.onmessage?.(data);
      }
    };
  }

  async start() {
    if (this._started) return;
    this._started = true;
    window.addEventListener('message', this._listener);
  }

  async send(msg) {
    if (!this.eventTarget || typeof this.eventTarget.postMessage !== 'function') {
      throw new Error('PostMessageTransport has no valid target');
    }
    this.eventTarget.postMessage(msg, '*');
  }

  async close() {
    if (this._started) {
      window.removeEventListener('message', this._listener);
      this._started = false;
    }
    this.onclose?.();
  }
}

export class App {
  constructor(appInfo, capabilities = {}, options = { autoResize: true }) {
    this._appInfo = appInfo;
    this._capabilities = capabilities || {};
    this.options = options || { autoResize: true };
    this._hostCapabilities = undefined;
    this._hostInfo = undefined;
    this._hostContext = undefined;
    this._initialized = false;
    this._transport = null;
    this._nextId = 1;
    this._pending = new Map();
    this._events = new Map();
    this._onteardown = undefined;
    this._resizeCleanup = null;
  }

  _ensureEventSlot(eventName) {
    if (!Object.prototype.hasOwnProperty.call(EVENT_METHODS, eventName)) {
      throw new Error(`Unknown event: ${String(eventName)}`);
    }
    let slot = this._events.get(eventName);
    if (!slot) {
      slot = { onHandler: undefined, listeners: [] };
      this._events.set(eventName, slot);
    }
    return slot;
  }

  addEventListener(eventName, listener) {
    if (typeof listener !== 'function') return;
    const slot = this._ensureEventSlot(eventName);
    slot.listeners.push(listener);
  }

  removeEventListener(eventName, listener) {
    const slot = this._events.get(eventName);
    if (!slot) return;
    const idx = slot.listeners.indexOf(listener);
    if (idx !== -1) {
      slot.listeners.splice(idx, 1);
    }
  }

  get ontoolinput() {
    return this._events.get('toolinput')?.onHandler;
  }
  set ontoolinput(fn) {
    this._ensureEventSlot('toolinput').onHandler = fn;
  }

  get ontoolinputpartial() {
    return this._events.get('toolinputpartial')?.onHandler;
  }
  set ontoolinputpartial(fn) {
    this._ensureEventSlot('toolinputpartial').onHandler = fn;
  }

  get ontoolresult() {
    return this._events.get('toolresult')?.onHandler;
  }
  set ontoolresult(fn) {
    this._ensureEventSlot('toolresult').onHandler = fn;
  }

  get ontoolcancelled() {
    return this._events.get('toolcancelled')?.onHandler;
  }
  set ontoolcancelled(fn) {
    this._ensureEventSlot('toolcancelled').onHandler = fn;
  }

  get onhostcontextchanged() {
    return this._events.get('hostcontextchanged')?.onHandler;
  }
  set onhostcontextchanged(fn) {
    this._ensureEventSlot('hostcontextchanged').onHandler = fn;
  }

  get onteardown() {
    return this._onteardown;
  }
  set onteardown(fn) {
    this._onteardown = fn;
  }

  getHostContext() {
    return this._hostContext;
  }

  getHostCapabilities() {
    return this._hostCapabilities;
  }

  getHostVersion() {
    return this._hostInfo;
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Incoming JSON-RPC request from host
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this._handleRequest(msg);
      return;
    }

    // Incoming JSON-RPC response to our pending request
    if (msg.id !== undefined && ('result' in msg || 'error' in msg)) {
      const pending = this._pending.get(msg.id);
      if (!pending) return;
      this._pending.delete(msg.id);
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      if (pending.abortCleanup) {
        pending.abortCleanup();
      }
      if (msg.error) {
        const err = new Error(msg.error.message || 'JSON-RPC error');
        if (msg.error.code !== undefined) err.code = msg.error.code;
        if (msg.error.data !== undefined) err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Incoming JSON-RPC notification from host
    if (typeof msg.method === 'string') {
      this._handleNotification(msg.method, msg.params);
    }
  }

  async _handleRequest(msg) {
    const transport = this._transport;
    if (!transport) return;

    const reply = async (payload) => {
      if (this._transport !== transport) return;
      try {
        await transport.send(payload);
      } catch (err) {
        console.error('[mcp-client] failed to send JSON-RPC response:', err);
      }
    };

    if (msg.method === 'ping') {
      await reply({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }

    if (msg.method === 'ui/resource-teardown') {
      try {
        const res = await this._onteardown?.(msg.params);
        await reply({
          jsonrpc: '2.0',
          id: msg.id,
          result: res && typeof res === 'object' ? res : {},
        });
      } catch (err) {
        await reply({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
      return;
    }

    await reply({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32601,
        message: `Method not found: ${msg.method}`,
      },
    });
  }

  _handleNotification(method, params) {
    const eventName = METHOD_TO_EVENT[method];
    if (!eventName) return;

    if (eventName === 'hostcontextchanged') {
      this._hostContext = { ...(this._hostContext || {}), ...(params || {}) };
    }

    const slot = this._events.get(eventName);
    if (!slot) return;

    if (typeof slot.onHandler === 'function') {
      try {
        slot.onHandler(params);
      } catch (err) {
        console.error(`[mcp-client] on${eventName} handler error:`, err);
      }
    }

    for (const listener of [...slot.listeners]) {
      try {
        listener(params);
      } catch (err) {
        console.error(`[mcp-client] ${eventName} listener error:`, err);
      }
    }
  }

  _rejectAllPending(err) {
    for (const [, pending] of this._pending) {
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      if (pending.abortCleanup) {
        pending.abortCleanup();
      }
      pending.reject(err);
    }
    this._pending.clear();
  }

  request(method, params, opts = {}) {
    if (!this._transport) {
      return Promise.reject(new Error('App is not connected'));
    }

    const signal = opts?.signal;
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
    }

    const id = this._nextId++;
    const timeout = opts?.timeout ?? 60000;
    const payload = params !== undefined
      ? { jsonrpc: '2.0', id, method, params }
      : { jsonrpc: '2.0', id, method };

    return new Promise((resolve, reject) => {
      let timer;
      let abortCleanup = null;

      if (timeout > 0 && Number.isFinite(timeout)) {
        timer = setTimeout(() => {
          this._pending.delete(id);
          if (abortCleanup) abortCleanup();
          reject(new Error(`Request timed out after ${timeout}ms: ${method}`));
        }, timeout);
      }

      if (signal) {
        const onAbort = () => {
          this._pending.delete(id);
          if (timer !== undefined) clearTimeout(timer);
          reject(signal.reason instanceof Error ? signal.reason : new Error(`Request aborted: ${method}`));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        abortCleanup = () => signal.removeEventListener('abort', onAbort);
      }

      this._pending.set(id, { resolve, reject, timer, abortCleanup });

      Promise.resolve()
        .then(() => this._transport.send(payload))
        .catch((err) => {
          const pending = this._pending.get(id);
          if (!pending) return;
          this._pending.delete(id);
          if (pending.timer !== undefined) clearTimeout(pending.timer);
          if (pending.abortCleanup) pending.abortCleanup();
          pending.reject(err);
        });
    });
  }

  notification(method, params) {
    if (!this._transport) {
      return Promise.reject(new Error('App is not connected'));
    }
    const payload = params !== undefined
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', method };
    return Promise.resolve().then(() => this._transport.send(payload));
  }

  _setupAutoResize() {
    if (typeof ResizeObserver === 'undefined' || typeof document === 'undefined') {
      return () => {};
    }
    let scheduled = false;
    let lastWidth = 0;
    let lastHeight = 0;

    const measure = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (!this._transport) return;
        const docEl = document.documentElement;
        const prevHeight = docEl.style.height;
        docEl.style.height = 'max-content';
        const height = Math.ceil(docEl.getBoundingClientRect().height);
        docEl.style.height = prevHeight;
        const width = Math.ceil(window.innerWidth);
        if (width !== lastWidth || height !== lastHeight) {
          lastWidth = width;
          lastHeight = height;
          this.sendSizeChanged({ width, height }).catch((err) => {
            console.error('[mcp-client] sendSizeChanged failed:', err);
          });
        }
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    if (document.body) {
      observer.observe(document.body);
    }
    return () => observer.disconnect();
  }

  async connect(transport = new PostMessageTransport(window.parent, window.parent), opts) {
    if (this._transport) {
      throw new Error('App is already connected. Call close() before connecting again.');
    }

    this._initialized = false;
    this._transport = transport;
    transport.onmessage = (msg) => this._handleMessage(msg);
    transport.onerror = (err) => {
      console.error('[mcp-client] transport error:', err);
    };
    transport.onclose = () => {
      if (this._transport !== transport) return;
      if (this._resizeCleanup) {
        this._resizeCleanup();
        this._resizeCleanup = null;
      }
      this._transport = null;
      this._initialized = false;
      this._rejectAllPending(new Error('Transport closed'));
    };

    await transport.start();

    try {
      const result = await this.request(
        'ui/initialize',
        {
          appCapabilities: this._capabilities,
          appInfo: this._appInfo,
          protocolVersion: LATEST_PROTOCOL_VERSION,
        },
        opts,
      );
      if (result === undefined || result === null) {
        throw new Error(`Host sent invalid ui/initialize result: ${String(result)}`);
      }
      this._hostCapabilities = result.hostCapabilities;
      this._hostInfo = result.hostInfo;
      this._hostContext = result.hostContext;

      await this.notification('ui/notifications/initialized');
      this._initialized = true;

      if (this.options?.autoResize !== false) {
        this._resizeCleanup = this._setupAutoResize();
      }
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async close() {
    if (this._resizeCleanup) {
      this._resizeCleanup();
      this._resizeCleanup = null;
    }
    const transport = this._transport;
    this._transport = null;
    this._initialized = false;
    this._rejectAllPending(new Error('Connection closed'));
    if (transport) {
      transport.onmessage = undefined;
      transport.onerror = undefined;
      transport.onclose = undefined;
      await transport.close();
    }
  }

  callServerTool(params, opts) {
    if (typeof params === 'string') {
      return Promise.reject(
        new Error(
          `callServerTool() expects an object, received string ("${params}"). Use { name: "${params}", arguments: {} }.`,
        ),
      );
    }
    return this.request('tools/call', params, opts);
  }

  sendMessage(params, opts) {
    return this.request('ui/message', params, opts);
  }

  updateModelContext(params, opts) {
    return this.request('ui/update-model-context', params, opts);
  }

  openLink(params, opts) {
    return this.request('ui/open-link', params, opts);
  }

  sendOpenLink(params, opts) {
    return this.openLink(params, opts);
  }

  downloadFile(params, opts) {
    return this.request('ui/download-file', params, opts);
  }

  requestDisplayMode(params, opts) {
    return this.request('ui/request-display-mode', params, opts);
  }

  sendLog(params) {
    return this.notification('notifications/message', params);
  }

  sendSizeChanged(params) {
    return this.notification('ui/notifications/size-changed', params);
  }
}

export function getDocumentTheme() {
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme === 'dark' || theme === 'light') return theme;
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export function applyDocumentTheme(theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
}

export function applyHostStyleVariables(vars, el = document.documentElement) {
  if (!vars || !el) return;
  for (const [key, value] of Object.entries(vars)) {
    if (value !== undefined) {
      el.style.setProperty(key, value);
    }
  }
}

export function applyHostFonts(css) {
  if (!css || document.getElementById('__mcp-host-fonts')) return;
  const style = document.createElement('style');
  style.id = '__mcp-host-fonts';
  style.textContent = css;
  document.head.appendChild(style);
}
