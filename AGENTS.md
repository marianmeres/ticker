# AGENTS.md - Machine-Readable Package Documentation

## Package Identity

- **Name:** `@marianmeres/ticker`
- **Version:** 1.17.0
- **License:** MIT
- **Repository:** https://github.com/marianmeres/ticker
- **NPM:** https://www.npmjs.com/package/@marianmeres/ticker
- **JSR:** https://jsr.io/@marianmeres/ticker

## Purpose

A timing utility library that provides store-compatible reactive tickers for periodic
execution. Uses recursive `setTimeout` with drift correction for accurate timing.

## Core Concepts

### Ticker Types

1. **Regular Ticker (`createTicker`)**: Fixed-frequency timer using `setTimeout` with
   drift correction
2. **RAF Ticker (`createTickerRAF`)**: Timer synchronized with browser's
   `requestAnimationFrame` cycle
3. **Delayed Worker Ticker (`createDelayedWorkerTicker`)**: Timer for async work with
   guaranteed delay between executions

### Key Behaviors

- **Store-compatible API**: Uses `subscribe()` pattern from `@marianmeres/store`
- **Drift correction**: Automatically adjusts timing to maintain accurate intervals
- **Error resilience**: Subscriber errors are caught; ticker continues running
- **Chainable API**: All control methods return the ticker instance

## File Structure

```
src/
├── mod.ts                 # Entry point, re-exports all public API
├── create-ticker.ts       # Main ticker factory functions and types
├── get-raf.ts             # RAF abstraction with server polyfill
├── set-timeout-raf.ts     # setTimeout using RAF timing
└── is-browser.ts          # Browser environment detection
tests/
├── ticker.test.ts         # Basic ticker tests
├── delayed-ticker-worker.test.ts  # Delayed worker tests
└── edge-cases.test.ts     # Edge case coverage
```

## Public API

### Factory Functions

| Function                                                 | Returns               | Description                                     |
| -------------------------------------------------------- | --------------------- | ----------------------------------------------- |
| `createTicker(interval?, options?)`                      | `Ticker`              | Fixed-frequency timer with drift correction     |
| `createTickerRAF(interval?, options?)`                   | `Ticker`              | RAF-synchronized timer (browser-optimized)      |
| `createDelayedWorkerTicker(worker, interval?, options?)` | `DelayedWorkerTicker` | Timer for async work with post-completion delay |

### Types

```typescript
type Interval = number | ((previous: number, storeVal: any) => number);
type ErrorHandler = (error: unknown) => void;

interface TickerOptions {
	start?: boolean;
	logger?: ((...args: unknown[]) => void) | null;
	onError?: ErrorHandler | null;
}

interface Ticker {
	subscribe(cb: (timestamp: number) => void): () => void;
	start(): Ticker;
	stop(): Ticker;
	toggle(): Ticker;
	isStarted(): boolean;
	setInterval(msOrFn: Interval): Ticker;
	getInterval(): number;
}

interface DelayedTickerVal {
	started: number; // Timestamp or 0
	finished: number; // Timestamp or 0
	error: any; // Error or null
	result: any; // Return value or null
}

interface DelayedWorkerTicker {
	subscribe(cb: (value: DelayedTickerVal) => void): () => void;
	start(): DelayedWorkerTicker;
	stop(): DelayedWorkerTicker;
	toggle(): DelayedWorkerTicker;
	isStarted(): boolean;
	setInterval(ms: Interval): DelayedWorkerTicker;
	getInterval(): number;
}
```

### Helper Functions

| Function                   | Returns        | Description                                          |
| -------------------------- | -------------- | ---------------------------------------------------- |
| `isBrowser()`              | `boolean`      | Detects browser environment                          |
| `getRaf()`                 | `RafInterface` | Returns RAF functions (native or polyfill)           |
| `setTimeoutRAF(cb, delay)` | `() => void`   | setTimeout using RAF timing, returns cancel function |

## Dependencies

- **Runtime:** `@marianmeres/store` (JSR: `jsr:@marianmeres/store@^2.3.1`)
- **Dev/Test:** `@std/assert`, `@std/fs`, `@std/path`

## Platform Support

- **Deno:** Native support
- **Node.js:** Via npm package (built with dnt)
- **Browser:** Full support with native RAF
- **Server/SSR:** RAF polyfill using setTimeout at ~60Hz

## Implementation Details

### Drift Correction Algorithm (createTicker / createTickerRAF)

Internal state:

- `_baseInterval` — last raw interval value (from function or static). Powers
  `getInterval()` and is passed as `previous` to the next interval-function call.
- `_scheduledDelay` — last adjusted delay actually handed to `setTimeout` /
  `setTimeoutRAF`. Used only for offset math.
- `_last` — `Date.now()` at the end of the previous tick cycle (subscribers completed).
  `0` = no previous tick (first tick after `start()`).

Per tick:

```
1. Publish Date.now() to subscribers (synchronous).
2. If subscriber called stop(), return before scheduling.
3. offset = _last === 0 ? 0 : (now - _last) - _scheduledDelay
   (first tick skips correction; subsequent ticks measure actual cycle time
    against the last scheduled delay.)
4. _baseInterval  = _getInterval(_baseInterval)
5. _scheduledDelay = max(MIN_TIMEOUT, _baseInterval - offset)
6. Schedule next tick via setTimeout(_tick, _scheduledDelay).
7. _last = now
```

`MIN_TIMEOUT` is `0` for `createTicker`, `1000/60` (~16.67ms) for `createTickerRAF`.

### Delayed Worker Algorithm (createDelayedWorkerTicker)

No drift correction — the contract is "delay between calls," not "fixed frequency."

Per tick:

```
1. If stopped, return.
2. Publish { started: Date.now() }.
3. Await worker(previous).
4. If still running, publish { started, finished: Date.now(), error?, result? }.
5. If still running, schedule next tick via setTimeout(_tick, _baseInterval).
```

`stop()` publishes `{ 0, 0, null, null }` after clearing the timer, so subscribers
observe a clean "stopped" state regardless of whether a worker was in flight.

### Timer Cleanup

- Regular ticker: `clearTimeout(timerId)`
- RAF ticker: Timer ID is a cancel function, called directly
- Both reset internal state on stop
- Timer handle uses `null` as the sentinel (not `0`); type is
  `ReturnType<typeof setTimeout> | (() => void) | null`.

### Error Handling

Errors are propagated to `onError` handler if provided, otherwise logged to
`console.error`. The ticker continues running after errors.

## Common Patterns

### Basic Timer

```typescript
const ticker = createTicker(1000);
const unsub = ticker.subscribe((ts) => ts && console.log("tick"));
ticker.start();
// cleanup: ticker.stop(); unsub();
```

### Polling with Retry

```typescript
const ticker = createDelayedWorkerTicker(
	async () => fetch("/api/status").then((r) => r.json()),
	5000,
	{ start: true },
);
ticker.subscribe(({ error, result }) => {
	if (error) console.error(error);
	else handleResult(result);
});
```

### Dynamic Interval (Exponential Backoff)

```typescript
let attempts = 0;
const ticker = createTicker((prev) => Math.min(1000 * 2 ** attempts++, 30000));
```

### Animation Loop

```typescript
const ticker = createTickerRAF(1000 / 60);
ticker.subscribe((ts) => ts && render());
ticker.start();
```

## Constraints

- Interval must be a finite positive number (throws `TypeError` otherwise). Non-integer
  values are accepted and floored via `Math.floor`. `NaN`, `Infinity`, `-Infinity`, and
  values `≤ 0` all throw.
- The initial interval (static or function-returned with `previous = 0`) is validated
  eagerly at construction time — errors surface on `createTicker(…)`, not on first tick.
- RAF ticker warns at construction if a static interval is `< 1000/60` (~16.67ms).
  Function-form intervals are not warned upfront; their values are clamped at runtime
  via `MIN_TIMEOUT`.
- Subscriber work should be synchronous; for async work use `createDelayedWorkerTicker`.
- `createTicker` / `createTickerRAF` store value is `0` when stopped, timestamp
  (`Date.now()`) when running.
- `createDelayedWorkerTicker` store value on `stop()` is the zeroed
  `DelayedTickerVal` (`{ 0, 0, null, null }`), matching the documented "stopped" row.
- `getInterval()` is a pure read; the interval function is only invoked at
  construction, on `start()`, on `setInterval()`, and on each tick.

## Testing

```bash
deno test           # Run all tests
deno test --watch   # Watch mode
```

## Building for NPM

```bash
deno task npm:build    # Build to .npm-dist/
deno task npm:publish  # Build and publish
```
