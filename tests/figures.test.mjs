import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(
  new URL("../figures.js", import.meta.url),
  "utf8",
);
const sandbox = {};
vm.runInNewContext(source, sandbox);
const figures = sandbox.FishFigures;
const plain = (value) => JSON.parse(JSON.stringify(value));
const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
const ops = (...entries) => ({
  fnArray: entries.map((e) => e[0]),
  argsArray: entries.map((e) => e[1] || []),
});
const closeBox = (actual, expected) =>
  expected.forEach((value, i) =>
    assert.ok(
      Math.abs(actual[i] - value) < 0.00001,
      `${actual} != ${expected}`,
    ),
  );
const caption = (label, box) => ({ label, box, text: `${label} Caption` });
const image = (id, box) => ({ id, box });
const structure = (plot, points, statistic = "unknown") => ({
  plot_type: plot,
  panels: [
    {
      id: "A",
      plot_type: plot,
      statistic_type: statistic,
      x_axis: { label: "Time", unit: "h" },
      y_axis: { label: "Expression", unit: "relative", scale: "linear" },
      series: [{ label: "Control", points }],
    },
  ],
});

test("PDF 이미지 행렬과 저장/복원이 페이지 좌표를 정확히 보존한다", () => {
  const result = figures.imageRegionsFromOperators(
    ops(
      ["save"],
      ["transform", [300, 0, 0, 200, 30, 500]],
      ["paintImageXObject", ["first", 1200, 800]],
      ["restore"],
      ["save"],
      ["transform", [150, 0, 0, 100, 50, 100]],
      ["paintImageXObject", ["second", 600, 400]],
      ["restore"],
    ),
    viewport,
  );
  assert.equal(result.images.length, 2);
  closeBox(result.images[0].box, [0.05, 0.125, 0.55, 0.375]);
  closeBox(result.images[1].box, [50 / 600, 0.75, 200 / 600, 0.875]);
});

test("중첩 Form 변환과 반복 이미지 연산자를 지원한다", () => {
  const result = figures.imageRegionsFromOperators(
    ops(
      [
        "paintFormXObjectBegin",
        [
          [1, 0, 0, 1, 10, 20],
          [0, 0, 600, 800],
        ],
      ],
      [
        "paintImageXObjectRepeat",
        ["panel", 120, 80, new Float32Array([20, 600, 200, 600])],
      ],
      ["paintFormXObjectEnd"],
    ),
    viewport,
  );
  assert.equal(result.images.length, 2);
  closeBox(result.images[0].box, [30 / 600, 0.125, 150 / 600, 0.225]);
  closeBox(result.images[1].box, [210 / 600, 0.125, 330 / 600, 0.225]);
});

test("페이지 회전이 있어도 이미지 경계를 왼쪽 위 기준으로 반환한다", () => {
  const rotated = { width: 800, height: 600, transform: [0, 1, 1, 0, 0, 0] };
  const result = figures.imageRegionsFromOperators(
    ops(
      ["transform", [300, 0, 0, 200, 30, 500]],
      ["paintImageXObject", ["rotated", 300, 200]],
    ),
    rotated,
  );
  closeBox(result.images[0].box, [500 / 800, 30 / 600, 700 / 800, 330 / 600]);
});

test("분리된 캡션 번호를 결합하며 두 단의 본문과 합치지 않는다", () => {
  const span = (str, x, baseline, width) => ({
    str,
    width,
    transform: [8, 0, 0, 8, x, baseline],
  });
  const result = figures.captionsFromTextContent(
    {
      items: [
        span("Fig.", 38, 160, 13),
        span("2. PP2A", 54, 160, 32),
        span("effects", 90, 160, 25),
        span("body text", 307, 160, 200),
        span("A sentence mentions Fig. 4.", 38, 130, 180),
      ],
    },
    viewport,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].label, "Fig. 2");
  assert.equal(result[0].text, "Fig. 2. PP2A effects");
  assert.ok(result[0].box[2] < 0.3);
});

test("88번 논문과 같은 옆 캡션·아래 캡션 배치에서 서로 다른 그림을 분리한다", () => {
  // 실제 PDF의 원본 이미지 좌표를 사용한 회귀 사례입니다. 코드에는 이 좌표가 없습니다.
  const vp = {
    width: 595.276,
    height: 793.701,
    transform: [1, 0, 0, -1, 0, 793.701],
  };
  const regions = figures.imageRegionsFromOperators(
    ops(
      ["save"],
      ["transform", [368.591, 0, 0, 374.4, 37.587, 362.665]],
      ["paintImageXObject", ["first", 1536, 1560]],
      ["restore"],
      ["save"],
      ["transform", [240.936, 0, 0, 166.847, 42.69, 175.238]],
      ["paintImageXObject", ["second", 1004, 696]],
      ["restore"],
    ),
    vp,
  );
  const normalized = (box) =>
    box.map((n, i) => n / (i % 2 ? vp.height : vp.width));
  const layout = {
    ...regions,
    captions: [
      caption("Fig. 1", normalized([417.43, 56.38, 557.65, 63.56])),
      caption("Fig. 2", normalized([37.59, 626.26, 288.6, 633.44])),
    ],
  };
  const first = figures.resolveRegion(layout, {
    label: "Figure 1",
    modelBox: [0.05, 0.05, 0.95, 0.9],
  });
  const second = figures.resolveRegion(layout, {
    label: "Fig. 2",
    modelBox: [0.07, 0.61, 0.48, 0.78],
  });
  assert.equal(first.crop_status, "pdf_image_region");
  assert.equal(second.crop_status, "pdf_image_region");
  closeBox(first.box, normalized([37.587, 56.636, 406.178, 431.036]));
  closeBox(second.box, normalized([42.69, 451.616, 283.626, 618.463]));
  assert.ok(
    second.box[1] < 0.61,
    "모델 상자가 자른 그림 위쪽을 원본 경계로 복구해야 한다",
  );
  assert.equal(first.needs_review, true);
});

test("복수 패널 이미지와 불명확한 캡션은 원본 페이지로 보존한다", () => {
  const result = figures.resolveRegion(
    {
      images: [
        image("a", [0.1, 0.1, 0.4, 0.4]),
        image("b", [0.42, 0.1, 0.72, 0.4]),
      ],
      captions: [caption("Fig. 1", [0.1, 0.41, 0.72, 0.43])],
    },
    { label: "Fig. 1", modelBox: [0.1, 0.1, 0.4, 0.4] },
  );
  assert.equal(result.crop_status, "full_page_fallback");
  assert.deepEqual(plain(result.box), [0, 0, 1, 1]);
  assert.equal(
    figures.resolveRegion({ images: [], captions: [] }, { label: "Fig. 1" })
      .needs_review,
    true,
  );
});

test("잘못되거나 뒤집힌 모델 상자를 정상 상자인 것처럼 보정하지 않는다", () => {
  for (const box of [
    [0.8, 0.1, 0.2, 0.5],
    [0, 0, Infinity, 1],
    [-0.1, 0, 1, 1],
    [0, 0, 0, 0],
  ])
    assert.equal(figures.validBox(box), null);
});

test("상자그림 중앙값은 평균과 분리하고 모순된 사분위수는 제외한다", () => {
  const result = figures.normalizeStructure(
    structure(
      "boxplot",
      [
        {
          x: "24h",
          median: 0,
          q1: -1,
          q3: 2,
          mean: 99,
          value: 50,
          sd: 4,
          se: 2,
        },
        { x: "96h", median: 2, q1: 5, q3: 3 },
      ],
      "mean",
    ),
  );
  const [first, second] = result.panels[0].series[0].points;
  assert.equal(result.panels[0].statistic_type, "median");
  assert.equal(first.median, 0);
  assert.equal(first.mean, null);
  assert.equal(first.sd, null);
  assert.equal(first.se, null);
  assert.equal(first.value, null);
  assert.equal(second.median, null);
  assert.equal(second.reading_status, "unreadable");
  assert.equal(result.verification_status, "미검증");
  assert.ok(result.warnings.length >= 2);
});

test("빈 문자열·단위 문자열·범위를 숫자로 만들지 않고 0과 지수표현은 보존한다", () => {
  const result = figures.normalizeStructure(
    structure("bar", [
      { x: "Control", value: "0", mean: "", sd: "5 mg", se: "<2", n: -5 },
      { x: "Treatment", value: "2.5e-3", reading_status: "verified" },
      {
        x: "Unreadable",
        value: null,
        mean: null,
        reading_status: "numerical_estimate",
      },
    ]),
  );
  const points = result.panels[0].series[0].points;
  assert.equal(points[0].value, 0);
  assert.equal(points[0].mean, null);
  assert.equal(points[0].sd, null);
  assert.equal(points[0].se, null);
  assert.equal(points[0].n, null);
  assert.equal(points[1].value, 0.0025);
  assert.equal(points[1].reading_status, "numerical_estimate");
  assert.equal(points[2].reading_status, "unreadable");
});

test("출력은 그림당 100점으로 제한하고 생략 사실을 기록한다", () => {
  const result = figures.normalizeStructure(
    structure(
      "line",
      Array.from({ length: 130 }, (_, i) => ({ x: i, value: i })),
    ),
  );
  assert.equal(result.panels[0].series[0].points.length, 100);
  assert.equal(result.truncated, true);
  assert.ok(result.warnings.some((warning) => warning.includes("100")));
});

test("유의성 기호·비교 대상·축 단위를 보존하고 재정규화해도 감사 정보가 남는다", () => {
  const raw = structure(
    "boxplot",
    Array.from({ length: 101 }, (_, i) => ({
      x: i,
      median: 0.2,
      mean: 3,
      significance_symbol: "##",
      significance: "p < 0.01",
      comparison_reference: "Control at the same time",
    })),
  );
  raw.panels[0].y_axis.unit = "pmol P · min−1 · μg−1 protein";
  const once = figures.normalizeStructure(raw);
  const twice = figures.normalizeStructure(once);
  assert.deepEqual(plain(twice), plain(once));
  const row = figures.readingRows(twice, { label: "Fig. 2", page: 4 })[0];
  assert.equal(row.significance_symbol, "##");
  assert.equal(row.significance, "p < 0.01");
  assert.equal(row.comparison_reference, "Control at the same time");
  assert.equal(row.y_unit, "pmol P · min−1 · μg−1 protein");
  assert.equal(row.mean, null);
  assert.equal(twice.truncated, true);
  assert.ok(twice.warnings.length >= 2);
});

test("내보내기 행은 축·단위·그림 출처·미검증 표시와 중앙값을 보존한다", () => {
  const rows = figures.readingRows(
    structure("boxplot", [
      {
        x: "24",
        median: 1.2,
        q1: 0.8,
        q3: 1.6,
        uncertainty: "tick 간격 기준 ±0.1",
      },
    ]),
    { label: "Fig. 3", page: 5 },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].figure, "Fig. 3");
  assert.equal(rows[0].page, 5);
  assert.equal(rows[0].median, 1.2);
  assert.equal(rows[0].mean, null);
  assert.equal(rows[0].x_unit, "h");
  assert.equal(rows[0].value_source, "graph_estimate");
  assert.equal(rows[0].verification_status, "미검증");
});

test("analyzePage가 PDF.js 공개 API를 통해 그림·캡션 정보를 함께 제공한다", async () => {
  const pdf = {
    async getPage(page) {
      assert.equal(page, 4);
      return {
        getViewport: () => viewport,
        async getOperatorList() {
          return ops(
            ["transform", [300, 0, 0, 200, 30, 500]],
            ["paintImageXObject", ["figure", 300, 200]],
          );
        },
        async getTextContent() {
          return {
            items: [
              {
                str: "Fig. 1. Caption",
                width: 150,
                transform: [8, 0, 0, 8, 30, 490],
              },
            ],
          };
        },
      };
    },
  };
  const layout = await figures.analyzePage(pdf, 4, {});
  assert.equal(layout.page, 4);
  assert.equal(layout.images.length, 1);
  assert.equal(layout.captions[0].label, "Fig. 1");
  assert.equal(
    figures.resolveRegion(layout, { label: "Fig. 1" }).crop_status,
    "pdf_image_region",
  );
});
