import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, normalize } from "./evaluate.mjs";

const record = (field, status, value, paper_id = "paper-a") => ({
  paper_id,
  entity_id: "exposure:water",
  field,
  status,
  value,
});
const document = (records) => ({
  schema_version: 1,
  scope: "exhaustive",
  records,
});

test("행 순서에 의존하지 않고 오답은 FP와 FN 모두에 포함한다", () => {
  const gold = document([
    record("temperature", "reported", "20 °C"),
    record("salinity", "reported", "30 ppt"),
    record("ph", "nr", null),
    record("recovery", "na", null),
  ]);
  const predictions = document([
    record("ph", "nr", null),
    record("salinity", "reported", "35 ppt"),
    record("temperature", "reported", " 20   °C\n"),
    record("invented", "reported", "7"),
  ]);
  const result = evaluate(gold, predictions).overall;
  assert.equal(result.tp, 1);
  assert.equal(result.fp, 2);
  assert.equal(result.fn, 1);
  assert.equal(result.precision, 1 / 3);
  assert.equal(result.recall, 1 / 2);
  assert.equal(result.f1, 2 / 5);
  assert.equal(result.absence_status_accuracy, 1 / 2);
  assert.equal(result.missing_predictions, 1);
});

test("둘 다 미보고인 필드가 값 추출 점수를 부풀리지 않는다", () => {
  const data = document([record("ph", "nr", null)]);
  const result = evaluate(data, data).overall;
  assert.equal(result.tp, 0);
  assert.equal(result.f1, null);
  assert.equal(result.exact_reported_accuracy, null);
  assert.equal(result.absence_status_accuracy, 1);
});

test("정답이 있는 필드의 누락과 미보고 값의 발명은 따로 센다", () => {
  const result = evaluate(
    document([record("dose", "reported", "1 mg/L"), record("ph", "nr", null)]),
    document([record("ph", "reported", "7")]),
  );
  assert.equal(result.overall.fn, 1);
  assert.equal(result.overall.fp, 1);
  assert.equal(result.overall.f1, 0);
  assert.equal(result.by_field.dose.recall, 0);
  assert.equal(result.by_field.ph.absence_status_accuracy, 0);
});

test("단위·대소문자·유효숫자를 임의로 같은 값으로 만들지 않는다", () => {
  assert.notEqual(normalize("1 mg/L"), normalize("1000 µg/L"));
  assert.notEqual(normalize("1.0"), normalize("1"));
  assert.notEqual(normalize("mM"), normalize("mm"));
  assert.equal(normalize("  0\n"), "0");
});

test("중복 키와 잘못된 상태, 빈 정답은 조용히 무시하지 않는다", () => {
  const row = record("ph", "nr", null);
  assert.throws(() => evaluate(document([row, row]), document([])), /중복 키/);
  assert.throws(
    () => evaluate(document([row]), document([row, row])),
    /중복 키/,
  );
  assert.throws(
    () => evaluate(document([record("ph", "nr", "")]), document([])),
    /null/,
  );
  assert.throws(
    () => evaluate(document([record("ph", "reported", "NR")]), document([])),
    /status/,
  );
  assert.throws(() => evaluate(document([]), document([])), /최소 한 개/);
  assert.throws(
    () => evaluate({ schema_version: 1, records: [row] }, document([])),
    /exhaustive/,
  );
});

test("필드명이 같아도 논문과 개체가 다르면 별도로 비교한다", () => {
  const gold = document([
    record("dose", "reported", "1 mg/L", "paper-a"),
    record("dose", "reported", "2 mg/L", "paper-b"),
  ]);
  const predictions = document([
    record("dose", "reported", "1 mg/L", "paper-a"),
  ]);
  const result = evaluate(gold, predictions);
  assert.equal(result.by_paper["paper-a"].f1, 1);
  assert.equal(result.by_paper["paper-b"].f1, 0);
  assert.equal(result.by_field.dose.gold_reported, 2);
});
