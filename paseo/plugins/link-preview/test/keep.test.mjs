// What cards show is kept for a while, and only a few links are read at a time.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { keeper } from "../server/keep.ts";

test("a read is kept, and one that failed is tried again sooner", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const keep = keeper({ keepMs: 1_000, keepFailedMs: 100 });
    let reads = 0;
    const good = async () => (reads += 1);
    assert.deepEqual(await Promise.all([keep("a", good), keep("a", good)]), [1, 1]);
    mock.timers.tick(999);
    assert.equal(await keep("a", good), 1);
    mock.timers.tick(1);
    assert.equal(await keep("a", good), 2);

    let tries = 0;
    const bad = async () => {
      tries += 1;
      throw new Error("down");
    };
    await assert.rejects(keep("b", bad), /down/);
    mock.timers.tick(99);
    await assert.rejects(keep("b", bad), /down/);
    assert.equal(tries, 1);
    mock.timers.tick(1);
    await assert.rejects(keep("b", bad), /down/);
    assert.equal(tries, 2);
  } finally {
    mock.timers.reset();
  }
});

test("four links are read at a time, and the others wait", async () => {
  const keep = keeper({ keepMs: 1_000, keepFailedMs: 100 });
  const finish = [];
  let running = 0;
  let most = 0;
  const read = () =>
    new Promise((resolve) => {
      running += 1;
      most = Math.max(most, running);
      finish.push(() => {
        running -= 1;
        resolve();
      });
    });
  const all = Promise.all(Array.from({ length: 10 }, (_, index) => keep(`link ${index}`, read)));
  for (let done = 0; done < 10; done += 1) {
    while (finish.length === 0) await new Promise((resolve) => setImmediate(resolve));
    finish.shift()();
  }
  await all;
  assert.equal(most, 4);
});
