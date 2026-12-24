# FAO · FishBase · SeaLifeBase 참조 자료

논문 추출값과 구분된 **종 일반 정보와 공공 생산량**입니다. 종의 일반 서식 수온을 논문의 사육 수온으로 사용하지 않습니다. 사용자 논문이나 추출 결과를 서버에 저장하지 않습니다.

## 연결 방식

FishBase의 기존 Ruby REST API는 폐기되었습니다. [FishBase API 안내](https://github.com/ropensci/fishbaseapi)와 [rfishbase 공식 클라이언트](https://docs.ropensci.org/rfishbase/)가 안내하는 공개 Parquet 원본을 사용합니다. 현재 rfishbase의 [`fb_tbl.R`](https://github.com/ropensci/rfishbase/blob/master/R/fb_tbl.R)는 Source Cooperative의 버전별 저장소를 조회합니다.

FAO는 [공식 배포 디렉터리](https://www.fao.org/fishery/static/Data/)의 어획·양식 ZIP과 [ASFIS 종 목록](https://www.fao.org/fishery/en/collection/asfis)을 사용합니다. 개별 종을 조회하는 안정적인 공식 공개 JSON API 대신 공식 원본에서 재생성한 참조 인덱스를 연결했습니다. 런타임 조회는 무료이며 API 키가 필요 없습니다.

2026-12-24에 공식 최신 목록과 대조한 초기 배포 버전입니다. 이후 자동 갱신 결과의 정확한 판·기준일은 화면과 `server/data/reference/manifest.json`을 따릅니다.

| 자료                      | 버전     | 범위                               |
| ------------------------- | -------- | ---------------------------------- |
| FishBase                  | 26.06    | 정확 학명이 있는 36,762개 종 기록  |
| SeaLifeBase               | 26.06    | 정확 학명이 있는 102,288개 종 기록 |
| FAO ASFIS                 | 2026.1   | 종·아종 수준 12,671개 코드         |
| FAO Capture / Aquaculture | 2026.1.0 | 최근 10개 통계 연도 2015–2024      |

사용자가 전달한 ZIP의 FishBase 25.04, FAO 2025.1.0보다 최신 공식 원본을 직접 내려받았습니다. 원본 다운로드 URL·SHA-256·ETag·수정 시각·크기, 생성 시각, 가공 내역은 `server/data/reference/manifest.json`에 기록됩니다. 공개 원본 자체가 시점별 스냅샷이므로 FishBase 웹사이트의 개별 편집 내용이 즉시 공개 파일에 반영된다는 의미는 아닙니다.

`server/providers-reference.mjs`의 `referenceLookup(name, signal)`은 `{data:{fishbase,fao},lookups:[]}`를 반환합니다. 기존 WoRMS/GBIF 결과를 덮어쓰지 않습니다. 반환값은 복제하여 다음 조회의 캐시를 바꿀 수 없게 했습니다.

## 학명과 생태 정보

- 공백·대소문자만 정규화한 전체 학명이 일치해야 합니다. 속 수준, `sp.`, `spp.`, 미확정 종, 철자 유사 매칭을 사용하지 않습니다.
- 같은 학명에 복수 기록이 있으면 `ambiguous`로 표시하며 다른 이름으로 덮어쓰지 않습니다. 원명에 정확한 기록이 없고 WoRMS가 그 원명과 정확히 일치하는 응답에서 유효 학명을 확인한 경우에만, 해당 유효 학명으로 다시 정확 조회합니다. 예를 들어 WoRMS의 `Crassostrea gigas → Magallana gigas` 확인 근거가 전달되면 현재 자료에 연결할 수 있습니다. 근거 없이 이름만 전달하면 연결하지 않습니다. `scientific_name_reported`, `matched_scientific_name`, `match_method`, `taxonomic_mapping`에 원명·매칭명·방법·WoRMS ID와 URL을 보존합니다.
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

## 자동 최신판 확인과 갱신

다시 확인한 공식 제공 방식은 다음과 같습니다. [rfishbase 5 안내](https://docs.ropensci.org/rfishbase/)는 실제 운영 주체의 데이터 전달 메시지와 현재 S3 사용 방식을 설명하고, [Source Cooperative 원본 설명](https://source.coop/cboettig/fishbase)은 웹사이트 백엔드에서 내보낸 버전별 Parquet임을 명시합니다. 폐기된 Ruby REST 엔드포인트의 예전 문서만 보고 실시간 종 API로 사용하지 않습니다.

| 자료                      | 현재 자동 연결                             | Render 요청 때 받는 내용                     |
| ------------------------- | ------------------------------------------ | -------------------------------------------- |
| FishBase / SeaLifeBase    | Source Cooperative S3 ListObjects 공개 API | 두 DB의 버전 디렉터리 목록                   |
| FAO Capture / Aquaculture | FAO 공식 배포 목록                         | ZIP 파일명에 포함된 각 최신 버전             |
| ASFIS                     | FAO ZIP HTTP Range                         | 파일 끝 16 KiB의 CSV 이름으로 최신 버전 확인 |

`server/reference-versions.mjs`는 위 네 요청을 병렬로 처리하고 성공 결과를 24시간, 오류 결과를 1시간 캐시합니다. 한 번의 목록 응답은 최대 128 KiB, ASFIS 범위 응답은 최대 64 KiB로 제한합니다. 서버가 Range를 무시하면 ZIP 전체를 읽지 않고 최신 확인 실패로 표시합니다. 콜드 스타트 후 첫 조회에서 작은 메타데이터를 다시 확인할 수 있습니다.

결과의 `fishbase.freshness`, `fao.freshness`, `lookups[].freshness`에 사용 버전·최신 공개 버전·확인 시각과 `current`, `update_available`, `unverified` 상태를 넣고, 기존 `note`와 조회 기록 설명에도 같은 정보를 표시합니다. 최신 확인 실패를 최신이라는 뜻으로 처리하지 않으며, 사용 가능한 기존 추출·참조 결과는 유지합니다. 현재 버전 번호와 같은 판 내부의 수정 여부는 아래 정기 작업에서 ETag와 수정 시각으로 확인합니다.

`.github/workflows/update-reference-data.yml`은 매일 UTC 03:17(KST 12:17)에 **버전 목록과 원본 HEAD 메타데이터만** 확인합니다. 새 판, 변경된 ETag/수정 시각, 또는 수동 강제 갱신이 있을 때만 원본을 받아 작은 인덱스를 다시 생성하고 테스트한 뒤 **공개 참조 자료 디렉터리만** 커밋합니다. 이 데이터 커밋이 Render에 배포되어야 운영 조회에 새 참조 자료가 반영됩니다. 현재 Render 서비스는 [자동 배포가 지원되지 않는 Public Git Repository URL 방식](https://render.com/docs/deploys)이므로 데이터 커밋 후 **Manual Deploy → Deploy latest commit**을 실행하고 `/api/health`의 커밋을 확인합니다. FishBase와 SeaLifeBase, 어획과 양식의 배포 시점이 달라도 각각 최신판을 선택합니다. 다운그레이드, 소스 변경 경합, 원본 스키마 오류, 중복 관측, 메모리 범위 초과 또는 테스트 실패 시 새 자료를 커밋하지 않습니다.

2026-12-24 [수동 실행](https://github.com/inuin09/FISH/actions/runs/51514649717)은 성공했고 원본 변경이 없어 데이터 커밋을 만들지 않았습니다. 변경된 원본의 자동 커밋까지 검증한 것은 아닙니다. Render 적용은 현재 연결 방식상 수동 배포 단계입니다. 당시 운영 서버에는 `99053e5`를 수동 배포했습니다.

GitHub 저장소가 현재 공개임을 확인했습니다. 작업은 공개 저장소의 표준 Ubuntu runner만 허용하며, 비공개 전환·다른 저장소에서는 실행하지 않습니다. 별도 서버·OpenAI 호출·유료 runner·Actions artifact/cache 저장을 사용하지 않습니다. 공개 표준 runner의 무료 조건은 [GitHub 요금 문서](https://docs.github.com/en/billing/concepts/product-billing/github-actions)를 따릅니다.

정기 작업은 GitHub 정책상 저장소 활동이 60일 없으면 중지될 수 있고, 서비스 지연으로 예정 시각보다 늦을 수 있습니다. [GitHub schedule 문서](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)에 따라 Actions 화면에서 다시 활성화하거나 `Run workflow`로 즉시 갱신할 수 있습니다. 새 외부 DB 조회에서는 Render가 위 메타데이터 확인을 수행하므로 배포 인덱스가 뒤처졌으면 그 상태를 표시합니다. 이미 브라우저에 저장된 논문별 사본은 사용자가 다시 조회하기 전에는 바뀌지 않습니다. 일반 Pages 배포 워크플로는 추가하지 않았습니다.

## 수동 재현과 무료 서버 메모리

원본은 `local-data/reference-source/current`에 보관하며 Git에 올리지 않습니다. 생성 파일만 `server/data/reference/`에 들어갑니다. 총 139,930개 학명 인덱스는 16개 gzip 조각, 약 10 MB입니다. Node는 요청한 조각만 풀고 최대 2개를 캐시합니다. Render에서 대형 Parquet·DuckDB·Python을 적재하지 않습니다.

```sh
python3 -m venv /tmp/fish-reference-venv
/tmp/fish-reference-venv/bin/pip install duckdb==2.0.1
node scripts/check-reference-updates.mjs --output local-data/reference-update-plan.json
/tmp/fish-reference-venv/bin/python scripts/update-reference-data.py --versions-from local-data/reference-update-plan.json --refresh
node --test tests/reference.test.mjs tests/reference-builder.test.mjs tests/reference-versions.test.mjs
```

과거 판을 재현할 때는 `--fishbase-version`, `--sealifebase-version`, `--capture-version`, `--aquaculture-version`을 각각 지정할 수 있습니다. 다운로드는 HTTPS 검증이 활성화된 curl을 사용합니다. 캐시의 원본 URL·해시가 다르면 다시 내려받아 다른 버전으로 오표기하지 않습니다. ASFIS URL은 최신 파일로 교체될 수 있으므로 manifest의 원본 해시를 보관합니다. 고정 수치 회귀 테스트는 작은 공개 `tests/fixtures/reference-golden.json`으로 보존하고 최신 자료는 버전·출처·단위·스키마·메모리 한계를 검사합니다.
