/**
 * KOSIS 품종은 생물학적 종과 같지 않습니다. 아래 연결은 공식 학명·국명 자료와
 * DT_1EW0004의 품종 코드를 대조한 '관련 품종군' 연결이며 종별 생산량 판정이 아닙니다.
 * 새 종을 추가할 때에는 출처와 어업/품종 코드 쌍을 함께 검토해야 합니다.
 */
export const KOSIS_MAPPING_REVIEWED = "2026-12-24";
export const KOSIS_GROUPS = [
  {
    names: ["Oreochromis niloticus"],
    label: "틸라피아(민물돔)",
    pairs: [["4", "410015", "틸라피아(민물돔)"]],
    note: "틸라피아 품종군은 여러 종을 포함할 수 있습니다. 나일틸라피아 한 종의 생산량이 아닙니다.",
    sources: [
      "https://www.fao.org/fishery/docs/DOCUMENT/aquaculture/CulturedSpecies/file/en/en_niletilapia.htm",
    ],
  },
  {
    names: ["Sebastes schlegelii"],
    label: "조피볼락",
    pairs: [
      ["1", "110099", "조피볼락"],
      ["2", "210099", "조피볼락"],
    ],
    note: "공식 국명이 일치하는 조피볼락 품종 집계입니다. 연근해어업과 해면양식업을 각각 표시합니다.",
    sources: [
      "https://www.mbris.kr/pub/marine/tsearch/tsearchDetail.do?spcTxnId=270000016253",
    ],
  },
  {
    names: ["Litopenaeus vannamei", "Penaeus vannamei"],
    label: "흰다리새우",
    pairs: [
      ["1", "120223", "흰다리새우"],
      ["2", "220223", "흰다리새우"],
    ],
    note: "흰다리새우 품종 집계입니다. 어업별 자료가 없는 경우 그 값을 0으로 만들지 않습니다.",
    sources: [
      "https://www.kci.go.kr/kciportal/landing/article.kci?arti_id=ART003028312",
      "https://www.fao.org/fishery/culturedspecies/Penaeus_vannamei/en",
    ],
  },
  {
    names: ["Paralichthys olivaceus"],
    label: "넙치류",
    pairs: [
      ["1", "110024", "넙치류"],
      ["2", "210024", "넙치류"],
    ],
    note: "넙치류 품종군으로, 넙치 한 종의 생산량으로 확정하지 않습니다. 원양 넙치류는 연결하지 않습니다.",
    sources: ["https://www.busan.go.kr/fisheries/frfishpoint05"],
  },
  {
    names: ["Oncorhynchus mykiss"],
    label: "송어류",
    pairs: [
      ["1", "110120", "송어류"],
      ["2", "210120", "송어류"],
      ["4", "410036", "송어류"],
    ],
    note: "송어류 품종군으로, 무지개송어 한 종의 생산량이 아닙니다.",
    sources: [
      "https://www.mbris.kr/pub/marine/tsearch/tsearchDetail.do?spcTxnId=270000012139",
    ],
  },
  {
    names: ["Crassostrea gigas", "Magallana gigas"],
    label: "굴류",
    pairs: [
      ["1", "130306", "굴류"],
      ["2", "230306", "굴류"],
    ],
    note: "굴류 품종군으로, 참굴 한 종의 생산량이 아닙니다.",
    sources: [
      "https://www.law.go.kr/LSW/flDownload.do?bylClsCd=200201&flSeq=167092969",
      "https://www.law.go.kr/LSW/flDownload.do?flSeq=171672791",
    ],
  },
  {
    names: ["Cyprinus carpio"],
    label: "잉어·비단잉어",
    pairs: [
      ["4", "410060", "잉어"],
      ["4", "410057", "비단잉어"],
    ],
    note: "잉어와 관상용 비단잉어 집계를 각각 제공합니다. 품종별 수치를 합산한 종 전체 생산량은 제공하지 않습니다.",
    sources: ["https://www.busan.go.kr/fisheries/frstudy03"],
  },
  {
    names: ["Anguilla japonica"],
    label: "뱀장어",
    pairs: [["4", "410018", "뱀장어"]],
    note: "뱀장어 품종군은 양식에 이용되는 다른 뱀장어 종을 포함할 수 있습니다. 일본뱀장어 한 종의 생산량으로 확정하지 않습니다.",
    sources: ["https://www.busan.go.kr/fisheries/frfishpoint14"],
  },
];
