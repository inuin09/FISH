# FAO · FishBase · SeaLifeBase 참조 자료

논문 추출값과 구분된 **종 일반 정보와 공공 생산량**입니다. 종의 일반 서식 수온을 논문의 사육 수온으로 사용하지 않습니다. 사용자 논문이나 추출 결과를 서버에 저장하지 않습니다.

## 연결 방식

FishBase의 기존 Ruby REST API는 폐기되었습니다. [FishBase API 안내](https://github.com/ropensci/fishbaseapi)와 [rfishbase 공식 클라이언트](https://docs.ropensci.org/rfishbase/)가 안내하는 공개 Parquet 원본을 사용합니다. 현재 rfishbase의 [`fb_tbl.R`](https://github.com/ropensci/rfishbase/blob/master/R/fb_tbl.R)는 Source Cooperative의 버전별 저장소를 조회합니다.

FAO는 [공식 배포 디렉터리](https://www.fao.org/fishery/static/Data/)의 어획·양식 ZIP과 [ASFIS 종 목록](https://www.fao.org/fishery/en/collection/asfis)을 사용합니다. 개별 종을 조회하는 안정적인 공식 공개 JSON API 대신 공식 원본에서 재생성한 참조 인덱스를 연결했습니다. 런타임 조회는 무료이며 API 키가 필요 없습니다.

현재 고정 버전:

| 자료                      | 버전     | 범위                               |
| ------------------------- | -------- | ---------------------------------- |
| FishBase                  | 26.06    | 정확 학명이 있는 36,762개 종 기록  |
| SeaLifeBase               | 26.06    | 정확 학명이 있는 102,288개 종 기록 |
| FAO ASFIS                 | 2026.1   | 종·아종 수준 12,671개 코드         |
| FAO Capture / Aquaculture | 2026.1.0 | 최근 10개 통계 연도 2015–2024      |

사용자가 전달한 ZIP의 FishBase 25.04, FAO 2025.1.0보다 최신 공식 원본을 직접 내려받았습니다. 원본 다운로드 URL·SHA-256·크기, 생성 시각, 가공 내역은 `server/data/reference/manifest.json`에 기록됩니다. 스냅샷 버전은 조회 당시 웹사이트의 최신 상태와 다를 수 있습니다.

`server/providers-reference.mjs`의 `referenceLookup(name, signal)`은 `{data:{fishbase,fao},lookups:[]}`를 반환합니다. 기존 WoRMS/GBIF 결과를 덮어쓰지 않습니다. 반환값은 복제하여 다음 조회의 캐시를 바꿀 수 없게 했습니다.

## 학명과 생태 정보

- 공백·대소문자만 정규화한 전체 학명이 일치해야 합니다. 속 수준, `sp.`, `spp.`, 미확정 종, 철자 유사 매칭을 사용하지 않습니다.
- 같은 학명에 복수 기록이 있으면 `ambiguous`로 표시합니다. 현재 인덱스에 없는 이명을 임의로 유효 학명에 연결하지 않습니다. 예를 들어 현재 자료의 `Magallana gigas`를 `Crassostrea gigas` 조회에 자동 반환하지 않습니다.
- 온도·기후대·IUCN·위도는 stock의 `Level=species in general` 기록이 하나일 때만 사용합니다. 양식 계통·지역 개체군·아종을 임의 선택하지 않습니다.
- 생태는 해당 종 일반 stock과 `SpecCode`, `StockCode`가 모두 일치하는 단일 기록을 사용합니다. 영양단계는 `DietTroph`이며 다른 종류의 영양단계 추정치를 섞지 않습니다.
- 원본 reference 번호, stock 번호, 체장 유형(SL/TL/SHL 등), IUCN 평가일, 데이터 버전을 반환합니다. 체장 수치는 cm지만 체장 측정 유형은 동일하지 않습니다.
- 빈 값은 미보고입니다. 0 m 수심과 같은 실제 0은 보존합니다. 사진·긴 설명·원본 테이블 전체를 재배포하지 않습니다.

## 생산량 집계

원본 CSV의 관측 키는 국가·ASFIS 종 코드·FAO 수역·연도·측정단위이며, 양식은 환경(IN/MA/BW)을 추가합니다. 이 키의 중복이 발견되면 생성이 중단됩니다.

1. `Q_tlw`(생체중 톤, 배율 1)만 사용합니다. 개체 수 `Q_no_1`, 가격 등 다른 측정값을 합산하지 않습니다.
2. 한 종의 ASFIS 코드에 직접 보고된 관측값만 합산합니다. 속·과·혼합종·NEI 코드나 총계 코드를 해당 종에 배분하지 않습니다. 상위 그룹 합계와 하위 종 합계를 동시에 더하지 않습니다.
3. 국가·수역 코드를 공식 코드표와 검증하고, 국가가 world/total 집계면 거부합니다. 원본에 정의된 잔여 수역 코드(예: 98/99)는 별도 관측 항목입니다.
4. 세계 값은 해당 코드의 **보고된 국가·수역·환경 관측값 합계**입니다. 별도로 공표된 세계 총계를 읽었다는 뜻이 아니며 미보고 국가를 포함한 완전한 실측 총량도 아닙니다.
5. 한국은 UN 코드 410만 사용합니다. 기록이 없으면 `korea=null`, `korea_status=not_reported`입니다. 결측과 0을 구분합니다.
6. 원본 관측 플래그(A 공식값, I 대입값, E 추정값 등), 결측 행 수, 보고 국가 수, 실제 자료 연도와 데이터셋 최신 연도를 반환합니다. 최근 10년 안에 해당 종의 자료가 없으면 생산량 객체는 `null`입니다.

2024년 Nile tilapia(TLN) 확인값: 어획 320,384.318 t, 양식 5,612,925.371 t. 한국의 이 코드 관측은 미보고입니다. Pacific cupped oyster(OYG)의 2024년 한국 양식 값은 310,075.595 t입니다. 모두 생체중 기준 보고값 합계입니다.

## 라이선스와 출처 표시

**생성된 참조 자료에는 애플리케이션 소스 코드와 별도인 원본 데이터 라이선스가 적용됩니다.**

- [FishBase 저작권·인용 안내](https://www.fishbase.se/): CC BY-NC 4.0. Froese, R. and D. Pauly (eds.), FishBase, version 06/2026. 종 페이지를 링크하고 제공된 원문 reference 번호를 보존했습니다.
- [SeaLifeBase 저작권·인용 안내](https://www.sealifebase.org/index.htm): CC BY-NC 4.0. SeaLifeBase, version 06/2026. 종 페이지를 링크하고 제공된 원문 reference 번호를 보존했습니다.
- [FAO Statistical Database Terms of Use](https://www.fao.org/contact-us/terms/db-terms-of-use/en/): CC BY 4.0 및 FAO 데이터베이스 추가 약관. 출처: FAO, FishStat Capture Production / Aquaculture Production 2026.1.0, ASFIS 2026.1, accessed 24 December 2026 (KST). FAO가 이 도구나 가공 결과를 승인했다는 의미가 아닙니다.

이 프로젝트에서는 비상업적 대학 연구를 위한 숫자·식별정보의 축약본을 제공합니다. FishBase·SeaLifeBase 자료를 상업적 제품에 사용하는 경우 해당 이용 조건을 별도로 확인해야 합니다. 사진의 별도 권리는 이 자료에 포함하지 않았습니다.

## 갱신과 무료 서버 메모리

원본은 `local-data/reference-source/current`에 보관하며 Git에 올리지 않습니다. 생성 파일만 `server/data/reference/`에 들어갑니다. 총 139,930개 학명 인덱스는 16개 gzip 조각, 약 10 MB입니다. Node는 요청한 조각만 풀고 최대 2개를 캐시합니다. Render에서 대형 Parquet·DuckDB·Python을 적재하지 않습니다.

```sh
python3 -m venv /tmp/fish-reference-venv
/tmp/fish-reference-venv/bin/pip install duckdb
/tmp/fish-reference-venv/bin/python scripts/update-reference-data.py --refresh
node --test tests/reference.test.mjs
```

버전 변경 시 `--fishbase-version 26.06 --fao-version 2026.1.0`처럼 명시합니다. 다운로드는 HTTPS 검증이 활성화된 curl을 사용합니다. ASFIS URL은 최신 파일로 교체될 수 있으므로 manifest의 원본 해시를 보관합니다. 자동 업데이트를 매 요청마다 실행하지 않으며, 새 스냅샷 검토 후 커밋·배포해야 공개 서비스에 반영됩니다. 고정 데이터 값·개수 회귀 테스트도 새 버전을 검토한 뒤 함께 갱신합니다.
