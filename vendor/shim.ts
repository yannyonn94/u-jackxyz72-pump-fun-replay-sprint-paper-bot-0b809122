// Minimal agent-fun/replay/v2 wire shim, written from scratch for this entry.
// Speaks the harness protocol on stdin/stdout: one JSON line per message.
//   hello -> once, before the first batch
//   batch -> once per slot: the bot answers with exactly one reply line
//   done  -> once, last; no reply is sent
// stdout carries replies only; diagnostics go to stderr.
// Determinism: no clock, no environment reads, no Math.random in this file.

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const BPS = 10_000n;

export type Pubkey = string;
export type U64 = string;

export interface Hello {
  type: 'hello';
  protocol: string;
  seed: U64;
  universe: unknown;
  capital: { lamports: U64 };
  caps: {
    max_open_positions: number;
    max_order_bps_of_real_reserve: number;
    max_orders_per_batch: number;
    shorts: false;
    leverage: false;
  };
  latency_slots: number;
  fees: {
    protocol_bps_fallback: number;
    creator_bps_fallback: number;
    base_fee_lamports: U64;
    priority_fee_lamports: U64;
    failed_tx_bps: number;
  };
}

export interface ChainEvent {
  event: 'TradeEvent' | 'CreateEvent' | 'CompleteEvent';
  mint: Pubkey;
  slot: number;
  [key: string]: unknown;
}

export interface Mark {
  mint: Pubkey;
  slot: number;
  virtual_token_reserves: U64;
  virtual_quote_reserves: U64;
  real_token_reserves: U64;
  real_quote_reserves: U64;
}

export interface Fill {
  client_id: string;
  mint: Pubkey;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected' | 'failed';
  reason: string | null;
  decided_slot: number;
  slot: number;
  quote_lamports: U64;
  token_amount: U64;
  fee_lamports: U64;
  tx_fee_lamports: U64;
  fee_fallback: boolean;
}

export interface Position {
  mint: Pubkey;
  token_amount: U64;
  cost_lamports: U64;
}

export interface Account {
  cash_lamports: U64;
  positions: Position[];
}

export interface Batch {
  type: 'batch';
  seq: number;
  slot: number;
  events: ChainEvent[];
  marks: Mark[];
  fills: Fill[];
  account: Account;
}

export interface Done {
  type: 'done';
  seq: number;
  reason: 'end_of_data' | 'aborted';
  account: Account;
}

export interface BuyInput {
  side: 'buy';
  mint: Pubkey;
  quote_lamports: bigint | string | number;
  max_slippage_bps: number;
  client_id?: string;
}

export interface SellInput {
  side: 'sell';
  mint: Pubkey;
  token_amount: bigint | string | number;
  max_slippage_bps: number;
  client_id?: string;
}

export type OrderInput = BuyInput | SellInput;

export interface Curve {
  mint: Pubkey;
  created_slot: number | null;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_token_reserves: bigint;
  real_quote_reserves: bigint;
  reserves_slot: number;
  trades: number;
  complete: boolean;
}

export interface Holding {
  token_amount: bigint;
  cost_lamports: bigint;
}

const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;
const U64_RE = /^(0|[1-9][0-9]{0,19})$/;

function toU64(value: unknown, what: string): U64 {
  let n: bigint | null = null;
  if (typeof value === 'bigint') n = value;
  else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) n = BigInt(value);
  else if (typeof value === 'string' && U64_RE.test(value)) n = BigInt(value);
  if (n === null || n < 0n || n > 18_446_744_073_709_551_615n) {
    throw new Error(`${what} must be a u64, got ${String(value)}`);
  }
  return n.toString();
}

export class BotState {
  readonly hello: Hello;
  seq = -1;
  slot = -1;
  account: Account;
  cash: bigint;
  readonly positions = new Map<Pubkey, Holding>();
  readonly curves = new Map<Pubkey, Curve>();
  readonly pending = new Map<string, OrderInput & { decided_slot: number; seq: number }>();
  #used = new Set<string>();
  #next = 1;

  constructor(hello: Hello) {
    this.hello = hello;
    this.account = { cash_lamports: hello.capital.lamports, positions: [] };
    this.cash = BigInt(hello.capital.lamports);
  }

  clientId(): string {
    for (;;) {
      const id = `o${this.#next++}`;
      if (!this.#used.has(id)) {
        this.#used.add(id);
        return id;
      }
    }
  }

  txFeeLamports(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  /** Max SOL this batch's buys on this mint may spend together (100 bps of real reserve). */
  maxBuyLamports(mint: Pubkey): bigint {
    const c = this.curves.get(mint);
    if (c === undefined || c.complete) return 0n;
    return (c.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  committedPositionCount(): number {
    const mints = new Set<Pubkey>(this.positions.keys());
    for (const p of this.pending.values()) if (p.side === 'buy') mints.add(p.mint);
    return mints.size;
  }

  freeCashLamports(): bigint {
    const tx = this.txFeeLamports();
    let free = this.cash;
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.side === 'buy') free -= BigInt(p.quote_lamports as string);
    }
    return free;
  }

  applyBatch(batch: Batch): void {
    this.seq = batch.seq;
    this.slot = batch.slot;
    for (const f of batch.fills) this.pending.delete(f.client_id);
    this.#setAccount(batch.account);
    for (const m of batch.marks) {
      const c = this.curves.get(m.mint);
      if (c !== undefined && m.slot < c.reserves_slot) continue;
      const curve = c ?? this.#newCurve(m.mint, null, m.slot);
      curve.virtual_token_reserves = BigInt(m.virtual_token_reserves);
      curve.virtual_quote_reserves = BigInt(m.virtual_quote_reserves);
      curve.real_token_reserves = BigInt(m.real_token_reserves);
      curve.real_quote_reserves = BigInt(m.real_quote_reserves);
      curve.reserves_slot = m.slot;
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const curve = this.#newCurve(e.mint, e.slot, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves as string);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves as string);
        curve.real_token_reserves = BigInt(e.real_token_reserves as string);
        curve.real_quote_reserves = 0n;
      } else if (e.event === 'TradeEvent') {
        const curve = this.curves.get(e.mint) ?? this.#newCurve(e.mint, null, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves as string);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves as string);
        curve.real_token_reserves = BigInt(e.real_token_reserves as string);
        curve.real_quote_reserves = BigInt(e.real_quote_reserves as string);
        curve.reserves_slot = e.slot;
        curve.trades += 1;
      } else {
        const curve = this.curves.get(e.mint) ?? this.#newCurve(e.mint, null, e.slot);
        curve.complete = true;
      }
    }
  }

  applyDone(done: Done): void {
    this.seq = done.seq;
    this.#setAccount(done.account);
  }

  /** Validate onBatch output and normalise it into wire orders (assigning client ids). */
  toOrders(result: unknown): Array<{ side: 'buy' | 'sell'; client_id: string; mint: Pubkey; quote_lamports?: U64; token_amount?: U64; max_slippage_bps: number }> {
    if (result === undefined || result === null) return [];
    if (!Array.isArray(result)) throw new Error(`batch ${this.seq}: onBatch must return an array of orders`);
    const cap = this.hello.caps.max_orders_per_batch;
    if (result.length > cap) {
      throw new Error(`batch ${this.seq}: ${result.length} orders over cap ${cap}`);
    }
    const taken = new Set<string>();
    const out: Array<{ side: 'buy' | 'sell'; client_id: string; mint: Pubkey; quote_lamports?: U64; token_amount?: U64; max_slippage_bps: number }> = [];
    for (let i = 0; i < result.length; i++) {
      const o = result[i] as Record<string, unknown>;
      if (o === null || typeof o !== 'object') throw new Error(`batch ${this.seq} order ${i}: not an object`);
      if (o.side !== 'buy' && o.side !== 'sell') throw new Error(`batch ${this.seq} order ${i}: bad side`);
      // The harness rejects an order with an unknown key, so fail fast here
      // instead of sending a reply the run would die on.
      const allowed = o.side === 'buy' ? new Set(['side', 'client_id', 'mint', 'quote_lamports', 'max_slippage_bps']) : new Set(['side', 'client_id', 'mint', 'token_amount', 'max_slippage_bps']);
      for (const k of Object.keys(o)) {
        if (!allowed.has(k)) throw new Error(`batch ${this.seq} order ${i}: unknown key "${k}" on a ${o.side} order`);
      }
      if (typeof o.mint !== 'string' || !PUBKEY_RE.test(o.mint)) throw new Error(`batch ${this.seq} order ${i}: bad mint`);
      const amountKey = o.side === 'buy' ? 'quote_lamports' : 'token_amount';
      const amount = toU64(o[amountKey], `batch ${this.seq} order ${i} ${amountKey}`);
      const bps = o.max_slippage_bps;
      if (typeof bps !== 'number' || !Number.isInteger(bps) || bps < 0 || bps > 10_000) {
        throw new Error(`batch ${this.seq} order ${i}: bad max_slippage_bps`);
      }
      let client_id: string;
      if (o.client_id !== undefined) {
        if (typeof o.client_id !== 'string' || !CLIENT_ID_RE.test(o.client_id)) {
          throw new Error(`batch ${this.seq} order ${i}: bad client_id`);
        }
        client_id = o.client_id;
      } else {
        client_id = this.clientId();
      }
      if (taken.has(client_id)) throw new Error(`batch ${this.seq}: duplicate client_id ${client_id}`);
      taken.add(client_id);
      out.push(
        o.side === 'buy'
          ? { side: 'buy', client_id, mint: o.mint, quote_lamports: amount, max_slippage_bps: bps }
          : { side: 'sell', client_id, mint: o.mint, token_amount: amount, max_slippage_bps: bps },
      );
    }
    return out;
  }

  recordOrders(orders: readonly { client_id: string; side: 'buy' | 'sell'; mint: Pubkey; quote_lamports?: U64; token_amount?: U64; max_slippage_bps: number }[]): void {
    for (const o of orders) {
      this.#used.add(o.client_id);
      const input: OrderInput & { decided_slot: number; seq: number } =
        o.side === 'buy'
          ? { side: 'buy', client_id: o.client_id, mint: o.mint, quote_lamports: o.quote_lamports as U64, max_slippage_bps: o.max_slippage_bps, decided_slot: this.slot, seq: this.seq }
          : { side: 'sell', client_id: o.client_id, mint: o.mint, token_amount: o.token_amount as U64, max_slippage_bps: o.max_slippage_bps, decided_slot: this.slot, seq: this.seq };
      this.pending.set(o.client_id, input);
    }
  }

  #newCurve(mint: Pubkey, created: number | null, slot: number): Curve {
    const curve: Curve = {
      mint,
      created_slot: created,
      virtual_token_reserves: 0n,
      virtual_quote_reserves: 0n,
      real_token_reserves: 0n,
      real_quote_reserves: 0n,
      reserves_slot: slot,
      trades: 0,
      complete: false,
    };
    this.curves.set(mint, curve);
    return curve;
  }

  #setAccount(account: Account): void {
    this.account = account;
    this.cash = BigInt(account.cash_lamports);
    this.positions.clear();
    for (const p of account.positions) {
      const tokens = BigInt(p.token_amount);
      if (tokens > 0n) this.positions.set(p.mint, { token_amount: tokens, cost_lamports: BigInt(p.cost_lamports) });
    }
  }
}

export interface Bot {
  onHello?(state: BotState): void | Promise<void>;
  onBatch(state: BotState, batch: Batch): readonly OrderInput[] | void | null | undefined | Promise<readonly OrderInput[] | void | null | undefined>;
  onDone?(state: BotState, done: Done): void | Promise<void>;
}

async function* readLines(input: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buf = '';
  for await (const chunk of input) {
    buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      yield line.endsWith('\r') ? line.slice(0, -1) : line;
      nl = buf.indexOf('\n');
    }
  }
  if (buf.length > 0) yield buf;
}

export async function runBot(bot: Bot): Promise<void> {
  let state: BotState | null = null;
  let lineNo = 0;
  for await (const line of readLines(process.stdin)) {
    lineNo++;
    if (line.trim() === '') continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      throw new Error(`input line ${lineNo} is not JSON`);
    }
    const type = typeof msg === 'object' && msg !== null && !Array.isArray(msg) ? (msg as { type?: unknown }).type : undefined;
    if (type === 'hello') {
      if (state !== null) throw new Error('second hello');
      state = new BotState(msg as Hello);
      await bot.onHello?.(state);
    } else if (type === 'batch') {
      const batch = msg as Batch;
      if (state === null) throw new Error('batch before hello');
      state.applyBatch(batch);
      const orders = state.toOrders(await bot.onBatch(state, batch));
      const text = JSON.stringify({ type: 'reply', seq: batch.seq, orders });
      if (new TextEncoder().encode(text).byteLength > 65_536) throw new Error(`batch ${batch.seq}: reply over 64 KiB`);
      state.recordOrders(orders);
      process.stdout.write(`${text}\n`);
    } else if (type === 'done') {
      const done = msg as Done;
      if (state === null) throw new Error('done before hello');
      state.applyDone(done);
      await bot.onDone?.(state, done);
      return;
    } else {
      throw new Error(`input line ${lineNo}: unknown message type ${String(type)}`);
    }
  }
  throw new Error(state === null ? 'input ended before hello' : 'input ended before done');
}
