import test from "node:test";
import assert from "node:assert/strict";
import { createEnricher, validCas } from "../server/enrichment.mjs";
import { createLookup, publicURL, xmlItems } from "../server/external-http.mjs";
import {
  chemicalIdentityKey,
  lookupChemical,
} from "../server/providers-chemistry.mjs";
import {
  lookupKeco,
  lookupKosha,
  lookupKosis,
  lookupNotices,
} from "../server/providers-domestic.mjs";
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });
const xml = (items, extras = "") =>
  new Response(
    `<response><header><resultCode>00</resultCode></header><body><items>${items}</items>${extras}</body></response>`,
  );
const property = () => ({
  PropertyTable: {
    Properties: [
      {
        CID: 6437382,
        MolecularFormula: "C46H67N7O12",
        MolecularWeight: "910.1",
      },
    ],
  },
});
const signal = () => new AbortController().signal;
const options = (env = {}) => ({ env, spacingMs: 0 });

test("exact name fallback keeps paper NR and immutable cached provenance", async () => {
  const calls = [];
  const enrich = createEnricher(async (url) => {
    calls.push(url);
    if (url.includes("pug_view")) return json({}, 404);
    return json(
      url.includes("synonyms")
        ? {
            InformationList: {
              Information: [
                {
                  CID: 6437382,
                  Synonym: ["Microcystin-LA", "96180-79-9", "635-546-4"],
                },
              ],
            },
          }
        : property(),
    );
  }, options());
  const input = {
    toxicants: [
      { name: "Microcystin-LA", cas: "NR", cas_source: "not_reported" },
    ],
  };
  const first = await enrich(input, signal());
  assert.equal(input.toxicants[0].cas, "NR");
  assert.equal(first.casmap["microcystin-la"].cas, "96180-79-9");
  assert.equal(first.casmap["microcystin-la"].cas_source, "external_db");
  assert.equal(first.enrich["96180-79-9"].keco.status, "not_configured");
  first.enrich["96180-79-9"].cid = 1;
  const second = await enrich(input, signal());
  assert.equal(second.enrich["96180-79-9"].cid, 6437382);
  assert.equal(second.lookups[0].cache_hit, true);
  assert.equal(
    calls.filter((url) => url.includes("/compound/name/")).length,
    1,
  );
  assert.equal(calls.filter((url) => url.includes("/synonyms/")).length, 1);
  assert.equal(calls.length, 4);
});

test("nonexact names or multiple CAS never become confirmed CAS", async () => {
  for (const synonyms of [
    ["Other", "96180-79-9"],
    ["Test compound", "96180-79-9", "50-00-0"],
  ]) {
    const enrich = createEnricher(
      async (url) =>
        json(
          url.includes("synonyms")
            ? {
                InformationList: {
                  Information: [{ CID: 6437382, Synonym: synonyms }],
                },
              }
            : property(),
        ),
      options(),
    );
    const out = await enrich(
      {
        toxicants: [
          { name: "Test compound", cas: "50-00-0", cas_source: "model" },
        ],
      },
      signal(),
    );
    assert.deepEqual(Object.keys(out.enrich), []);
    assert.equal(out.casmap["test compound"].status, "check");
    assert.equal(out.casmap["test compound"].cas, "");
  }
  assert.equal(validCas("635-546-4"), false);
});

test("paper CAS persists when PubChem fails", async () => {
  const out = await createEnricher(async () => json({}, 503), options())(
    { toxicants: [{ name: "Lead", cas: "7439-92-1", cas_source: "paper" }] },
    signal(),
  );
  assert.equal(out.enrich["7439-92-1"].status, "error");
  assert.equal(out.lookups[0].http_status, 503);
  assert.equal(out.casmap.lead, undefined);
});

test("reported chemical subtype resolves the salt without replacing paper NR or using the element", async () => {
  const calls = [];
  const input = {
    name: "lead",
    subtype: "Lead (II) nitrate",
    cas: "NR",
    cas_source: "unreported",
  };
  const unchanged = structuredClone(input);
  const out = await createEnricher(async (url) => {
    calls.push(url);
    if (url.includes("pug_view")) return json({}, 404);
    if (url.includes("/synonyms/"))
      return json({
        InformationList: {
          Information: [
            { CID: 24924, Synonym: ["Lead(II) nitrate", "10099-74-8"] },
          ],
        },
      });
    assert.ok(url.includes("/name/Lead%20(II)%20nitrate/"));
    return json({
      PropertyTable: {
        Properties: [{ CID: 24924, MolecularFormula: "N2O6Pb" }],
      },
    });
  }, options())({ toxicants: [input] }, signal());
  assert.deepEqual(input, unchanged);
  assert.equal(out.casmap[chemicalIdentityKey(input)].cas, "10099-74-8");
  assert.equal(out.casmap.lead.identity_basis, "reported_subtype");
  assert.equal(out.casmap.lead.identity_query, "Lead (II) nitrate");
  assert.equal(out.enrich["10099-74-8"].formula, "N2O6Pb");
  assert.equal(out.enrich["7439-92-1"], undefined);
  assert.ok(!calls.some((url) => url.includes("/name/lead/")));
});

test("same general name with different chemical forms retains separate identities and has no shared alias", async () => {
  const forms = [
    {
      name: "lead",
      subtype: "Lead(II) nitrate",
      cid: 24924,
      cas: "10099-74-8",
    },
    {
      name: "lead",
      subtype: "Lead(II) chloride",
      cid: 24459,
      cas: "7758-95-4",
    },
  ];
  const seen = [];
  const out = await createEnricher(async (url) => {
    if (url.includes("pug_view")) return json({}, 404);
    const form = forms.find(
      (x) =>
        url.includes(`/cid/${x.cid}/`) ||
        decodeURIComponent(url).includes(`/name/${x.subtype}/`),
    );
    assert.ok(form);
    seen.push(form.subtype);
    return url.includes("/synonyms/")
      ? json({
          InformationList: {
            Information: [{ CID: form.cid, Synonym: [form.subtype, form.cas] }],
          },
        })
      : json({ PropertyTable: { Properties: [{ CID: form.cid }] } });
  }, options())(
    {
      toxicants: forms.map(({ name, subtype }) => ({
        name,
        subtype,
        cas: "NR",
        cas_source: "unreported",
      })),
    },
    signal(),
  );
  assert.equal(out.casmap.lead, undefined);
  for (const form of forms) {
    assert.equal(out.casmap[chemicalIdentityKey(form)].cas, form.cas);
    assert.ok(out.enrich[form.cas]);
    assert.equal(seen.filter((x) => x === form.subtype).length, 2);
  }
});

test("uncertain forms and failed exact subtype matches never fall back to an element CAS", async () => {
  for (const subtype of [
    "metal salt",
    "lead nitrate or chloride",
    "nitrate",
    "unknown lead compound",
    "lead nanoparticles",
  ]) {
    const out = await lookupChemical(
      { name: "lead", subtype, cas: "NR" },
      async () => {
        throw new Error("ambiguous form must not be queried");
      },
      signal(),
    );
    assert.equal(out.cas, undefined);
    assert.equal(out.casMapping.status, "check");
    assert.equal(out.lookups[0].status, "ambiguous");
  }
  const seen = [];
  const out = await lookupChemical(
    { name: "lead", subtype: "Lead(II) nitrate", cas: "NR" },
    createLookup(
      async (url) => {
        seen.push(url);
        return json({}, 404);
      },
      { spacingMs: 0 },
    ),
    signal(),
  );
  assert.equal(out.cas, undefined);
  assert.equal(out.casMapping.match_status, "notfound");
  assert.equal(seen.length, 1);
  assert.ok(decodeURIComponent(seen[0]).includes("/name/Lead(II) nitrate/"));
  const hydrate = await lookupChemical(
    { name: "cadmium", subtype: "Cadmium chloride dihydrate", cas: "NR" },
    createLookup(
      async (url) =>
        url.includes("/synonyms/")
          ? json({
              InformationList: {
                Information: [
                  { CID: 24947, Synonym: ["Cadmium chloride", "10108-64-2"] },
                ],
              },
            })
          : json({ PropertyTable: { Properties: [{ CID: 24947 }] } }),
      { spacingMs: 0 },
    ),
    signal(),
  );
  assert.equal(hydrate.cas, undefined);
  assert.equal(hydrate.casMapping.match_status, "ambiguous");
});

test("paper CAS takes priority over subtype while category-only subtype keeps exact name lookup", async () => {
  const seen = [];
  await lookupChemical(
    {
      name: "lead",
      subtype: "Lead(II) nitrate",
      cas: "7439-92-1",
      cas_source: "paper",
    },
    createLookup(
      async (url) => {
        seen.push(url);
        return json({}, 404);
      },
      { spacingMs: 0 },
    ),
    signal(),
  );
  assert.equal(seen.length, 1);
  assert.ok(seen[0].includes("/name/7439-92-1/"));
  const generic = await lookupChemical(
    { name: "Microcystin-LA", subtype: "cyanotoxin", cas: "NR" },
    createLookup(
      async (url) => {
        seen.push(url);
        return json({}, 404);
      },
      { spacingMs: 0 },
    ),
    signal(),
  );
  assert.equal(generic.casMapping.identity_basis, "reported_name");
  assert.equal(generic.casMapping.identity_query, "Microcystin-LA");
});

test("KECO keeps same-CAS physical forms and regulation conditions", async () => {
  const env = { KECO_API_KEY: "test-key-not-a-credential" };
  const lookup = createLookup(async (url) => {
    assert.equal(new URL(url).searchParams.get("searchNm"), "7439-92-1");
    assert.equal(new URL(url).searchParams.get("serviceKey"), env.KECO_API_KEY);
    return json({
      header: { resultCode: "200" },
      body: {
        totalCount: 2,
        items: [
          {
            casNo: "7439-92-1",
            sbstnId: "1",
            sbstnNmKor: "납(입자지름≥1mm)",
            typeList: [
              {
                sbstnClsfTypeNm: "제한물질",
                contInfo: "0.009% 초과",
                excpInfo: "금속장신구 용도",
              },
            ],
          },
          {
            casNo: "7439-92-1",
            sbstnId: "2",
            sbstnNmKor: "납(입자지름<1mm)",
            typeList: [],
          },
        ],
      },
    });
  }, options(env));
  const result = await lookupKeco("7439-92-1", lookup, env, signal());
  assert.equal(result.status, "ambiguous");
  assert.equal(result.records.length, 2);
  assert.equal(
    result.records[0].classifications[0].exceptions,
    "금속장신구 용도",
  );
  assert.ok(!JSON.stringify(result).includes(env.KECO_API_KEY));
  assert.ok(!result.source_url.includes("serviceKey"));
});

test("KOSHA preserves sections, ecological text and partial failures", async () => {
  const env = { KOSHA_API_KEY: "mock-msds-credential" };
  const lookup = createLookup(async (url) => {
    if (url.includes("getChemList001"))
      return xml(
        "<item><casNo>7439-92-1</casNo><chemId>001086</chemId><chemNameKor>납</chemNameKor></item>",
        "<totalCount>1</totalCount>",
      );
    if (url.includes("021"))
      return xml(
        "<item><msdsItemCode>B02</msdsItemCode><itemDetail>수생환경 유해성|생식독성</itemDetail></item>",
      );
    if (url.includes("121"))
      return xml(
        "<item><msdsItemCode>L0202</msdsItemCode><msdsItemNameKor>어류</msdsItemNameKor><itemDetail><![CDATA[LC50 < 1 mg/L]]></itemDetail></item>",
      );
    return json({}, 503);
  }, options(env));
  const result = await lookupKosha("7439-92-1", lookup, env, signal());
  assert.equal(result.data.status, "ok");
  assert.equal(result.data.partial, true);
  assert.deepEqual(result.data.ghs_class, ["수생환경 유해성", "생식독성"]);
  assert.equal(result.data.eco[0].text, "LC50 < 1 mg/L");
  assert.equal(result.data.sections.regulation.status, "error");
  assert.ok(!JSON.stringify(result).includes(env.KOSHA_API_KEY));
});

test("HTTP 200 provider denial stays error; XML entities are not expanded", async () => {
  const env = { KOSHA_API_KEY: "mock-key" };
  const lookup = createLookup(
    async () =>
      new Response(
        "<response><header><resultCode>30</resultCode></header></response>",
      ),
    options(env),
  );
  const result = await lookupKosha("7439-92-1", lookup, env, signal());
  assert.equal(result.data.status, "error");
  assert.equal(result.data.provider_code, "30");
  assert.throws(() =>
    xmlItems('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]>', []),
  );
});

test("KOSIS credential alone cannot invent a species production series", async () => {
  let calls = 0;
  const env = { KOSIS_API_KEY: "mock-kosis-key" };
  const result = await lookupKosis(
    "Unreviewed species",
    createLookup(async () => {
      calls++;
      return json([]);
    }, options(env)),
    env,
    signal(),
  );
  assert.equal(result.status, "not_configured");
  assert.equal(result.credential_configured, true);
  assert.equal(calls, 0);
});

test("KOSIS configured series preserves units and statistical symbols", async () => {
  const env = {
    KOSIS_API_KEY: "mock-kosis-key",
    KOSIS_SPECIES_MAP_JSON: JSON.stringify({
      "Test species": {
        orgId: "100",
        tblId: "TEST",
        itmId: "T1",
        objL1: "A",
        prdSe: "Y",
      },
    }),
  };
  const lookup = createLookup(async (url) => {
    assert.equal(
      new URL(url).pathname,
      "/openapi/Param/statisticsParameterData.do",
    );
    return json([
      {
        TBL_ID: "TEST",
        ITM_NM: "생산량",
        PRD_DE: "2025",
        UNIT_NM: "톤",
        DT: "-",
      },
    ]);
  }, options(env));
  const result = await lookupKosis("Test species", lookup, env, signal());
  assert.equal(result.observations[0].DT, "-");
  assert.equal(result.observations[0].UNIT_NM, "톤");
  assert.ok(!JSON.stringify(result).includes(env.KOSIS_API_KEY));
});

test("GBIF fuzzy matches cannot become occurrence counts; OBIS needs exact AphiaID", async () => {
  const out = await createEnricher(async (url) => {
    if (url.includes("marinespecies")) return json([]);
    if (url.includes("/v2/species/match"))
      return json({
        usage: { key: "123", canonicalName: "Other name" },
        diagnostics: { matchType: "FUZZY", confidence: 99 },
      });
    throw Error("unexpected downstream lookup");
  }, options())({ organisms: [{ scientific_name: "Test species" }] }, signal());
  assert.equal(out.species["test species"].gbif.status, "ambiguous");
  assert.equal(out.species["test species"].obis.status, "skipped");
  assert.equal(out.species["test species"].gbif.occurrence, undefined);
});

test("law lookup keeps exact-title metadata distinct from chemical regulation", async () => {
  const env = { LAW_API_OC: "mock-law-account" };
  const lookup = createLookup(
    async (url) =>
      json({
        AdmRulSearch: {
          resultCode: "00",
          admrul: {
            행정규칙명: new URL(url).searchParams.get("query"),
            행정규칙일련번호: "2100000262034",
            시행일자: "20250807",
            행정규칙상세링크: url,
          },
        },
      }),
    options(env),
  );
  const result = await lookupNotices(lookup, env, signal());
  assert.equal(result.length, 4);
  assert.equal(result[0].scope, "regulatory_source_metadata");
  assert.ok(!JSON.stringify(result).includes(env.LAW_API_OC));
  assert.ok(result[0].notices[0].url.includes("admRulSeq="));
});

test("requests cap bytes, remove echoed keys, prevent redirects, propagate cancellation", async () => {
  const env = { KECO_API_KEY: "mock-private-string" };
  const lookup = createLookup(async (_url, config) => {
    assert.equal(config.redirect, "error");
    return json({ echoed: env.KECO_API_KEY, serviceKey: env.KECO_API_KEY });
  }, options(env));
  const result = await lookup(
    {
      provider: "test",
      query: "test",
      url: `https://apis.data.go.kr/test?serviceKey=${env.KECO_API_KEY}`,
    },
    signal(),
  );
  assert.ok(!JSON.stringify(result).includes(env.KECO_API_KEY));
  assert.equal(result.raw.serviceKey, undefined);
  assert.equal(
    publicURL("https://www.law.go.kr/DRF/lawSearch.do?OC=test&target=admrul"),
    "https://www.law.go.kr/DRF/lawSearch.do?target=admrul",
  );
  const tooBig = await createLookup(
    async () => new Response("x".repeat(21)),
    options(),
  )(
    {
      provider: "test",
      query: "x",
      url: "https://api.gbif.org/test",
      maxBytes: 20,
    },
    signal(),
  );
  assert.equal(tooBig.status, "error");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() =>
    lookup(
      { provider: "test", query: "cancel", url: "https://api.gbif.org/cancel" },
      controller.signal,
    ),
  );
});

test("GHS annotations retain origin and license while vendors remain product references", async () => {
  const out = await createEnricher(async (url) => {
    if (url.includes("/pug/compound/name/")) return json(property());
    if (url.includes("heading=GHS"))
      return json({
        Record: {
          RecordType: "CID",
          RecordNumber: 6437382,
          Reference: [
            {
              ReferenceNumber: 7,
              SourceName: "European Chemicals Agency (ECHA)",
              URL: "https://echa.europa.eu/example",
              LicenseURL: "https://echa.europa.eu/legal-notice",
              LicenseNote: "Credit source",
            },
          ],
          Section: [
            {
              TOCHeading: "GHS Classification",
              Information: [
                {
                  ReferenceNumber: 7,
                  Name: "GHS Hazard Statements",
                  Value: {
                    StringWithMarkup: [
                      { String: "H300 (100%): Fatal if swallowed" },
                    ],
                  },
                },
              ],
            },
          ],
        },
      });
    if (url.includes("/categories/"))
      return json({
        SourceCategories: {
          RecordType: "CID",
          RecordNumber: 6437382,
          Categories: [
            {
              Category: "Chemical Vendors",
              Sources: [
                {
                  SourceName: "Reference vendor",
                  RegistryID: "TEST",
                  SID: 123,
                  SourceRecordURL: "https://example.org/product",
                },
              ],
            },
          ],
        },
      });
    throw Error("unexpected request");
  }, options())(
    {
      toxicants: [
        { name: "Microcystin-LA", cas: "96180-79-9", cas_source: "paper" },
      ],
    },
    signal(),
  );
  const info = out.enrich["96180-79-9"];
  assert.equal(
    info.ghs.annotations[0].source,
    "European Chemicals Agency (ECHA)",
  );
  assert.equal(info.ghs.references[0].license_note, "Credit source");
  assert.equal(info.vendors[0].product_id, "TEST");
  assert.equal(info.vendors_status, "ok");
  assert.equal(info.eu_status, "notfound");
  assert.equal(
    info.eu_regulatory.source_type,
    "official_consolidated_law_snapshot",
  );
  assert.equal(info.eu_regulatory.is_regulatory_decision, false);
  assert.equal(
    info.eu_regulatory.candidate_list.status,
    "manual_check_required",
  );
  for (const list of Object.values(info.eu_regulatory.lists)) {
    assert.equal(list.status, "notfound");
    assert.match(list.source_url, /^https:\/\/eur-lex\.europa\.eu\//);
    assert.match(list.snapshot_version, /^020(?:06R1907|08R1272)-\d{8}$/);
    assert.match(list.reason, /규제 없음으로 해석할 수 없습니다/);
  }
});

test("GBIF photo requires exact species identity and photo-specific open license", async () => {
  const out = await createEnricher(async (url) => {
    if (url.includes("marinespecies")) return json([]);
    if (url.includes("/v2/species/match"))
      return json({
        usage: { key: "123", canonicalName: "Test species", rank: "SPECIES" },
        diagnostics: { matchType: "EXACT", confidence: 100 },
      });
    if (url.includes("mediaType="))
      return json({
        results: [
          {
            key: 1,
            speciesKey: 999,
            media: [
              {
                type: "StillImage",
                identifier: "https://example.org/wrong.jpg",
                license: "https://creativecommons.org/licenses/by/4.0/",
              },
            ],
          },
          {
            key: 2,
            speciesKey: 123,
            media: [
              {
                type: "StillImage",
                identifier: "https://example.org/restricted.jpg",
                license: "https://creativecommons.org/licenses/by-nc/4.0/",
              },
            ],
          },
          {
            key: 3,
            speciesKey: 123,
            media: [
              {
                type: "StillImage",
                identifier: "https://example.org/right.jpg",
                license: "https://creativecommons.org/licenses/by/4.0/",
                creator: "Photo author",
              },
            ],
          },
        ],
      });
    if (url.includes("/occurrence/search")) return json({ count: 0 });
    throw Error("unexpected request");
  }, options())({ organisms: [{ scientific_name: "Test species" }] }, signal());
  assert.equal(
    out.species["test species"].photo.url,
    "https://example.org/right.jpg",
  );
  assert.equal(out.species["test species"].photo.author, "Photo author");
  assert.equal(out.species["test species"].photo.license, "CC BY 4.0");
  assert.equal(out.species["test species"].gbif.occurrence.records, 0);
});
