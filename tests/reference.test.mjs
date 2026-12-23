import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  createReferenceLookup,
  referenceLookup,
} from "../server/providers-reference.mjs";

test("official snapshot resolves Nile tilapia with exact species-level provenance", async () => {
  const result = await referenceLookup("Oreochromis niloticus");
  const { fishbase, fao } = result.data;
  assert.equal(fishbase.spec_code, 2);
  assert.equal(fishbase.db, "FishBase");
  assert.equal(fishbase.stock_code, 1);
  assert.equal(fishbase.stock_level, "species in general");
  assert.equal(fishbase.temp_min, 13.5);
  assert.equal(fishbase.temp_max, 33);
  assert.equal(fishbase.depth_range[0], 0);
  assert.equal(fishbase.max_length_type, "SL");
  assert.equal(fishbase.source_references.temperature, 3);
  assert.equal(fao.asfis_code, "TLN");
  assert.equal(fao.capture.year, 2024);
  assert.equal(fao.capture.world, 320384.318);
  assert.equal(fao.aquaculture.world, 5612925.371);
  assert.equal(fao.aquaculture.measure_code, "Q_tlw");
  assert.equal(fao.aquaculture.korea, null);
  assert.equal(fao.aquaculture.korea_status, "not_reported");
  assert.equal(fao.capture.series.length, 10);
  assert.ok(
    result.lookups.every(
      (record) =>
        record.status === "ok" &&
        record.source_type === "official_source_snapshot",
    ),
  );
});

test("SeaLifeBase is resolved separately, unknown synonyms and genus are not guessed", async () => {
  const oyster = await referenceLookup("Magallana gigas");
  assert.equal(oyster.data.fishbase.db, "SeaLifeBase");
  assert.equal(oyster.data.fishbase.spec_code, 48094);
  assert.equal(oyster.data.fao.aquaculture.korea, 310075.595);
  const oldName = await referenceLookup("Crassostrea gigas");
  assert.equal(oldName.data.fishbase, undefined);
  assert.ok(oldName.lookups.every((record) => record.status === "notfound"));
  const unspecified = await referenceLookup("Oreochromis sp.");
  assert.deepEqual(unspecified.data, {});
  assert.ok(unspecified.lookups.every((record) => record.status === "skipped"));
});

test("ASFIS match without production stays empty instead of fabricated zero", async () => {
  const { data } = await referenceLookup("Danio rerio");
  assert.equal(data.fao.asfis_code, "DAI");
  assert.equal(data.fao.capture, null);
  assert.equal(data.fao.aquaculture, null);
});

test("returned values cannot mutate shared cached references", async () => {
  const first = await referenceLookup("Oreochromis niloticus");
  first.data.fishbase.temp_min = 999;
  first.data.fao.capture.series[0].t = 999;
  const second = await referenceLookup("  OREOCHROMIS   NILOTICUS ");
  assert.equal(second.data.fishbase.temp_min, 13.5);
  assert.notEqual(second.data.fao.capture.series[0].t, 999);
});

test("ambiguous exact names and corrupt shards remain explicit failures", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fish-reference-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify({
      generated_at: "2026-01-01",
      fishbase_version: "test",
      fao_version: "test",
    }),
  );
  const name = "testus species";
  const shard = createHash("sha256").update(name).digest("hex")[0];
  await writeFile(
    join(directory, `references-${shard}.json.gz`),
    gzipSync(
      JSON.stringify({
        [name]: {
          fishbase: [
            { spec_code: 1, db: "FishBase" },
            { spec_code: 2, db: "SeaLifeBase" },
          ],
        },
      }),
    ),
  );
  const lookup = createReferenceLookup({ directory });
  const result = await lookup(name);
  assert.equal(result.data.fishbase, undefined);
  assert.equal(result.lookups[0].status, "ambiguous");
  assert.equal(result.lookups[0].candidates.length, 2);
  await writeFile(join(directory, `references-${shard}.json.gz`), "broken");
  const broken = await createReferenceLookup({ directory })(name);
  assert.ok(broken.lookups.every((record) => record.status === "error"));
});

test("cancelled requests do not return data", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    referenceLookup("Oreochromis niloticus", controller.signal),
    { name: "AbortError" },
  );
});

test("manifest pins licensed originals and shards under runtime limits", async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL("../server/data/reference/manifest.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(manifest.fishbase_version, "26.06");
  assert.equal(manifest.fao_version, "2026.1.0");
  assert.equal(manifest.record_counts.fb, 36762);
  assert.equal(manifest.record_counts.slb, 102288);
  assert.equal(Object.keys(manifest.shards).length, 16);
  assert.ok(
    Object.values(manifest.shards).every(
      (shard) => shard.uncompressed_bytes < 16 * 1024 * 1024,
    ),
  );
  assert.ok(
    manifest.sources.every(
      (source) =>
        /^https:/.test(source.url) && /^[a-f0-9]{64}$/.test(source.sha256),
    ),
  );
  assert.equal(manifest.production.capture.latest_year, 2024);
  assert.ok(manifest.production.capture.excluded_other_unit_rows.Q_no_1 > 0);
  assert.equal(manifest.production.capture.duplicate_observations, 0);
  for (const shard of Object.values(manifest.shards)) {
    const bytes = await readFile(
      new URL(`../server/data/reference/${shard.file}`, import.meta.url),
    );
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      shard.sha256,
    );
  }
});
