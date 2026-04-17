import { assert, assertEquals } from "@std/assert";
import { createDelayedWorkerTicker } from "../src/create-ticker.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.test("delayed ticker", async () => {
	let i = 0;
	const t = createDelayedWorkerTicker(
		(_previousVal: unknown) => {
			if (++i === 2) throw new Error("Boo");
			return i;
		},
		10,
		false,
	);
	const log: any[] = [];

	const unsub = t.subscribe((v) => log.push(v));

	t.start();

	await sleep(29);
	t.stop();
	unsub();

	const finished = log.filter((v) => v.started && v.finished);

	// Initial emit (1) + 3 workers × 2 emits (started, finished) + stop zeroed emit (1) = 8
	assertEquals(log.length, 8);
	assertEquals(finished.length, 3);

	assert(finished[1].error);

	// stop() emits a zeroed state so subscribers see a clean "stopped" signal
	assertEquals(log[log.length - 1], {
		started: 0,
		finished: 0,
		error: null,
		result: null,
	});

	assertEquals(t.getInterval(), 10);
});

Deno.test("delayed ticker restart", async () => {
	let i = 0;
	const t = createDelayedWorkerTicker(
		(_previousVal: unknown) => ++i,
		() => 10,
		false,
	);
	const log: any[] = [];

	const unsub = t.subscribe((v) => log.push(v));

	t.start();

	await sleep(14);

	// restart
	i = 0;
	t.stop().start();

	await sleep(14);

	t.stop();
	unsub();

	const finished = log.filter((v) => v.started && v.finished);

	// Initial (1) + first run 2 workers × 2 (4) + first stop zeroed (1)
	// + second run 2 workers × 2 (4) + second stop zeroed (1) = 11
	assertEquals(log.length, 11);
	assertEquals(finished.length, 4);

	assertEquals(finished.filter((v) => v.result === 1).length, 2);
	assertEquals(finished.filter((v) => v.result === 2).length, 2);
});
