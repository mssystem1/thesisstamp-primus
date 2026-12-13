import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createDemoServer } from "../src/demo.mjs";

test("the reviewer demo serves its fixture and stylesheet and exposes only public files", async (t) => {
  const server = createDemoServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Synthetic fixture/);

  const stylesheet = await fetch(origin + "/styles.css", { method: "HEAD" });
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get("content-type"), /^text\/css/);
  assert.equal((await fetch(origin + "/.env")).status, 404);
  assert.equal((await fetch(origin + "/src/cli.mjs")).status, 404);
});
