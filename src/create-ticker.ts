import { createStore } from "@marianmeres/store";
import { setTimeoutRAF } from "./set-timeout-raf.ts";

/**
 * Interval can be a static number of milliseconds or a function that returns
 * the number of milliseconds. The function receives the previous interval value
 * and the current store value as arguments.
 */
export type Interval = number | ((previous: number, storeVal: any) => number);

/**
 * Error handler function type.
 */
export type ErrorHandler = (error: unknown) => void;

/**
 * Options for createTicker and createTickerRAF.
 */
export interface TickerOptions {
	/** Whether to start the ticker immediately. Defaults to false. */
	start?: boolean;
	/** Optional debug logger function. */
	logger?: ((...args: unknown[]) => void) | null;
	/** Optional error handler for subscriber errors. If not provided, errors are logged to console. */
	onError?: ErrorHandler | null;
}

/**
 * Ticker instance returned by `createTicker` and `createTickerRAF`.
 * Provides a store-compatible subscription API for reactive timing.
 */
export interface Ticker {
	/**
	 * Subscribe to tick events. The callback receives the current timestamp
	 * (Date.now()) on each tick, or 0 when the ticker is stopped.
	 * Returns an unsubscribe function.
	 */
	subscribe: (cb: (timestamp: number) => void) => () => void;
	/**
	 * Start the ticker. Returns the ticker instance for chaining.
	 */
	start: () => Ticker;
	/**
	 * Stop the ticker and reset state. Returns the ticker instance for chaining.
	 */
	stop: () => Ticker;
	/**
	 * Toggle between started and stopped states. Returns the ticker instance for chaining.
	 */
	toggle: () => Ticker;
	/**
	 * Check if the ticker is currently running.
	 */
	isStarted: () => boolean;
	/**
	 * Change the interval dynamically. Accepts a number or a function.
	 * Returns the ticker instance for chaining.
	 */
	setInterval: (msOrFn: Interval) => Ticker;
	/**
	 * Get the current interval value in milliseconds. Pure read — does not
	 * invoke the interval function.
	 */
	getInterval: () => number;
}

/**
 * Validates that the interval is a finite positive number, coerced to integer
 * via `Math.floor`.
 *
 * @throws {TypeError} If the interval is not finite or not positive.
 */
const _assertValidInterval = (ms: unknown): number => {
	const n = typeof ms === "number" ? ms : Number(ms);
	if (!Number.isFinite(n) || n <= 0) {
		throw new TypeError(
			`Invalid interval. Expecting positive finite number of milliseconds.`,
		);
	}
	return Math.floor(n);
};

/** Internal: union of possible timer handle shapes. */
type TimerHandle = ReturnType<typeof setTimeout> | (() => void) | null;

/** Internal ticker factory */
function _createTicker(
	interval: Interval = 1000,
	start = false,
	logger: ((...args: unknown[]) => void) | null = null,
	useRaf = false,
	onError: ErrorHandler | null = null,
): Ticker {
	const _log = (...v: unknown[]) =>
		typeof logger === "function" ? logger.apply(null, v) : null;

	// sanity check (static intervals only; function intervals are clamped at runtime by MIN_TIMEOUT)
	if (useRaf && typeof interval === "number" && interval < 1000 / 60) {
		console.warn(
			[
				"Smaller interval than 60Hz may not be accurate with RAF ticker.",
				"Consider using `createTicker` instead of `createTickerRAF`.",
			].join(" "),
		);
	}
	const MIN_TIMEOUT = useRaf ? 1000 / 60 : 0;
	const _setTimeout = useRaf ? setTimeoutRAF : setTimeout;

	const _store = createStore<number>(0, onError ? { onError } : undefined);
	let _timerId: TimerHandle = null;

	const _getInterval = (previous: number) =>
		_assertValidInterval(
			typeof interval === "function" ? interval(previous, _store.get()) : interval,
		);

	// `_baseInterval` = last raw interval value (from fn or static). Drives `getInterval()`
	// and is passed as `previous` to the next interval-function call.
	let _baseInterval = _getInterval(0);
	// `_scheduledDelay` = last adjusted delay actually handed to setTimeout. Used only for
	// drift-correction offset math.
	let _scheduledDelay = _baseInterval;

	// special case flag so we can stop from inside a subscriber
	let _isStarted = start;

	// `_last` = Date.now() at the end of the previous tick cycle (after subscribers ran).
	// 0 = no previous tick yet (used to skip drift correction on the first tick).
	let _last = 0;

	const _tick = () => {
		// publish the tick (subscribers run synchronously and may take time)
		// note: subscriber errors are caught by the underlying store/pubsub
		_store.set(Date.now());

		// subscriber may have called stop() — bail out before scheduling the next tick
		if (!_isStarted) return;

		const _now = Date.now();
		// First tick: no previous cycle to measure drift against.
		// Subsequent ticks: offset = actual cycle time − scheduled delay.
		const _offset = _last === 0 ? 0 : _now - _last - _scheduledDelay;

		_baseInterval = _getInterval(_baseInterval);
		_scheduledDelay = Math.max(MIN_TIMEOUT, _baseInterval - _offset);

		_timerId = _setTimeout(_tick, _scheduledDelay);
		_last = _now;

		_log({ _now, _offset, _baseInterval, _scheduledDelay });
	};

	const _clearTimer = () => {
		if (_timerId !== null) {
			if (typeof _timerId === "function") _timerId();
			else clearTimeout(_timerId);
			_timerId = null;
		}
	};

	const ticker: Ticker = {
		subscribe: _store.subscribe,
		start: () => {
			_isStarted = true;
			// reset drift-correction state so restart behaves like a fresh start
			_last = 0;
			_baseInterval = _getInterval(0);
			_scheduledDelay = _baseInterval;
			if (_timerId === null) _tick();
			return ticker;
		},
		stop: () => {
			_isStarted = false;
			_store.set(0);
			_clearTimer();
			_last = 0;
			return ticker;
		},
		toggle: () => {
			_isStarted ? ticker.stop() : ticker.start();
			return ticker;
		},
		isStarted: () => _isStarted,
		setInterval: (msOrFn: Interval) => {
			interval = msOrFn;
			// eagerly refresh so getInterval() reflects the change immediately
			_baseInterval = _getInterval(_baseInterval);
			return ticker;
		},
		getInterval: () => _baseInterval,
	};

	if (start) ticker.start();

	return ticker;
}

/**
 * Creates a ticker that emits timestamps at regular intervals.
 *
 * The ticker uses recursive `setTimeout` with drift correction to maintain
 * accurate timing. Subscribers receive `Date.now()` on each tick, or `0`
 * when stopped.
 *
 * @param interval - Interval in milliseconds, or a function returning the interval.
 *                   Non-integer values are floored. Defaults to 1000ms.
 * @param startOrOptions - Whether to start immediately (boolean), or options object.
 * @param logger - Optional debug logger function (legacy signature only).
 * @returns A Ticker instance with start/stop/subscribe methods.
 *
 * @example
 * ```typescript
 * // Legacy signature
 * const ticker = createTicker(1000, true, console.log);
 *
 * // Options object signature
 * const ticker = createTicker(1000, { start: true, onError: () => {} });
 *
 * const unsub = ticker.subscribe((timestamp) => {
 *   if (timestamp) console.log('Tick at', timestamp);
 * });
 * ticker.start();
 * // later...
 * ticker.stop();
 * unsub();
 * ```
 */
export function createTicker(
	interval: Interval = 1000,
	startOrOptions: boolean | TickerOptions = false,
	logger: ((...args: unknown[]) => void) | null = null,
): Ticker {
	if (typeof startOrOptions === "object" && startOrOptions !== null) {
		const opts = startOrOptions;
		return _createTicker(
			interval,
			opts.start ?? false,
			opts.logger ?? null,
			false,
			opts.onError ?? null,
		);
	}
	return _createTicker(
		interval,
		startOrOptions as boolean,
		logger,
		false,
		null,
	);
}

/**
 * Creates a ticker that uses `requestAnimationFrame` for timing.
 *
 * This is useful for animations or visual updates that should sync with
 * the browser's repaint cycle. The minimum effective interval is ~16.67ms (60Hz).
 *
 * @param interval - Interval in milliseconds, or a function returning the interval.
 *                   Defaults to 1000ms. Static values below 16.67ms trigger a warning;
 *                   dynamic values are clamped to ~16.67ms at runtime.
 * @param startOrOptions - Whether to start immediately (boolean), or options object.
 * @param logger - Optional debug logger function (legacy signature only).
 * @returns A Ticker instance with start/stop/subscribe methods.
 *
 * @example
 * ```typescript
 * // Legacy signature
 * const ticker = createTickerRAF(1000 / 60, true);
 *
 * // Options object signature
 * const ticker = createTickerRAF(1000 / 60, { onError: () => {} });
 *
 * ticker.subscribe((timestamp) => {
 *   if (timestamp) updateAnimation();
 * });
 * ticker.start();
 * ```
 */
export const createTickerRAF = (
	interval: Interval = 1000,
	startOrOptions: boolean | TickerOptions = false,
	logger: ((...args: unknown[]) => void) | null = null,
): Ticker => {
	if (typeof startOrOptions === "object" && startOrOptions !== null) {
		const opts = startOrOptions;
		return _createTicker(
			interval,
			opts.start ?? false,
			opts.logger ?? null,
			true,
			opts.onError ?? null,
		);
	}
	return _createTicker(interval, startOrOptions as boolean, logger, true, null);
};

/**
 * Options for createDelayedWorkerTicker.
 */
export interface DelayedWorkerTickerOptions {
	/** Whether to start the ticker immediately. Defaults to false. */
	start?: boolean;
	/** Optional error handler for subscriber errors. If not provided, errors are logged to console. */
	onError?: ErrorHandler | null;
}

/**
 * Value emitted by DelayedWorkerTicker on each tick.
 */
export interface DelayedTickerVal {
	/** Timestamp when the worker started (or 0 if not started / stopped) */
	started: number;
	/** Timestamp when the worker finished (or 0 if still running / stopped) */
	finished: number;
	/** Error thrown by the worker, if any */
	error: any;
	/** Result returned by the worker, if successful */
	result: any;
}

/**
 * Ticker instance for async workers, returned by `createDelayedWorkerTicker`.
 * Guarantees a delay between worker calls rather than a fixed frequency.
 */
export interface DelayedWorkerTicker {
	/**
	 * Subscribe to worker state changes. The callback receives an object with
	 * `started`, `finished`, `error`, and `result` properties.
	 * Returns an unsubscribe function.
	 */
	subscribe: (cb: (value: DelayedTickerVal) => void) => () => void;
	/**
	 * Start the worker ticker. Returns the ticker instance for chaining.
	 */
	start: () => DelayedWorkerTicker;
	/**
	 * Stop the worker ticker. Also resets the store to the zeroed state
	 * so subscribers observe a clean "stopped" signal. Returns the ticker
	 * instance for chaining.
	 */
	stop: () => DelayedWorkerTicker;
	/**
	 * Toggle between started and stopped states. Returns the ticker instance for chaining.
	 */
	toggle: () => DelayedWorkerTicker;
	/**
	 * Check if the ticker is currently running.
	 */
	isStarted: () => boolean;
	/**
	 * Change the interval dynamically. Accepts a number or a function.
	 * Returns the ticker instance for chaining.
	 */
	setInterval: (ms: Interval) => DelayedWorkerTicker;
	/**
	 * Get the current interval value in milliseconds. Pure read — does not
	 * invoke the interval function.
	 */
	getInterval: () => number;
}

/**
 * Creates a ticker for async workers that waits for the work to complete
 * before scheduling the next tick.
 *
 * Unlike `createTicker`, this guarantees a delay *between* worker calls,
 * not a fixed frequency. This is ideal for periodic async operations like
 * API polling where you want to avoid overlapping requests.
 *
 * @param worker - Async function to execute on each tick. Receives the previous
 *                 tick's value as an argument.
 * @param interval - Delay in milliseconds after worker completes before next call.
 *                   Can be a number or a function returning a number. Defaults to 1000ms.
 * @param startOrOptions - Whether to start immediately (boolean), or options object.
 * @returns A DelayedWorkerTicker instance.
 *
 * @example
 * ```typescript
 * // Legacy signature
 * const ticker = createDelayedWorkerTicker(fetchData, 5000, true);
 *
 * // Options object signature
 * const ticker = createDelayedWorkerTicker(
 *   async () => {
 *     const response = await fetch('/api/data');
 *     return response.json();
 *   },
 *   5000,
 *   { onError: () => {} }
 * );
 *
 * ticker.subscribe(({ started, finished, error, result }) => {
 *   if (started && !finished) {
 *     console.log('Fetching...');
 *   } else if (finished && !error) {
 *     console.log('Got data:', result);
 *   } else if (error) {
 *     console.error('Fetch failed:', error);
 *   }
 * });
 *
 * ticker.start();
 * ```
 */
export const createDelayedWorkerTicker = (
	worker: (previous: DelayedTickerVal) => Promise<unknown> | unknown,
	interval: Interval = 1000,
	startOrOptions: boolean | DelayedWorkerTickerOptions = false,
): DelayedWorkerTicker => {
	const start = typeof startOrOptions === "object" && startOrOptions !== null
		? startOrOptions.start ?? false
		: (startOrOptions as boolean);
	const onError = typeof startOrOptions === "object" && startOrOptions !== null
		? startOrOptions.onError ?? null
		: null;

	const _createVal = (o: Partial<DelayedTickerVal> = {}): DelayedTickerVal => ({
		started: 0,
		finished: 0,
		error: null,
		result: null,
		...o,
	});

	const _store = createStore<DelayedTickerVal>(
		_createVal(),
		onError ? { onError } : undefined,
	);

	const _getInterval = (previous: number) =>
		_assertValidInterval(
			typeof interval === "function" ? interval(previous, _store.get()) : interval,
		);

	let _timerId: TimerHandle = null;
	let _isStarted = start;
	// eagerly computed, consistent with createTicker; makes getInterval() pure
	let _baseInterval = _getInterval(0);

	const _tick = async () => {
		if (!_isStarted) return;
		const started = Date.now();
		try {
			const previous = _store.get();
			_store.set(_createVal({ started }));
			const result = await worker(previous);
			// only publish the completion state if we haven't been stopped in the meantime
			if (_isStarted) {
				_store.set(
					_createVal({ started, finished: Date.now(), error: null, result }),
				);
			}
		} catch (error) {
			if (_isStarted) {
				_store.set(_createVal({ started, finished: Date.now(), error }));
			}
		}

		if (_isStarted) {
			if (_timerId !== null) clearTimeout(_timerId as ReturnType<typeof setTimeout>);
			_baseInterval = _getInterval(_baseInterval);
			_timerId = setTimeout(_tick, _baseInterval);
		}
	};

	const ticker: DelayedWorkerTicker = {
		subscribe: _store.subscribe,
		start: () => {
			_isStarted = true;
			_baseInterval = _getInterval(0);
			if (_timerId === null) _tick();
			return ticker;
		},
		stop: () => {
			_isStarted = false;
			if (_timerId !== null) {
				clearTimeout(_timerId as ReturnType<typeof setTimeout>);
				_timerId = null;
			}
			// reset to zeroed state so subscribers observe a clean "stopped" signal
			// (consistent with createTicker's stop() publishing 0)
			_store.set(_createVal());
			return ticker;
		},
		toggle: () => {
			_isStarted ? ticker.stop() : ticker.start();
			return ticker;
		},
		isStarted: () => _isStarted,
		setInterval: (msOrFn: Interval) => {
			interval = msOrFn;
			_baseInterval = _getInterval(_baseInterval);
			return ticker;
		},
		getInterval: () => _baseInterval,
	};

	if (start) ticker.start();

	return ticker;
};
