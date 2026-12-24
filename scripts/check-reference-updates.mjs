#!/usr/bin/env node
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverReferenceVersions,
  referenceSourceURLs,
  sourceFingerprint,
} from "../server/reference-versions.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

export function updateReasons(manifest, latest, sources) {
  const reasons = [];
  const pairs = [
    ["fishbase", manifest.fishbase_version, latest.fishbase.version],
    [
      "sealifebase",
      manifest.sealifebase_version || manifest.fishbase_version,
      latest.sealifebase.version,
    ],
    [
      "capture",
      manifest.capture_version || manifest.fao_version,
      latest.production.capture,
    ],
    [
      "aquaculture",
      manifest.aquaculture_version || manifest.fao_version,
      latest.production.aquaculture,
    ],
    ["asfis", manifest.asfis_version, latest.asfis.version],
  ];
  for (const [key, current, next] of pairs) {
    if (current && current.localeCompare(next, "en", { numeric: true }) > 0)
      throw new Error(
        `${key}: remote catalogue is older than installed data; automatic downgrade refused`,
      );
    if (current !== next)
      reasons.push(`${key}: ${current || "missing"} -> ${next}`);
  }
  for (const source of sources) {
    const prior = manifest.sources?.find((item) => item.file === source.file);
    if (!prior || prior.url !== source.url)
      reasons.push(`${source.file}: source URL changed`);
    else if (source.etag && source.etag !== prior.etag)
      reasons.push(`${source.file}: ETag changed or not recorded`);
    else if (
      source.last_modified &&
      source.last_modified !== prior.last_modified
    )
      reasons.push(`${source.file}: modification time changed or not recorded`);
    else if (!source.etag && !source.last_modified)
      throw new Error(`${source.file}: source fingerprint unavailable`);
  }
  return reasons;
}

export async function makeUpdatePlan(
  manifest,
  { fetchImpl = fetch, force = false } = {},
) {
  const latest = await discoverReferenceVersions(fetchImpl, {
    timeoutMs: 15000,
  });
  if (
    !["fishbase", "sealifebase", "production", "asfis"].every(
      (key) => latest[key].status === "ok",
    )
  )
    throw new Error(
      "Official version catalogue unavailable; retaining the current snapshot",
    );
  const sources = [];
  // 공개 파일의 HEAD만 확인합니다. 변경이 있을 때에만 별도 빌드 단계에서 본문을 받습니다.
  for (const source of referenceSourceURLs(latest)) {
    const response = await fetchImpl(source.url, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new Error(`Source metadata unavailable: ${source.file}`);
    sources.push({ ...source, ...sourceFingerprint(response) });
  }
  const reasons = updateReasons(manifest, latest, sources);
  if (force) reasons.push("manual refresh requested");
  return {
    schema_version: 1,
    checked_at: latest.checked_at,
    update_needed: reasons.length > 0,
    reasons,
    latest,
    sources,
  };
}

async function main() {
  const args = process.argv.slice(2),
    outputIndex = args.indexOf("--output");
  const output = resolve(
    root,
    outputIndex >= 0
      ? args[outputIndex + 1]
      : "local-data/reference-update-plan.json",
  );
  const manifest = JSON.parse(
    await readFile(
      resolve(root, "server/data/reference/manifest.json"),
      "utf8",
    ),
  );
  const plan = await makeUpdatePlan(manifest, {
    force: args.includes("--force"),
  });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(plan, null, 2) + "\n");
  if (process.env.GITHUB_OUTPUT)
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `update_needed=${plan.update_needed}\n`,
    );
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `### Official reference update check\n\nChecked: ${plan.checked_at}\n\nFishBase ${plan.latest.fishbase.version}; SeaLifeBase ${plan.latest.sealifebase.version}; FAO Capture ${plan.latest.production.capture}; Aquaculture ${plan.latest.production.aquaculture}; ASFIS ${plan.latest.asfis.version}.\n\n${plan.update_needed ? plan.reasons.map((reason) => `- ${reason}`).join("\n") : "No source changes detected; no data download or commit needed."}\n`,
    );
  console.log(
    JSON.stringify({
      checked_at: plan.checked_at,
      update_needed: plan.update_needed,
      reasons: plan.reasons,
      versions: {
        fishbase: plan.latest.fishbase.version,
        sealifebase: plan.latest.sealifebase.version,
        capture: plan.latest.production.capture,
        aquaculture: plan.latest.production.aquaculture,
        asfis: plan.latest.asfis.version,
      },
    }),
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
