/**
 * 사람이 확정한 필드 정답과 추출값을 비교합니다.
 * 의미 유사도, 수치 환산, 모델을 이용한 채점은 수행하지 않습니다.
 * entity_id는 두 파일 사이에 사람이 대조한 동일한 대상을 가리켜야 합니다.
 */
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const STATUSES = new Set(["reported", "nr", "na", "unreadable"]);

// NFC와 공백만 정리합니다. 단위, 대소문자, 부호, 유효숫자는 유지합니다.
export function normalize(value) {
  return String(value).normalize("NFC").replace(/\s+/gu, " ").trim();
}

function recordKey(record) {
  return JSON.stringify([record.paper_id, record.entity_id, record.field]);
}

function validate(document, role) {
  if (document?.schema_version !== 1 || !Array.isArray(document.records)) {
    throw new Error(`${role}: schema_version: 1과 records 배열이 필요합니다.`);
  }
  if (role === "gold" && document.scope !== "exhaustive") {
    throw new Error(
      "gold: 평가 범위의 정답이 완성되었음을 scope: exhaustive로 명시하세요.",
    );
  }
  const records = new Map();
  for (const [index, record] of document.records.entries()) {
    const at = `${role}.records[${index}]`;
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(`${at}: 레코드는 객체여야 합니다.`);
    }
    for (const field of ["paper_id", "entity_id", "field"]) {
      if (typeof record[field] !== "string" || !record[field].trim()) {
        throw new Error(`${at}.${field}: 비어 있지 않은 문자열이 필요합니다.`);
      }
    }
    if (!STATUSES.has(record.status)) {
      throw new Error(
        `${at}.status: reported, nr, na, unreadable 중 하나를 쓰세요.`,
      );
    }
    if (record.status === "reported") {
      if (
        !["string", "number", "boolean"].includes(typeof record.value) ||
        (typeof record.value === "number" && !Number.isFinite(record.value)) ||
        !normalize(record.value)
      ) {
        throw new Error(
          `${at}.value: reported에는 비어 있지 않은 단일 값이 필요합니다.`,
        );
      }
      if (["NR", "NA"].includes(normalize(record.value))) {
        throw new Error(`${at}: NR/NA는 value가 아니라 status로 표시하세요.`);
      }
    } else if (record.value !== null) {
      throw new Error(
        `${at}.value: ${record.status}의 값은 null이어야 합니다.`,
      );
    }
    const key = recordKey(record);
    if (records.has(key)) {
      throw new Error(
        `${at}: 중복 키 ${key}. 행 순서로 중복을 구분할 수 없습니다.`,
      );
    }
    records.set(key, record);
  }
  return records;
}

function emptyCounts() {
  return {
    gold_fields: 0,
    gold_reported: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    missing_predictions: 0,
    extra_predictions: 0,
    matched_status: 0,
    absent_gold: 0,
    matched_absence: 0,
  };
}

function scores(counts) {
  const divide = (a, b) => (b ? a / b : null);
  return {
    ...counts,
    precision: divide(counts.tp, counts.tp + counts.fp),
    recall: divide(counts.tp, counts.tp + counts.fn),
    f1: divide(2 * counts.tp, 2 * counts.tp + counts.fp + counts.fn),
    // 둘 다 빈 값인 경우는 실제 값 추출 정확도에 포함하지 않습니다.
    exact_reported_accuracy: divide(counts.tp, counts.gold_reported),
    status_accuracy: divide(counts.matched_status, counts.gold_fields),
    absence_status_accuracy: divide(counts.matched_absence, counts.absent_gold),
  };
}

export function evaluate(goldDocument, predictionDocument) {
  const gold = validate(goldDocument, "gold");
  const predictions = validate(predictionDocument, "prediction");
  if (!gold.size) throw new Error("gold: 최소 한 개의 정답 필드가 필요합니다.");
  const total = emptyCounts();
  const byPaper = new Map();
  const byField = new Map();
  const details = [];

  // 정답과 추가 추출 필드의 합집합을 순회하여 누락을 숨기지 않습니다.
  for (const key of new Set([...gold.keys(), ...predictions.keys()])) {
    const reference = gold.get(key);
    const prediction = predictions.get(key);
    const identity = reference || prediction;
    const counts = emptyCounts();
    let outcome;

    if (!reference) {
      counts.extra_predictions = 1;
      if (prediction.status === "reported") counts.fp = 1;
      outcome = "extra_prediction";
    } else {
      counts.gold_fields = 1;
      counts.gold_reported = Number(reference.status === "reported");
      counts.absent_gold = Number(reference.status !== "reported");
      counts.missing_predictions = Number(!prediction);
      counts.matched_status = Number(reference.status === prediction?.status);
      if (reference.status === "reported") {
        const exact =
          prediction?.status === "reported" &&
          normalize(reference.value) === normalize(prediction.value);
        if (exact) {
          counts.tp = 1;
          outcome = "exact_value";
        } else {
          counts.fn = 1;
          counts.fp = Number(prediction?.status === "reported");
          outcome = !prediction
            ? "missing_prediction"
            : "wrong_or_missing_value";
        }
      } else {
        counts.fp = Number(prediction?.status === "reported");
        counts.matched_absence = counts.matched_status;
        outcome = !prediction
          ? "missing_prediction"
          : counts.matched_absence
            ? "correct_absence_status"
            : "wrong_absence_status";
      }
    }

    if (!byPaper.has(identity.paper_id))
      byPaper.set(identity.paper_id, emptyCounts());
    if (!byField.has(identity.field))
      byField.set(identity.field, emptyCounts());
    for (const bucket of [
      total,
      byPaper.get(identity.paper_id),
      byField.get(identity.field),
    ]) {
      for (const [name, amount] of Object.entries(counts))
        bucket[name] += amount;
    }
    details.push({
      paper_id: identity.paper_id,
      entity_id: identity.entity_id,
      field: identity.field,
      outcome,
      gold: reference
        ? { status: reference.status, value: reference.value }
        : null,
      prediction: prediction
        ? { status: prediction.status, value: prediction.value }
        : null,
    });
  }

  return {
    schema_version: 1,
    metric: "normalized_exact_field_match",
    normalization:
      "Unicode NFC; trim and collapse whitespace; case and units preserved",
    notes: [
      "의미 동등성, 인용 근거의 진위, 단위 환산은 별도 검토해야 합니다.",
      "둘 다 미보고여도 TP에 포함하지 않습니다. NR/NA/판독불가는 별도 지표입니다.",
      "분모가 0인 지표는 null입니다. 정답 범위는 완전하게 주석되어 있어야 합니다.",
    ],
    overall: scores(total),
    by_paper: Object.fromEntries(
      [...byPaper].map(([name, counts]) => [name, scores(counts)]),
    ),
    by_field: Object.fromEntries(
      [...byField].map(([name, counts]) => [name, scores(counts)]),
    ),
    details,
  };
}

async function main() {
  const [goldPath, predictionPath, outputPath, ...extra] =
    process.argv.slice(2);
  if (!goldPath || !predictionPath || extra.length) {
    throw new Error(
      "사용법: node evaluation/evaluate.mjs gold.json prediction.json [report.json]",
    );
  }
  const [gold, predictions] = await Promise.all([
    readFile(goldPath, "utf8").then(JSON.parse),
    readFile(predictionPath, "utf8").then(JSON.parse),
  ]);
  const report = JSON.stringify(evaluate(gold, predictions), null, 2) + "\n";
  if (outputPath) {
    // 주석 파일을 실수로 덮어쓰지 않도록 새 파일만 만듭니다.
    await writeFile(outputPath, report, { flag: "wx" });
    process.stdout.write(`평가 결과 저장: ${outputPath}\n`);
  } else process.stdout.write(report);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
