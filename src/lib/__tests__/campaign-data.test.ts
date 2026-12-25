import "./svelte-modules.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { effect_root } = (await import(
  // @ts-expect-error Svelte's own entry point for the $effect.root rune.
  "svelte/internal/client"
)) as { effect_root: (run: () => void) => () => void };
const { commands } = await import("../commands.ts");
const { CampaignData } =
  await import("../campaign-page/campaign-data.svelte.ts");

test("a failed refresh keeps the tables shown; only a failed first read shows as an error", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let failing = true;
  t.mock.method(commands.readTables, "run", async () => {
    if (failing) throw new Error("Failed to fetch");
    return { headSha: "h1", title: "Songs" };
  });
  let data!: InstanceType<typeof CampaignData>;
  t.after(
    effect_root(() => {
      data = new CampaignData(
        () => "camp",
        () => ({ progress: () => {} }) as never,
      );
    }),
  );
  await data.load();
  assert.match(data.loadError ?? "", /Failed to fetch/);
  failing = false;
  await data.load();
  assert.equal(data.loadError, null);

  failing = true;
  await data.load();
  assert.equal(data.loadError, null);
  assert.equal(data.title, "Songs");
  // A poll reports its failure to the refresh notice.
  await assert.rejects(data.load(true), /Failed to fetch/);
});
