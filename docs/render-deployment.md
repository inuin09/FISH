# Render 공개 대시보드 배포

GitHub Pages는 화면을 제공하고 Render의 Node 서버가 OpenAI 및 외부 API 요청을 중계합니다. 서버는 논문·추출 결과를 파일이나 DB에 저장하지 않습니다. 브라우저의 결과 저장 및 다운로드 동작은 그대로 유지합니다.

운영 화면: https://inuin09.github.io/FISH/ · API 서버: https://fish-toxicity-api.onrender.com

운영 키는 Render의 **Environment → OPENAI_API_KEY**에서 관리합니다. 로컬 `.env`는 배포 후 이용에 필요하지 않으며 삭제해도 Render 설정은 유지됩니다. GitHub에는 비밀값 없는 `.env.example`만 보관합니다.

2026-12-24 확인: `99053e5`를 Render에 수동 배포했고, `/api/health`의 실행 커밋·Free 요금제·GitHub Pages 배포 성공을 확인했습니다. 이 서비스는 **Public Git Repository URL** 방식으로 생성했습니다. [공식 문서](https://render.com/docs/web-services)에 따르면 Git provider 자격증명을 쓰지 않는 이 방식은 자동 배포를 지원하지 않습니다. `On Commit` 선택은 화면에서 확인했지만 설정을 변경하지 않고 Cancel로 닫았으며, 자동 배포가 가능한 연결 상태의 증거가 아닙니다. 코드·공식 참조파일 변경은 수동 배포 후 실행 커밋으로 확인합니다.

화면은 GitHub Pages의 `main` 루트 배포를 사용합니다. 코드 수정 후 커밋·푸시하고 각 서비스의 배포 결과를 확인하세요. 현재 Render 서비스는 **Manual Deploy → Deploy latest commit**으로 갱신합니다. 자동 배포를 사용하려면 별도로 Git provider 연결과 저장소 접근 권한을 확인해야 하며, 현재는 기존 Free 서비스와 인증값을 유지합니다.

## 생성 및 설정

1. 현재 서비스는 **New → Web Service → Public Git Repository** 경로로 생성했습니다. 같은 방식으로 생성하면 수동 배포가 필요합니다. 새 서비스에서 자동 배포가 필요할 때는 [Git Provider 계정 연결](https://render.com/docs/git-provider) 후 저장소를 선택하는 방식과 구분하세요. Language는 Node, Instance Type은 **Free ($0/month)**, Build Command는 `npm run check`, Start Command는 `node server/index.mjs`입니다. 환경 변수는 `render.yaml`의 값대로 지정합니다. Blueprint로 생성할 때도 이 파일을 사용할 수 있습니다. DB나 디스크는 생성하지 않습니다.
2. Render가 요청하는 `OPENAI_API_KEY`에 발급받은 키를 직접 붙여 넣습니다. 로컬 `.env`를 저장소에 올리지 않습니다.
3. `ALLOWED_ORIGINS`에는 실제 화면 origin을 지정합니다. 예: `https://inuin09.github.io`. 경로(`/FISH/`)와 마지막 `/`는 넣지 않습니다. Render 주소에서도 화면을 열려면 그 origin도 쉼표로 추가합니다.
4. 배포 완료 후 `config.js`의 `apiBaseUrl`에 실제 Render HTTPS 주소를 지정하고 화면을 배포합니다. 이용자는 서버 주소나 키를 입력하지 않습니다.
5. `/api/health`의 `configured: true`, `accessMode: public`을 확인합니다. 이것은 설정 존재 확인이며 OpenAI 계정의 모델 접근 권한이나 결제 상태 검사는 아닙니다. 논문 1편으로 실제 추출을 확인합니다.

공개 모드는 `ACCESS_MODE=public`로 명시적으로 켭니다. 기본값 `token`은 기존 인증 방식을 유지합니다. `HOST=0.0.0.0`과 Render가 제공한 `PORT`로 서버가 실행됩니다. 모델 ID는 `gpt-5.6-sol`입니다.

## 공개 사용과 요청 한도

공개 모드에서는 허용한 Origin을 가진 요청을 토큰 없이 받으므로 그 호출 비용은 서버에 등록된 OpenAI 프로젝트에 청구됩니다. **Origin/CORS는 사용자 인증이 아니며 위조할 수 있습니다.** 공개 주소를 아는 사람이 사용할 수 있는 서비스입니다. API 키 자체는 응답이나 프런트엔드에 제공하지 않습니다.

기본 한도는 동시 요청 2개, 전체 분당 60개, IP별 분당 12개, UTC 날짜별 전체 요청 200개입니다. 한도 초과 시 429와 `Retry-After`를 반환하며 OpenAI를 추가 호출하지 않습니다. 논문 한 편이 여러 API 요청을 사용하므로 200개가 논문 200편을 뜻하지 않습니다. 부적절한 요청·실패한 요청도 한도에 포함됩니다.

한도는 **단일 서버 프로세스 메모리**에서 집계합니다. 서버 재시작·절전 해제·재배포 때 초기화되며, 여러 인스턴스가 한도를 공유하지 않습니다. 요청 수 제한은 금액의 상한을 보장하지 않습니다. OpenAI의 예산 알림 자체도 사용 차단을 보장하지 않으므로 선불 잔액·자동 충전·계정의 강제 한도 설정을 별도로 확인합니다. 추후 강한 이용자 제한이 필요하면 로그인과 공유된 사용량 저장소를 추가해야 합니다.

Render의 관리 프록시를 거쳐서만 접근되는 배포에 `TRUST_PROXY=render`를 설정합니다. Render 문서대로 `X-Forwarded-For`의 첫 유효 IP를 이용해 보조적인 IP별 제한을 합니다. 직접 노출되는 로컬/다른 서버는 `TRUST_PROXY=none`으로 전달 헤더를 무시해야 합니다. 전체 요청 한도는 IP 헤더와 관계없이 적용됩니다. IP는 메모리에 잠시만 유지하고 로그나 디스크에 기록하지 않습니다.

무료 Render는 비활성 후 절전, 첫 접속 지연, 외부 트래픽 제한이 있습니다. 결제수단을 등록하지 않은 무료 계정은 사용량 초과 시 서비스나 빌드가 중단됩니다. 결제수단이 있으면 대역폭·빌드 초과 요금이 생길 수 있으므로 서버의 Free 선택만으로 모든 비용이 차단된다고 가정하지 않습니다. 이 배포는 유료 서버·DB·디스크와 결제수단 등록을 사용하지 않습니다. 100편 전체 실험 전에 5~10편으로 실제 요청 크기·시간·사용량을 확인하세요.

참조: [Render Web Service](https://render.com/docs/web-services), [환경변수와 비밀값](https://render.com/docs/configure-environment-variables), [Blueprint](https://render.com/docs/blueprint-spec), [무료 제한](https://render.com/docs/free), [프록시와 IP 처리](https://render.com/articles/how-render-handles-ddos-attacks).

## 외부 DB 인증값

Render Environment에 `KECO_API_KEY`, `KOSHA_API_KEY`, `KOSIS_API_KEY`, `LAW_API_OC`를 등록합니다. 기존 OpenAI 키는 그대로 유지합니다. 키를 GitHub·config.js·브라우저에 넣지 않습니다. 변경 후 새 코드로 배포해야 적용됩니다. [외부 연결 안내](external-integrations.md)를 참고하세요. FishBase·SeaLifeBase·FAO 참조자료는 공개 원본에서 생성한 배포 파일이며 별도의 DB나 유료 디스크를 요구하지 않습니다.

공식 파일 갱신용 GitHub Actions 두 작업은 수동 실행 성공을 확인했으며 변경된 원본이 없어 데이터 커밋은 발생하지 않았습니다. 파일 갱신 작업과 Render 배포는 별도 단계입니다. [배포·검증 범위](connection-status.md#배포와-검증-범위)를 참고하세요.
