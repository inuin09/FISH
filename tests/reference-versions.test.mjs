import test from "node:test";
import assert from "node:assert/strict";
import {
  REFERENCE_ENDPOINTS,
  parseFishBaseVersion,
  parseProductionVersion,
  parseAsfisVersion,
  discoverReferenceVersions,
  createReferenceVersionChecker,
  compareReferenceVersions,
  smallResponse,
  referenceSourceURLs,
} from "../server/reference-versions.mjs";
import {
  updateReasons,
  makeUpdatePlan,
} from "../scripts/check-reference-updates.mjs";
import { createReferenceLookup } from "../server/providers-reference.mjs";

function remote({ badAsfis = false, failedFishbase = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === "HEAD")
      return new Response(null, {
        headers: {
          etag: '"same"',
          "last-modified": "Thu, 09 Jul 2026 11:00:04 GMT",
        },
      });
    if (url === REFERENCE_ENDPOINTS.fishbase && failedFishbase)
      throw new Error("offline");
    if (
      url === REFERENCE_ENDPOINTS.fishbase ||
      url === REFERENCE_ENDPOINTS.sealifebase
    ) {
      const db = url === REFERENCE_ENDPOINTS.fishbase ? "fb" : "slb";
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>cboettig/fishbase/${db}/v25.04/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>cboettig/fishbase/${db}/v26.06/</Prefix></CommonPrefixes></ListBucketResult>`,
      );
    }
    if (url === REFERENCE_ENDPOINTS.production)
      return new Response(
        '<a href="Capture_2025.1.0.zip">older</a><a href="Capture_2026.1.0.zip">new</a><a href="Aquaculture_2026.1.0.zip">new</a>',
      );
    if (url === REFERENCE_ENDPOINTS.asfis)
      return new Response(Buffer.from("PK\x01\x02 ASFIS_sp_2026.1.csv"), {
        status: badAsfis ? 200 : 206,
        headers: { etag: '"same"' },
      });
    throw new Error("unexpected endpoint");
  };
  return { fetchImpl, calls };
}
const manifest = {
  fishbase_version: "26.06",
  sealifebase_version: "26.06",
  fao_version: "2026.1.0",
  capture_version: "2026.1.0",
  aquaculture_version: "2026.1.0",
  asfis_version: "2026.1",
};

test("official version parsing sorts numerically, refuses incomplete or non-target catalogues", () => {
  assert.equal(
    parseProductionVersion(
      '<a href="Capture_2026.9.0.zip"></a><a href="Capture_2026.10.0.zip"></a>',
      "Capture",
    ),
    "2026.10.0",
  );
  assert.equal(
    parseAsfisVersion(Buffer.from("PK ASFIS_sp_2026.1.csv")),
    "2026.1",
  );
  assert.throws(
    () =>
      parseFishBaseVersion(
        "<IsTruncated>true</IsTruncated><Prefix>cboettig/fishbase/fb/v26.06/</Prefix>",
        "fb",
      ),
    /incomplete/,
  );
  assert.throws(
    () =>
      parseProductionVersion(
        '<a href="Capture_2026.1.0.zip">x</a>',
        "Aquaculture",
      ),
    /not_found/,
  );
});

test("runtime checks only four small public resources and refuses a full ZIP fallback", async () => {
  const good = remote();
  const latest = await discoverReferenceVersions(good.fetchImpl);
  assert.equal(latest.fishbase.version, "26.06");
  assert.equal(latest.production.capture, "2026.1.0");
  assert.equal(latest.asfis.version, "2026.1");
  assert.equal(good.calls.length, 4);
  assert.equal(
    good.calls.find((x) => x.url === REFERENCE_ENDPOINTS.asfis).options.headers
      .Range,
    "bytes=-16384",
  );
  const bad = await discoverReferenceVersions(
    remote({ badAsfis: true }).fetchImpl,
  );
  assert.equal(bad.asfis.status, "error");
  await assert.rejects(
    smallResponse(new Response(new Uint8Array(128 * 1024 + 1))),
    /metadata_too_large/,
  );
});

test("simultaneous and repeated requests share the daily version cache", async () => {
  let now = Date.UTC(2026, 11, 24);
  const upstream = remote();
  const check = createReferenceVersionChecker({
    fetchImpl: upstream.fetchImpl,
    now: () => now,
    ttlMs: 100,
    errorTtlMs: 10,
  });
  const records = await Promise.all(Array.from({ length: 10 }, () => check()));
  assert.equal(upstream.calls.length, 4);
  records[0].fishbase.version = "tampered";
  assert.equal((await check()).fishbase.version, "26.06");
  assert.equal(upstream.calls.length, 4);
  now += 101;
  await check();
  assert.equal(upstream.calls.length, 8);
});

test("failed latest checks preserve usable snapshot data and do not claim freshness", async () => {
  const latest = await discoverReferenceVersions(
    remote({ failedFishbase: true }).fetchImpl,
  );
  const lookup = createReferenceLookup({ versionChecker: async () => latest });
  const result = await lookup("Oreochromis niloticus");
  assert.equal(result.data.fishbase.spec_code, 2);
  assert.equal(result.data.fishbase.status, "ok");
  assert.equal(result.data.fishbase.freshness.status, "unverified");
  assert.match(result.data.fishbase.note, /최신 여부 미확인/);
  const newer = structuredClone(latest);
  newer.fishbase = {
    status: "ok",
    version: "27.01",
    source_url: REFERENCE_ENDPOINTS.fishbase,
  };
  assert.equal(
    compareReferenceVersions(manifest, newer, "fishbase", "FishBase").status,
    "update_available",
  );
});

test("automation compares fingerprints, supports independent releases, and rejects downgrades", async () => {
  const upstream = remote(),
    latest = await discoverReferenceVersions(upstream.fetchImpl);
  const sources = referenceSourceURLs(latest).map((source) => ({
    ...source,
    etag: '"same"',
    last_modified: "Thu, 09 Jul 2026 11:00:04 GMT",
  }));
  const installed = { ...manifest, sources };
  assert.deepEqual(updateReasons(installed, latest, sources), []);
  const changed = structuredClone(sources);
  changed[0].etag = '"changed"';
  assert.match(updateReasons(installed, latest, changed)[0], /ETag changed/);
  const separate = structuredClone(latest);
  separate.sealifebase.version = "27.01";
  separate.production.aquaculture = "2027.1.0";
  const urls = referenceSourceURLs(separate);
  assert.ok(urls.some((x) => x.url.includes("/slb/v27.01/")));
  assert.ok(urls.some((x) => x.url.endsWith("Aquaculture_2027.1.0.zip")));
  const older = structuredClone(latest);
  older.fishbase.version = "25.04";
  assert.throws(() => updateReasons(installed, older, sources), /downgrade/);
  const plan = await makeUpdatePlan(installed, {
    fetchImpl: upstream.fetchImpl,
  });
  assert.equal(plan.update_needed, false);
  const forced = await makeUpdatePlan(installed, {
    fetchImpl: upstream.fetchImpl,
    force: true,
  });
  assert.equal(forced.update_needed, true);
});
