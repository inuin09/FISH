import test from "node:test";
import assert from "node:assert/strict";
import { createLookup } from "../server/external-http.mjs";
import { lookupWikimediaSpecies } from "../server/providers-wikimedia.mjs";
import { createEnricher } from "../server/enrichment.mjs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });
const signal = () => new AbortController().signal;
const claim = (value) => ({
  rank: "normal",
  mainsnak: { snaktype: "value", datavalue: { value } },
});
const image = (file, metadata = {}) => ({
  ns: 6,
  title: `File:${file}`,
  imageinfo: [
    {
      width: 400,
      height: 200,
      mime: "image/png",
      url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${file}`,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:${file}`,
      extmetadata: {
        Artist: { value: "<b>Photo Author</b>" },
        Credit: { value: "<a href='https://example.org'>Source Institute</a>" },
        LicenseShortName: { value: "CC BY-SA 4.0" },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
        Copyrighted: { value: "True" },
        ...metadata,
      },
    },
  ],
});
function fixture({
  taxon = "Anoplopoma fimbria",
  rank = "Q7432",
  metadata,
  pages,
  error,
} = {}) {
  return async (url) => {
    const host = new URL(url).hostname;
    if (host === "en.wikipedia.org")
      return json({
        query: {
          pages: [
            {
              ns: 0,
              title: "Sablefish",
              pageprops: { wikibase_item: "Q1575272" },
              pageimage: "Lead image.png",
            },
          ],
        },
      });
    if (host === "www.wikidata.org")
      return json({
        entities: {
          Q1575272: {
            labels: { ko: { language: "ko", value: "은대구" } },
            claims: {
              P225: [claim(taxon)],
              P105: [claim({ id: rank })],
              P18: [claim("Species image.png")],
            },
          },
        },
      });
    if (host === "commons.wikimedia.org")
      return json(
        error
          ? { error: { code: error } }
          : {
              query: {
                pages: pages || [
                  image("Lead image.png", metadata),
                  image("Species image.png", metadata),
                ],
              },
            },
      );
    throw Error("unexpected_provider");
  };
}

test("exact taxon adds a separate Korean name and prefers its licensed P18 image over page-image order", async () => {
  const out = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    createLookup(fixture(), { spacingMs: 0 }),
    signal(),
  );
  assert.equal(out.data.korean_name.name, "은대구");
  assert.equal(
    out.data.korean_name.matched_scientific_name,
    "Anoplopoma fimbria",
  );
  assert.equal(
    out.data.korean_name.source_url,
    "https://www.wikidata.org/wiki/Q1575272",
  );
  assert.equal(out.data.photo.selected_file, "Species image.png");
  assert.match(out.data.photo.selection_basis, /P18/);
  assert.equal(out.data.photo.author, "Photo Author");
  assert.equal(out.data.photo.credit, "Source Institute");
  assert.equal(out.data.photo.license, "CC BY-SA 4.0");
  assert.equal(
    out.data.photo.license_url,
    "https://creativecommons.org/licenses/by-sa/4.0",
  );
  assert.equal(out.lookups.length, 3);
});

test("a redirected page is not proof of species identity and cached entity matches are checked for each name", async () => {
  const lookup = createLookup(fixture(), { spacingMs: 0 });
  assert.ok(
    (await lookupWikimediaSpecies("Anoplopoma fimbria", lookup, signal())).data
      .photo,
  );
  const out = await lookupWikimediaSpecies("Anoplopoma", lookup, signal());
  assert.equal(out.data.photo, undefined);
  assert.equal(out.data.korean_name, undefined);
  assert.equal(out.data.wikimedia.status, "ambiguous");
  assert.equal(out.lookups.length, 2);
});

test("a non-species rank does not produce a Korean species name", async () => {
  const out = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    createLookup(fixture({ rank: "Q34740" }), { spacingMs: 0 }),
    signal(),
  );
  assert.equal(out.data.photo, undefined);
  assert.equal(out.data.korean_name, undefined);
  assert.equal(out.data.wikimedia.status, "ambiguous");
});

test("restricted or unattributed CC images are rejected but Korean name remains available", async () => {
  for (const metadata of [
    {
      LicenseUrl: { value: "https://creativecommons.org/licenses/by-nc/4.0" },
      LicenseShortName: { value: "CC BY-NC 4.0" },
    },
    { Artist: { value: "" } },
    {
      LicenseUrl: { value: "" },
      Copyrighted: { value: "False" },
      LicenseShortName: { value: "unknown" },
    },
  ]) {
    const out = await lookupWikimediaSpecies(
      "Anoplopoma fimbria",
      createLookup(fixture({ metadata }), { spacingMs: 0 }),
      signal(),
    );
    assert.equal(out.data.photo, undefined);
    assert.equal(out.data.korean_name.name, "은대구");
    assert.equal(out.lookups.at(-1).status, "notfound");
  }
});

test("explicit public-domain metadata retains the file's rights statement as its source", async () => {
  const out = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    createLookup(
      fixture({
        metadata: {
          Artist: {
            value:
              'Unknown author<span style="display: none;">Unknown author</span>',
          },
          LicenseUrl: { value: "" },
          LicenseShortName: { value: "Public domain" },
          Copyrighted: { value: "False" },
        },
      }),
      { spacingMs: 0 },
    ),
    signal(),
  );
  assert.equal(out.data.photo.license, "Public domain");
  assert.equal(out.data.photo.license_url, out.data.photo.page);
  assert.equal(out.data.photo.author, "Unknown author");
});

test("an unavailable P18 photo falls back to the same species' licensed Wikipedia image", async () => {
  const out = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    createLookup(fixture({ pages: [image("Lead image.png")] }), {
      spacingMs: 0,
    }),
    signal(),
  );
  assert.equal(out.data.photo.selected_file, "Lead image.png");
  assert.match(out.data.photo.selection_basis, /Wikipedia/);
});

test("MediaWiki provider errors remain errors, not missing photos", async () => {
  const out = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    createLookup(fixture({ error: "maxlag" }), { spacingMs: 0 }),
    signal(),
  );
  assert.equal(out.lookups.at(-1).status, "error");
  assert.equal(out.lookups.at(-1).error_kind, "provider");
  assert.equal(out.lookups.at(-1).provider_code, "maxlag");
  assert.equal(out.data.photo, undefined);
});

test("GBIF fallback ranks whole-fish metadata above a person holding it, preserving the paper name", async () => {
  const organism = {
      scientific_name: "Test species",
      common_name: "논문 원문명",
    },
    before = structuredClone(organism);
  const result = await createEnricher(
    async (url) => {
      if (url.includes("marinespecies")) return json([]);
      if (url.includes("wikipedia"))
        return json({ query: { pages: [{ missing: true }] } });
      if (url.includes("/v2/species/match"))
        return json({
          usage: { key: 123, canonicalName: "Test species", rank: "SPECIES" },
          diagnostics: { matchType: "EXACT", confidence: 100 },
        });
      if (url.includes("mediaType="))
        return json({
          results: [
            {
              key: 1,
              speciesKey: 123,
              media: [
                {
                  type: "StillImage",
                  identifier: "https://example.org/person.jpg",
                  title: "Angler holding fish",
                  license: "https://creativecommons.org/licenses/by/4.0/",
                  creator: "A",
                },
              ],
            },
            {
              key: 2,
              speciesKey: 123,
              media: [
                {
                  type: "StillImage",
                  identifier: "https://example.org/fish.jpg",
                  title: "Whole fish lateral view",
                  license: "https://creativecommons.org/licenses/by/4.0/",
                  creator: "B",
                },
              ],
            },
          ],
        });
      if (url.includes("/occurrence/search")) return json({ count: 0 });
      throw Error("unexpected_provider");
    },
    { spacingMs: 0 },
  )({ organisms: [organism] }, signal());
  assert.deepEqual(organism, before);
  assert.equal(
    result.species["test species"].photo.url,
    "https://example.org/fish.jpg",
  );
  assert.equal(result.species["test species"].photo.author, "B");
  assert.match(result.species["test species"].photo.selection_basis, /GBIF/);
});

test("a Korean label is not translated or invented when the exact species only has another language", async () => {
  const base = fixture();
  const lookup = createLookup(
    async (url) => {
      const response = await base(url);
      if (!url.includes("wikidata.org")) return response;
      const payload = await response.json();
      payload.entities.Q1575272.labels = {
        en: { language: "en", value: "sablefish" },
      };
      return json(payload);
    },
    { spacingMs: 0 },
  );
  const result = await lookupWikimediaSpecies(
    "Anoplopoma fimbria",
    lookup,
    signal(),
  );
  assert.equal(result.data.korean_name, undefined);
  assert.ok(result.data.photo);
});
