export type ServerMsg =
  | { t: 'hello'; online: number; hf: number; country: string | null }
  | { t: 'stats'; online: number; hf: number }
  | { t: 'waiting'; online: number }
  | { t: 'matched'; country: string | null; demo: boolean; endsIn: number; prompt: number; style?: number; gear?: number }
  | { t: 'style'; s: number }
  | { t: 'gear'; g: number }
  | { t: 'prompt'; i: number }
  | { t: 'ball'; x: number; y: number; vx: number; vy: number; by: 'serve' | 'you' | 'them'; rally: number; h?: number }
  | { t: 'drop'; you: boolean; rally: number }
  | { t: 'result'; i: number; you: number | null; them: number | null }
  | { t: 'emoji'; e: number }
  | { t: 'stay' }
  | { t: 'extended'; endsIn: number }
  | { t: 'hf'; total: number; n: number }
  | { t: 'ended'; reason: 'time' | 'you_left' | 'partner_left' | 'upgrade'; hf: number; online: number }
  | { t: 'reported' }
  | { t: 'error'; code: 'rate' | 'cooldown' | 'max_length'; until?: number };

type Handlers = {
  onMsg: (m: ServerMsg) => void;
  onFrame: (buf: ArrayBuffer) => void;
  onOpen: () => void;
  onClose: () => void;
};

/** WebSocket with automatic reconnect. */
export class Net {
  private ws?: WebSocket;
  private retry = 0;
  private closedByUs = false;
  constructor(private h: Handlers) {}

  connect() {
    this.closedByUs = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.retry = 0; this.h.onOpen(); };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') { try { this.h.onMsg(JSON.parse(ev.data)); } catch { /* ignore */ } }
      else this.h.onFrame(ev.data as ArrayBuffer);
    };
    ws.onclose = () => {
      this.h.onClose();
      if (this.closedByUs) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
    this.ws = ws;
  }
  get open() { return this.ws?.readyState === WebSocket.OPEN; }
  send(msg: Record<string, unknown>) { if (this.open) this.ws!.send(JSON.stringify(msg)); }
  sendFrame(buf: ArrayBuffer) { if (this.open && this.ws!.bufferedAmount < 16_384) this.ws!.send(buf); }
  close() { this.closedByUs = true; this.ws?.close(); }
}
