import { MAX_CDP_MESSAGE_BYTES } from './browser-endpoint.mjs';
import { connectCdpWebSocket, disposeCdpWebSocket } from './browser-websocket-handshake.mjs';

export class CdpSession {
  constructor(url, timeoutMs) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.connecting = null;
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Map();
    this.observers = new Map();
    this.closed = true;
  }

  async open() {
    if (this.connecting) throw new Error('CDP websocket connection already pending');
    if (!this.closed) throw new Error('CDP websocket already open');
    const controller = new AbortController();
    this.connecting = controller;
    try {
      await connectCdpWebSocket({
        url:this.url, timeoutMs:this.timeoutMs, signal:controller.signal,
        onConnected:socket => { this.socket = socket; this.closed = false; },
        onMessage:(socket,event) => { if (this.socket === socket) this.onMessage(event); },
        onLiveError:socket => { if (this.socket === socket) this.close(); },
        onClosed:socket => { if (this.socket === socket) this.onClose(); },
      });
    } finally { if (this.connecting === controller) this.connecting = null; }
    return this;
  }

  onMessage(event) {
    const raw = String(event.data);
    if (Buffer.byteLength(raw, 'utf8') > MAX_CDP_MESSAGE_BYTES) {
      this.close();
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (Object.hasOwn(message, 'sessionId') && typeof message.sessionId !== 'string') return;
    const sessionId = message.sessionId || '';
    // A reply (even one with an unknown/malformed ID) is not an event.
    if (Object.hasOwn(message, 'id')) {
      if (!Number.isSafeInteger(message.id) || message.id <= 0) return;
      const pendingKey = `${sessionId}:${message.id}`;
      if (!this.pending.has(pendingKey)) return;
      const pending = this.pending.get(pendingKey);
      this.pending.delete(pendingKey);
      clearTimeout(pending.timer);
      const hasResult = Object.hasOwn(message, 'result');
      const hasError = Object.hasOwn(message, 'error');
      const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
      if (hasResult === hasError || !isRecord(hasResult ? message.result : message.error)) {
        pending.reject(new Error('Invalid CDP response'));
      } else if (hasError) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }
    if (typeof message.method !== 'string' || !message.method) return;
    const observers = this.observers.get(message.method);
    if (observers) {
      for (const observer of [...observers]) {
        try { observer(message.params || {}, sessionId); } catch {}
      }
    }
    const eventKey = JSON.stringify([sessionId, message.method]);
    const listeners = this.waiters.get(eventKey);
    if (!listeners) return;
    this.waiters.delete(eventKey);
    for (const listener of listeners) {
      clearTimeout(listener.timer);
      listener.resolve(message.params || {});
    }
  }

  onClose() {
    this.closed = true;
    // A retained session must not pin the detached WebSocket after disconnect.
    disposeCdpWebSocket(this.socket);
    this.socket = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP websocket closed'));
    }
    this.pending.clear();
    for (const listeners of this.waiters.values()) {
      for (const listener of listeners) {
        clearTimeout(listener.timer);
        listener.reject(new Error('CDP websocket closed'));
      }
    }
    this.waiters.clear();
    this.observers.clear();
  }

  observe(method, callback, { sessionId = null } = {}) {
    const observer = (params, eventSessionId) => {
      if (sessionId === null || sessionId === eventSessionId) callback(params, eventSessionId);
    };
    const listeners = this.observers.get(method) || new Set();
    listeners.add(observer);
    this.observers.set(method, listeners);
    return () => {
      const current = this.observers.get(method);
      if (!current) return;
      current.delete(observer);
      if (!current.size) this.observers.delete(method);
    };
  }

  send(method, params = {}, sessionId = '', timeoutMs = this.timeoutMs) {
    if (this.closed || !this.socket || this.socket.readyState !== 1) {
      return Promise.reject(new Error('CDP websocket is not open'));
    }
    const id = this.nextId++;
    const key = `${sessionId}:${id}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        // A failed synchronous WebSocket write must not retain a pending
        // request (and its timer) for the rest of the CDP deadline.
        this.pending.delete(key);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  waitFor(method, timeoutMs = this.timeoutMs, signal = null, sessionId = '') {
    const eventKey = JSON.stringify([sessionId, method]);
    if (signal?.aborted) return Promise.reject(new Error(`${method} aborted`));
    // Chrome may disconnect between the preceding command and subscription.
    // Do not turn an already-dead socket into a full navigation timeout.
    if (this.closed || !this.socket || this.socket.readyState !== 1) {
      return Promise.reject(new Error('CDP websocket is not open'));
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new Error(`${method} aborted`)); return; }
      const listeners = this.waiters.get(eventKey) || [];
      const remove = () => {
        const current = this.waiters.get(eventKey) || [];
        const next = current.filter(item => item !== listener);
        if (next.length) this.waiters.set(eventKey, next); else this.waiters.delete(eventKey);
        clearTimeout(listener.timer);
        signal?.removeEventListener('abort', abort);
      };
      const listener = {
        resolve:value => { signal?.removeEventListener('abort', abort); resolve(value); },
        reject:error => { signal?.removeEventListener('abort', abort); reject(error); },
        timer:null,
      };
      const abort = () => { remove(); listener.reject(new Error(`${method} aborted`)); };
      listener.timer = setTimeout(() => {
        remove();
        listener.reject(new Error(`${method} timed out`));
      }, timeoutMs);
      listeners.push(listener);
      this.waiters.set(eventKey, listeners);
      signal?.addEventListener('abort', abort, { once:true });
      if (signal?.aborted) abort();
    });
  }

  close() {
    this.connecting?.abort();
    if (this.closed) return;
    try { this.socket?.close(); } catch {}
    this.onClose();
  }
}
