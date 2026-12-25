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

const vectorRect = (x, y, w, h) => [
  ["constructPath", [["rectangle"], [x, y, w, h]]],
  ["fill"],
];
const textItem = (str, x, y, width, transform = [8, 0, 0, 8, x, y]) => ({
  str,
  width,
  transform,
});
async function graphicsLayout(operators, items, vp = viewport) {
  return figures.analyzePage(
    {
      getPage: async () => ({
        getViewport: () => vp,
        getOperatorList: async () => operators,
        getTextContent: async () => ({ items }),
      }),
    },
    1,
    {},
  );
}

test("벡터 다중 패널은 본문 Fig. 인용을 구분하고 하단 축 제목까지 함께 보존한다", async () => {
  const layout = await graphicsLayout(
    ops(
      ...vectorRect(110, 250, 170, 130),
      ...vectorRect(330, 250, 170, 130),
      ...vectorRect(110, 80, 170, 130),
      ...vectorRect(330, 80, 170, 130),
    ),
    [
      textItem(
        "Fig. 2. A body sentence refers to the next figure.",
        40,
        440,
        250,
      ),
      textItem("Weeks", 175, 70, 28),
      textItem("Weeks", 395, 70, 28),
      textItem("Response", 100, 120, 46, [0, 8, -8, 0, 100, 120]),
      textItem("Fig. 2. Four panels of measured endpoints.", 40, 55, 510),
    ],
  );
  assert.equal(layout.captions.length, 2);
  const result = figures.resolveRegion(layout, {
    label: "Fig. 2",
    modelBox: [0.5, 0.7, 0.9, 0.9],
  });
  assert.equal(result.crop_status, "pdf_graphics_region");
  assert.equal(result.region_method, "graphics_band_caption");
  assert.equal(result.geometry_evidence.painted_marks, 4);
  assert.ok(result.box[0] < 100 / 600, "회전된 세로축 제목을 포함해야 한다");
  assert.ok(result.box[1] < (800 - 380) / 800, "위 패널을 포함해야 한다");
  assert.ok(result.box[2] > 500 / 600, "오른쪽 패널을 포함해야 한다");
  assert.ok(result.box[3] > 732 / 800, "아래 Weeks 제목을 포함해야 한다");
  assert.ok(result.box[3] < 738 / 800, "그림 캡션은 포함하지 않는다");
  assert.equal(result.needs_review, true);
});

test("별도 이미지로 구성된 패널도 공개 그리기 경계가 모두 있으면 합쳐 보존한다", async () => {
  const layout = await graphicsLayout(
    ops(
      ["save"],
      ["transform", [180, 0, 0, 160, 80, 300]],
      ["paintImageXObject", ["left", 600, 500]],
      ["restore"],
      ["save"],
      ["transform", [180, 0, 0, 160, 300, 300]],
      ["paintImageXObject", ["right", 600, 500]],
      ["restore"],
    ),
    [textItem("Fig. 1. Paired panels", 70, 280, 460)],
  );
  const result = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(result.crop_status, "pdf_graphics_region");
  assert.equal(result.geometry_evidence.painted_marks, 2);
  assert.equal(result.geometry_evidence.vector_marks, 0);
  assert.ok(result.box[0] < 80 / 600 && result.box[2] > 480 / 600);
});

test("벡터 경로는 변환·클립·곡선 제어점을 보존하고 그리지 않은 클립 상자는 제외한다", () => {
  const result = figures.graphicsFromOperators(
    ops(
      ["save"],
      ["transform", [1, 0, 0, 1, 20, 30]],
      ["constructPath", [["rectangle"], [0, 0, 200, 200]]],
      ["clip"],
      ["endPath"],
      ...vectorRect(-100, -100, 500, 500),
      ["restore"],
      [
        "constructPath",
        [
          ["moveTo", "curveTo"],
          [300, 100, 280, 250, 450, 240, 420, 110],
        ],
      ],
      ["fill"],
    ),
    viewport,
  );
  assert.equal(result.complete, true);
  assert.equal(result.marks.length, 2);
  closeBox(result.marks[0].box, [20 / 600, 570 / 800, 220 / 600, 770 / 800]);
  closeBox(result.marks[1].box, [280 / 600, 550 / 800, 450 / 600, 700 / 800]);
});

test("다른 그림 캡션/본문이 패널 사이에 있으면 합치지 않고 불명확한 중복 캡션은 보존한다", async () => {
  const layout = await graphicsLayout(
    ops(...vectorRect(100, 450, 400, 100), ...vectorRect(100, 250, 400, 100)),
    [
      textItem("Fig. 1. First complete figure", 80, 430, 460),
      textItem("Fig. 2. Second complete figure", 80, 230, 460),
    ],
  );
  const second = figures.resolveRegion(layout, { label: "Fig. 2" });
  assert.equal(second.crop_status, "pdf_graphics_region");
  assert.equal(second.geometry_evidence.painted_marks, 1);
  assert.ok(second.box[1] > 0.5, "앞 그림까지 합치면 안 된다");
  const duplicate = structuredClone(plain(layout));
  duplicate.captions[0].label = "Fig. 2";
  assert.equal(
    figures.resolveRegion(duplicate, { label: "Fig. 2" }).crop_status,
    "full_page_fallback",
  );
});

// 원문 그림/수치 대신 단순 도형으로, 캡션까지 감싼 출판사 테두리를 재현합니다.
const vectorMark = (box) => ({ kind: "vector", box });
const frameEdges = ([x0, y0, x1, y1]) => [
  vectorMark([x0, y0, x0 + 0.001, y1]),
  vectorMark([x1 - 0.001, y0, x1, y1]),
  vectorMark([x0, y0, x1, y0 + 0.001]),
  vectorMark([x0, y1 - 0.001, x1, y1]),
];
function framedFigures() {
  const panels = [
    [0.2, 0.13, 0.45, 0.24],
    [0.52, 0.13, 0.8, 0.24],
    [0.2, 0.29, 0.45, 0.4],
    [0.52, 0.29, 0.8, 0.4],
    [0.15, 0.75, 0.3, 0.86],
    [0.4, 0.75, 0.55, 0.86],
    [0.65, 0.75, 0.85, 0.86],
    [0.16, 0.77, 0.18, 0.85],
  ].map(vectorMark);
  return {
    width: 600,
    height: 800,
    images: [],
    graphics: {
      complete: true,
      marks: [
        ...frameEdges([0.08, 0.1, 0.92, 0.5]),
        ...panels,
        ...frameEdges([0.08, 0.72, 0.92, 0.94]),
      ],
    },
    captions: [
      caption("Fig. 1", [0.11, 0.45, 0.88, 0.47]),
      caption("Fig. 2", [0.11, 0.9, 0.88, 0.92]),
    ],
    text_boxes: [
      { text: "Response unit", box: [0.16, 0.16, 0.18, 0.34] },
      { text: "Months", box: [0.3, 0.415, 0.38, 0.432] },
      { text: "Lower response unit", box: [0.105, 0.77, 0.125, 0.85] },
      { text: "Months", box: [0.7, 0.872, 0.78, 0.887] },
    ],
    text_lines: [
      {
        text: "This body paragraph separates the two complete figures and is not part of either plot.",
        box: [0.1, 0.55, 0.9, 0.65],
      },
    ],
  };
}

test("캡션을 감싼 닫힌 테두리는 제외하고 같은 페이지의 위·아래 다중 패널을 분리한다", () => {
  const layout = framedFigures();
  const before = plain(layout);
  const first = figures.resolveRegion(layout, { label: "Fig. 1" });
  const second = figures.resolveRegion(layout, { label: "Fig. 2" });
  for (const result of [first, second]) {
    assert.equal(result.crop_status, "pdf_graphics_region");
    assert.equal(result.geometry_evidence.excluded_frame_marks, 4);
    assert.equal(result.geometry_evidence.painted_marks, 4);
  }
  assert.ok(first.box[0] < 0.16 && first.box[2] > 0.8);
  assert.ok(first.box[1] < 0.13 && first.box[3] > 0.432 && first.box[3] < 0.45);
  assert.ok(second.box[0] < 0.105 && second.box[2] > 0.85);
  assert.ok(
    second.box[1] > 0.72 && second.box[3] > 0.887 && second.box[3] < 0.9,
  );
  assert.ok(first.box[3] < second.box[1], "두 그림/중간 본문을 합치지 않는다");
  assert.deepEqual(plain(layout), before, "PDF 분석 원본을 수정하지 않는다");
});

test("닫히지 않은 선은 장식 테두리로 간주하지 않고 모호한 원본을 보존한다", () => {
  const layout = framedFigures();
  layout.graphics.marks.splice(3, 1); // 위 그림 테두리의 아래 선이 없음
  assert.equal(
    figures.resolveRegion(layout, { label: "Fig. 1" }).crop_status,
    "full_page_fallback",
  );
});

test("별도 경로인 둥근 모서리까지 연결될 때만 캡션 테두리 전체를 제외한다", () => {
  const layout = framedFigures();
  const rounded = [
    [0.08, 0.105, 0.081, 0.495],
    [0.919, 0.105, 0.92, 0.495],
    [0.085, 0.1, 0.915, 0.101],
    [0.085, 0.499, 0.915, 0.5],
    [0.08, 0.1, 0.085, 0.105],
    [0.915, 0.1, 0.92, 0.105],
    [0.08, 0.495, 0.085, 0.5],
    [0.915, 0.495, 0.92, 0.5],
  ].map(vectorMark);
  layout.graphics.marks.splice(0, 4, ...rounded);
  const result = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(result.crop_status, "pdf_graphics_region");
  assert.equal(result.geometry_evidence.excluded_frame_marks, 8);
  assert.equal(result.geometry_evidence.painted_marks, 4);
  assert.ok(
    result.box[3] < 0.45,
    "둥근 아래 모서리가 캡션까지 영역을 늘리지 않는다",
  );
});

test("캡션을 둘러싸지 않은 범례/축 사각형은 장식으로 삭제하지 않는다", () => {
  const layout = framedFigures();
  layout.graphics.marks = [
    ...layout.graphics.marks.slice(4, 8),
    ...frameEdges([0.55, 0.15, 0.78, 0.22]),
  ];
  layout.captions = [layout.captions[0]];
  const result = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(result.crop_status, "pdf_graphics_region");
  assert.equal(result.geometry_evidence.excluded_frame_marks, 0);
  assert.equal(result.geometry_evidence.painted_marks, 8);
});

test("테두리 안에 여러 본문 줄이 섞이면 그림만이라고 확정하지 않는다", () => {
  const layout = framedFigures();
  const prose =
    "Long prose in a boxed section must not be silently included as graph text or a legend.";
  layout.text_lines.push(
    { text: prose, box: [0.12, 0.15, 0.88, 0.17] },
    { text: prose, box: [0.12, 0.18, 0.88, 0.2] },
  );
  assert.equal(
    figures.resolveRegion(layout, { label: "Fig. 1" }).crop_status,
    "full_page_fallback",
  );
});

test("전체 경계를 추적하지 못하는 음영/이미지 묶음은 모델 상자가 있어도 원본으로 보존한다", async () => {
  const layout = await graphicsLayout(
    ops(...vectorRect(100, 250, 400, 200), ["shadingFill", ["unresolved"]]),
    [textItem("Fig. 1. Caption", 80, 230, 460)],
  );
  assert.equal(layout.graphics.complete, false);
  assert.ok(layout.graphics.warnings.length);
  assert.equal(
    figures.resolveRegion(layout, {
      label: "Fig. 1",
      modelBox: [0.1, 0.4, 0.9, 0.7],
    }).crop_status,
    "full_page_fallback",
  );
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

test("축 제목 자체가 명시적 시간 단위일 때만 빈 단위를 채우고 출처를 보존한다", () => {
  for (const label of [
    "Weeks",
    "Days",
    "HOURS",
    "Week",
    "seconds",
    "Minute",
    "Months",
    "Years",
  ]) {
    const raw = structure("bar", [{ x: "2", value: 0, se: 0.2 }]);
    raw.panels[0].x_axis = {
      label,
      unit: "",
      scale: "categorical",
      ticks: ["2", "4"],
    };
    const original = JSON.stringify(raw);
    const once = figures.normalizeStructure(raw),
      twice = figures.normalizeStructure(once);
    assert.equal(once.panels[0].x_axis.unit, label);
    assert.equal(once.panels[0].x_axis.unit_source, "axis_label");
    assert.deepEqual(
      plain(twice),
      plain(once),
      "재정규화할 때도 관측 출처가 남아야 한다",
    );
    assert.equal(once.panels[0].series[0].points[0].value, 0);
    assert.equal(once.panels[0].series[0].points[0].se, 0.2);
    assert.equal(once.panels[0].series[0].points[0].x, "2");
    assert.equal(
      figures.readingRows(once, { label: "Fig. 1" })[0].x_unit,
      label,
    );
    assert.equal(
      JSON.stringify(raw),
      original,
      "원본 모델 응답은 수정하지 않는다",
    );
  }
});

test("불명확한 시간 라벨이나 기존 단위와의 충돌은 추정·변환하지 않는다", () => {
  for (const label of [
    "Time",
    "Time (weeks)",
    "Exposure duration",
    "Weeks / days",
    "Week 2",
    "w",
    "h",
    "S",
    "minutes per day",
    "",
  ]) {
    const raw = structure("bar", [{ x: 2, value: 12 }]);
    raw.panels[0].x_axis = { label, unit: "" };
    const result = figures.normalizeStructure(raw);
    assert.equal(result.panels[0].x_axis.unit, "");
    assert.equal(result.panels[0].x_axis.unit_source, undefined);
  }
  for (const unit of ["h", "NR", "NA", "days"]) {
    const raw = structure("bar", [{ x: 2, value: 12 }]);
    raw.panels[0].x_axis = {
      label: "Weeks",
      unit,
      unit_source: "paper_caption",
    };
    const result = figures.normalizeStructure(raw);
    assert.equal(result.panels[0].x_axis.unit, unit);
    assert.equal(result.panels[0].x_axis.unit_source, "paper_caption");
    assert.equal(result.panels[0].series[0].points[0].x, 2);
    assert.equal(result.panels[0].series[0].points[0].value, 12);
  }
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

test("독립 이미지 바깥 PDF 텍스트로 그려진 축 제목도 같은 그림에 보존한다", async () => {
  const layout = await graphicsLayout(
    ops(
      ["save"],
      ["transform", [400, 0, 0, 200, 100, 250]],
      ["paintImageXObject", ["plot", 800, 400]],
      ["restore"],
    ),
    [
      textItem("Value", 95, 300, 40, [0, 8, -8, 0, 95, 300]),
      textItem("Weeks", 275, 245, 28),
      textItem("Fig. 1. Caption for the raster plot", 90, 220, 440),
    ],
  );
  const region = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(region.crop_status, "pdf_graphics_region");
  assert.equal(region.geometry_evidence.painted_marks, 1);
  assert.ok(region.geometry_evidence.text_outside_graphics >= 2);
  assert.ok(region.box[0] < 95 / 600, "이미지 왼쪽 축 제목이 포함돼야 한다");
  assert.ok(
    region.box[3] > (800 - 245) / 800,
    "이미지 아래의 시간 축 제목이 포함돼야 한다",
  );
  assert.ok(
    region.box[3] < (800 - 220 - 8) / 800,
    "캡션 본문은 포함하지 않는다",
  );
});

// 저작권 원문을 포함하지 않는 합성 배치입니다. 별도 이미지에는 막대만 있고
// 눈금, 회전된 여러 줄 축 제목, 처리군 이름은 PDF 텍스트 객체에 있습니다.
const splitAxisLayout = () => ({
  width: 600,
  height: 800,
  images: [image("bars", [0.2, 0.2, 0.6, 0.35])],
  captions: [caption("Fig. 1", [0.12, 0.405, 0.7, 0.42])],
  text_lines: [],
  text_boxes: [
    { text: "20", box: [0.179, 0.196, 0.192, 0.206] },
    { text: "10", box: [0.179, 0.266, 0.192, 0.276] },
    { text: "0", box: [0.184, 0.344, 0.192, 0.354] },
    { text: "rate", box: [0.16, 0.23, 0.17, 0.32] },
    { text: "per mass", box: [0.14, 0.22, 0.15, 0.33] },
    { text: "Activity", box: [0.125, 0.23, 0.135, 0.32] },
    { text: "Group A", box: [0.24, 0.356, 0.3, 0.366] },
    { text: "Group B", box: [0.46, 0.356, 0.52, 0.366] },
    { text: "Treatment", box: [0.35, 0.375, 0.45, 0.386] },
    { text: "Fig. 1 Caption", box: [0.12, 0.405, 0.7, 0.42] },
    { text: "Body text", box: [0.72, 0.3, 0.95, 0.31] },
  ],
});

test("벡터 경계가 불명확해도 인접한 여러 줄 축·눈금·처리군 텍스트를 이미지와 보존한다", () => {
  const layout = splitAxisLayout();
  const original = JSON.stringify(layout);
  const region = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(region.region_method, "embedded_image_text_caption");
  assert.equal(region.crop_status, "pdf_graphics_region");
  assert.equal(region.geometry_evidence.text_outside_graphics, 9);
  assert.ok(region.box[0] < 0.125, "가장 바깥쪽 회전 축 제목을 보존한다");
  assert.ok(region.box[1] < 0.196, "최상단 y 눈금을 보존한다");
  assert.ok(region.box[3] > 0.386, "처리군 이름과 아래 축 제목을 보존한다");
  assert.ok(region.box[3] < 0.405, "캡션은 포함하지 않는다");
  assert.ok(region.box[2] < 0.72, "옆 단의 본문을 포함하지 않는다");
  assert.equal(JSON.stringify(layout), original);
});

test("확장 영역에 본문이나 다른 이미지가 섞이면 잘라서 확정하지 않고 이유와 원본을 보존한다", () => {
  for (const contamination of ["body", "image"]) {
    const layout = splitAxisLayout();
    if (contamination === "body") {
      const paragraph = {
        text: "This synthetic paragraph is ordinary body prose and must not become a graph axis or legend.",
        box: [0.3, 0.37, 0.57, 0.38],
      };
      layout.text_boxes.push(paragraph);
      layout.text_lines.push(paragraph);
    } else {
      layout.images.push(image("other", [0.145, 0.19, 0.17, 0.22]));
    }
    const region = figures.resolveRegion(layout, { label: "Fig. 1" });
    assert.equal(region.crop_status, "full_page_fallback", contamination);
    assert.deepEqual(plain(region.box), [0, 0, 1, 1]);
    assert.match(region.reason, /이미지 바깥의 축 눈금/);
    assert.equal(region.needs_review, true);
  }
});

test("외부 y 눈금이 없으면 짧은 주변 텍스트만으로 이미지 경계를 넓히지 않는다", () => {
  const layout = splitAxisLayout();
  layout.text_boxes = layout.text_boxes.filter(
    (item) => !/^\d+$/.test(item.text),
  );
  const region = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(region.crop_status, "pdf_image_region");
  assert.deepEqual(plain(region.box), layout.images[0].box);
});

test("서로 떨어진 외부 눈금을 모두 포함할 수 없으면 일부만 잘라내지 않는다", () => {
  const layout = splitAxisLayout();
  layout.text_boxes = layout.text_boxes.filter(
    (item) => !["rate", "per mass", "Activity"].includes(item.text),
  );
  layout.text_boxes.push({ text: "30", box: [0.122, 0.21, 0.132, 0.22] });
  const region = figures.resolveRegion(layout, { label: "Fig. 1" });
  assert.equal(region.crop_status, "full_page_fallback");
  assert.match(region.reason, /전체 경계를 확인하지 못해/);
});

test("오차막대의 절대 끝점과 SE 길이는 구분하고 원문 정의를 내보낸다", () => {
  const raw = structure("bar", [
    { x: "2", value: 1.37, se: 0.11, error_bar_high: 1.51 },
  ]);
  Object.assign(raw.panels[0], {
    error_bar_type: "se",
    error_bar_evidence: "Vertical bars represent standard errors.",
  });
  const original = JSON.stringify(raw);
  const normalized = figures.normalizeStructure(raw, {
    caption: "Panel caption.",
  });
  const row = figures.readingRows(normalized)[0];
  assert.equal(row.value, 1.37);
  assert.equal(row.se, 0.11, "끝점으로 SE를 임의 교정하지 않는다");
  assert.equal(row.error_bar_high, 1.51);
  assert.equal(
    row.error_bar_low,
    null,
    "보이지 않는 아래쪽 끝점을 대칭으로 복원하지 않는다",
  );
  assert.equal(row.error_bar_type, "se");
  assert.equal(row.error_bar_evidence, raw.panels[0].error_bar_evidence);
  assert.equal(row.source_caption, "Panel caption.");
  assert.equal(row.value_source, "graph_estimate");
  assert.equal(row.verification_status, "미검증");
  assert.equal(JSON.stringify(raw), original);
  assert.deepEqual(
    plain(figures.normalizeStructure(normalized)),
    plain(normalized),
  );
});

test("SD/SE와 n의 정의가 없는 기존 수치는 유지하고 검토 근거 부족을 표시한다", () => {
  const raw = structure("bar", [{ x: "Control", value: 2, se: 0.3, n: 4 }]);
  const row = figures.readingRows(raw)[0];
  assert.equal(row.value, 2);
  assert.equal(row.se, 0.3);
  assert.equal(row.sd, null);
  assert.equal(row.n, 4);
  assert.match(row.reading_warnings, /오차막대 유형/);
  assert.match(row.reading_warnings, /원문 인용/);
  assert.match(row.reading_warnings, /표본 수 n/);
  assert.match(row.uncertainty, /SD\/SE/);
});

test("오차막대 유형·방향 충돌을 알리고 SD/SE를 서로 환산하지 않는다", () => {
  const raw = structure(
    "bar",
    [
      {
        x: "Control",
        mean: 5,
        sd: 2,
        se: 1,
        error_bar_low: 6,
        error_bar_high: 8,
      },
    ],
    "mean",
  );
  Object.assign(raw.panels[0], {
    statistic_evidence: "Bars show means.",
    error_bar_type: "se",
    error_bar_evidence: "Whiskers represent SE.",
  });
  const normalized = figures.normalizeStructure(raw);
  const point = normalized.panels[0].series[0].points[0];
  assert.equal(point.sd, 2);
  assert.equal(point.se, 1);
  assert.equal(point.error_bar_low, 6);
  assert.ok(
    point.reading_warnings.some((warning) => warning.includes("반대 방향")),
  );
  assert.ok(
    point.reading_warnings.some((warning) => warning.includes("SD와 SE")),
  );
  assert.ok(
    point.reading_warnings.some((warning) =>
      warning.includes("유형이 다릅니다"),
    ),
  );
  assert.equal(normalized.verification_status, "미검증");
});

test("뒤집힌 끝점·잘못된 n·단위 포함 숫자는 제외하되 원값 감사 기록을 보존한다", () => {
  const raw = structure("bar", [
    {
      x: "Control",
      value: "5 mg/L",
      se: -2,
      n: 2.5,
      error_bar_low: 9,
      error_bar_high: 8,
    },
  ]);
  const original = JSON.stringify(raw);
  const once = figures.normalizeStructure(raw),
    twice = figures.normalizeStructure(once);
  const point = once.panels[0].series[0].points[0];
  for (const field of ["value", "se", "n", "error_bar_low", "error_bar_high"])
    assert.equal(point[field], null);
  assert.deepEqual(plain(point.excluded_values), {
    value: "5 mg/L",
    se: -2,
    n: 2.5,
    error_bar_low: 9,
    error_bar_high: 8,
  });
  assert.deepEqual(plain(once), plain(twice));
  assert.equal(JSON.stringify(raw), original);
  const audit = JSON.parse(figures.readingRows(once)[0].excluded_values);
  assert.equal(audit.value, "5 mg/L");
  assert.equal(audit.n, 2.5);
});

test("대수축의 비양수·축 절단을 표시하며 변환된 선형 축 값은 역변환하지 않는다", () => {
  const raw = structure("line", [
    { x: 0, value: 0 },
    { x: 1, value: 10 },
  ]);
  raw.panels[0].x_axis = {
    label: "Dose",
    unit: "mg/L",
    scale: "log",
    log_base: 10,
    ticks: [1, 10, 100],
  };
  raw.panels[0].y_axis = {
    label: "Response",
    scale: "log",
    axis_break: "present",
    ticks: [1, 10, 100],
  };
  const normalized = figures.normalizeStructure(raw);
  const rows = figures.readingRows(normalized);
  assert.equal(rows[0].value, 0, "0을 임의의 양수나 결측으로 바꾸지 않는다");
  assert.match(rows[0].reading_warnings, /대수 세로축/);
  assert.match(rows[0].reading_warnings, /대수 가로축/);
  assert.match(rows[1].reading_warnings, /축 절단/);
  assert.equal(
    normalized.panels[0].y_axis.log_base,
    null,
    "밑을 추정하지 않는다",
  );
  assert.equal(JSON.parse(rows[0].axis_audit).x.log_base, 10);
  const transformed = structure("line", [{ x: 1, value: -2 }]);
  transformed.panels[0].y_axis = {
    label: "log10(expression)",
    scale: "linear",
    ticks: [-3, -2, -1],
  };
  const linear = figures.readingRows(transformed)[0];
  assert.equal(linear.value, -2);
  assert.equal(linear.y_scale, "linear");
  assert.doesNotMatch(linear.reading_warnings, /대수 세로축/);
});

test("모델이 mean을 채워도 통계량 정의가 다르면 확인 경고와 함께 원값을 유지한다", () => {
  const raw = structure("bar", [{ x: "Control", mean: 12 }], "unknown");
  const row = figures.readingRows(raw)[0];
  assert.equal(row.mean, 12);
  assert.equal(row.statistic_type, "unknown");
  assert.match(row.reading_warnings, /중심 통계량이 다릅니다/);
  assert.match(row.reading_warnings, /평균 정의/);
});

test("막대가 판독 불가인 가짜 0은 원값을 남기고 제외하며 보이는 0·인쇄된 0은 보존한다", () => {
  const raw = structure("bar", [
    {
      x: "not visible",
      value: 0,
      observations: {
        value: { status: "unreadable", evidence: "no discernible bar" },
      },
    },
    {
      x: "visible zero",
      value: 0,
      observations: {
        value: { status: "visible", evidence: "marker on zero tick" },
      },
    },
    {
      x: "printed zero",
      value: 0,
      observations: {
        value: { status: "printed", evidence: "0 printed beside the category" },
      },
    },
    { x: "legacy zero", value: 0 },
  ]);
  const original = JSON.stringify(raw),
    normalized = figures.normalizeStructure(raw);
  const rows = figures.readingRows(normalized);
  assert.equal(rows[0].value, null);
  assert.equal(rows[0].reading_status, "unreadable");
  assert.equal(JSON.parse(rows[0].excluded_values).value, 0);
  assert.match(rows[0].reading_warnings, /unreadable/);
  assert.deepEqual(plain(rows.slice(1).map((r) => r.value)), [0, 0, 0]);
  assert.match(rows[3].reading_warnings, /관측 여부·근거가 미확인/);
  assert.equal(JSON.parse(rows[3].observations).value.source, "legacy");
  assert.deepEqual(
    plain(figures.normalizeStructure(normalized)),
    plain(normalized),
  );
  assert.equal(JSON.stringify(raw), original);
});

test("공통 한쪽 캡 근거를 상속하고 숨은 하단 숫자만 제외하며 점별 예외 출처를 보존한다", () => {
  const raw = structure(
    "bar",
    [
      { x: "A", mean: 10, error_bar_low: 9, error_bar_high: 11 },
      {
        x: "B",
        mean: 12,
        error_bar_high: 13,
        observations: {
          error_bar_high: {
            status: "unreadable",
            evidence: "cap overlaps significance letter",
          },
        },
      },
    ],
    "mean",
  );
  Object.assign(raw.panels[0], {
    statistic_evidence: "means",
    error_bar_type: "sd",
    error_bar_axis: "y",
    error_bar_evidence: "bars show SD",
    observation_defaults: {
      mean: { status: "visible", evidence: "bar top" },
      error_bar_low: { status: "hidden", evidence: "inside solid bar" },
      error_bar_high: { status: "visible", evidence: "upper cap" },
    },
  });
  const original = JSON.stringify(raw),
    normalized = figures.normalizeStructure(raw);
  const rows = figures.readingRows(normalized);
  assert.equal(rows[0].mean, 10);
  assert.equal(rows[0].error_bar_low, null);
  assert.equal(rows[0].error_bar_high, 11);
  assert.equal(JSON.parse(rows[0].excluded_values).error_bar_low, 9);
  assert.equal(JSON.parse(rows[0].observations).error_bar_high.source, "panel");
  assert.equal(rows[1].error_bar_high, null);
  assert.equal(JSON.parse(rows[1].excluded_values).error_bar_high, 13);
  assert.equal(JSON.parse(rows[1].observations).error_bar_high.source, "point");
  assert.equal(rows[0].error_bar_axis, "y");
  assert.deepEqual(
    plain(figures.normalizeStructure(normalized)),
    plain(normalized),
  );
  assert.equal(JSON.stringify(raw), original);
});

test("양쪽 끝점이 보이는 대칭 오차막대는 유지하고 무근거 legacy 대칭값도 삭제 대신 경고한다", () => {
  const raw = structure(
    "bar",
    [{ x: "A", mean: 10, sd: 1, error_bar_low: 9, error_bar_high: 11 }],
    "mean",
  );
  raw.panels[0].error_bar_axis = "y";
  const legacy = figures.readingRows(raw)[0];
  assert.equal(legacy.error_bar_low, 9);
  assert.equal(legacy.error_bar_high, 11);
  assert.match(legacy.reading_warnings, /양쪽 관측 근거가 없습니다/);
  raw.panels[0].observation_defaults = {
    mean: { status: "visible", evidence: "center marker" },
    sd: { status: "printed", evidence: "SD=1 printed" },
    error_bar_low: {
      status: "visible",
      evidence: "lower cap distinct from open bar",
    },
    error_bar_high: { status: "visible", evidence: "upper cap" },
  };
  const observed = figures.readingRows(raw)[0];
  assert.equal(observed.error_bar_low, 9);
  assert.equal(observed.error_bar_high, 11);
  assert.doesNotMatch(observed.reading_warnings, /양쪽 관측 근거가 없습니다/);
});

test("수평 CI는 가로축 좌표와 척도로 점검하고 대수 세로축에 잘못 적용하지 않는다", () => {
  const raw = structure("scatter", [
    { x: -2, value: 100, error_bar_low: -3, error_bar_high: -1 },
  ]);
  Object.assign(raw.panels[0], {
    error_bar_axis: "x",
    error_bar_type: "ci",
    error_bar_evidence: "horizontal 95% CI",
    x_axis: { scale: "linear", label: "Coefficient" },
    y_axis: { scale: "log", label: "Response" },
  });
  const horizontal = figures.readingRows(raw)[0];
  assert.equal(horizontal.error_bar_axis, "x");
  assert.equal(horizontal.error_bar_low, -3);
  assert.doesNotMatch(horizontal.reading_warnings, /대수 세로축|반대 방향/);
  raw.panels[0].x_axis.scale = "log";
  raw.panels[0].y_axis.scale = "linear";
  raw.panels[0].series[0].points[0].x = 2;
  const log = figures.readingRows(raw)[0];
  assert.match(log.reading_warnings, /대수 가로축의 오차끝점/);
  assert.doesNotMatch(log.reading_warnings, /대수 세로축/);
});

test("수평 범주형 그래프의 숫자처럼 보이는 범주 이름을 CI 중심값으로 오인하지 않는다", () => {
  const raw = structure("bar", [
    { x: "100", value: 2, error_bar_low: 1, error_bar_high: 3 },
  ]);
  Object.assign(raw.panels[0], {
    error_bar_axis: "x",
    x_axis: { scale: "linear" },
    y_axis: { scale: "categorical" },
  });
  const row = figures.readingRows(raw)[0];
  assert.equal(row.value, 2);
  assert.equal(row.x, "100");
  assert.doesNotMatch(row.reading_warnings, /반대 방향/);
});

test("키를 생략한 미판독 그룹도 행과 누락 근거를 유지하며 0으로 만들지 않는다", () => {
  const raw = structure("line", [
    { x: "uncertain group", reading_status: "qualitative_only" },
  ]);
  const normalized = figures.normalizeStructure(raw),
    row = figures.readingRows(normalized)[0];
  assert.equal(row.x, "uncertain group");
  assert.equal(row.value, null);
  assert.equal(row.reading_status, "qualitative_only");
  assert.equal(JSON.parse(row.observations).value.source, "missing");
  assert.match(row.reading_warnings, /누락/);
  assert.deepEqual(
    plain(figures.normalizeStructure(normalized)),
    plain(normalized),
  );
});

test("잘못된 관측 상태는 확정하지 않고 unknown으로 보존하며 명시적 미판독 spread만 제외한다", () => {
  const raw = structure(
    "bar",
    [
      {
        x: "A",
        mean: 4,
        sd: 0.5,
        observations: {
          mean: { status: "guessed", evidence: "uncertain mean" },
          sd: { status: "hidden", evidence: "no separable cap length" },
        },
      },
    ],
    "mean",
  );
  const normalized = figures.normalizeStructure(raw),
    row = figures.readingRows(normalized)[0];
  assert.equal(row.mean, 4);
  assert.equal(row.sd, null);
  assert.equal(JSON.parse(row.observations).mean.status, "unknown");
  assert.equal(JSON.parse(row.excluded_values).sd, 0.5);
  assert.match(row.reading_warnings, /관측 여부·근거가 미확인/);
  assert.deepEqual(
    plain(figures.normalizeStructure(normalized)),
    plain(normalized),
  );
});
