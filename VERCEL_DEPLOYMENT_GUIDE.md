# 🚀 Vercel 배포 및 Firebase DB 영구 무료 연동 가이드

본 단어장 앱은 **Vercel**을 통해 무료로 배포하고, **Google Firebase Firestore**를 연동하여 컴퓨터와 핸드폰 어디서든 접속만 하면 **자동으로 DB에 연동**되도록 설계되었습니다.

> ✨ **장점**: 기존 Supabase와 달리 **미접속 시 일시정지(Pause)되는 일이 없으며, 365일 24시간 항시 가동되는 영구 무료 클라우드**입니다.

---

## 1단계: Firebase 설정 완료 상태 (설정 불필요)

이미 `firebase-config.js`에 발급받으신 Firebase 설정이 기본 내장되어 있습니다:
- **프로젝트 ID**: `toefl-5be18`
- **데이터베이스**: Google Cloud Firestore (asia-northeast3 서울)
- **동기화 컬렉션**: `voca_sync/main`

컴퓨터나 핸드폰 등 어떤 기기에서 접속하더라도 **로그인이나 추가 설정 없이 자동으로 연결**됩니다.

---

## 2단계: Vercel로 원클릭 배포하기

### 방법 A: Vercel CLI로 바로 배포하기 (터미널)
터미널에서 아래 명령어를 입력하여 즉시 배포할 수 있습니다:

```bash
npx vercel --prod
```

### 방법 B: GitHub 연동 (집 컴퓨터 & 다른 PC에서 함께 관리 + 자동 배포)

- **연결된 GitHub 저장소**: https://github.com/y3l512/toefl-voca

1. **집 컴퓨터에서 처음 한 번 가져오기 (`clone`)**
   ```bash
   git clone https://github.com/y3l512/toefl-voca.git
   cd toefl-voca
   ```
2. **작업 시작 전 최신 코드 받기 (`pull`)**
   ```bash
   git pull origin main
   ```
3. **수정 후 GitHub에 올리기 (`push`)**
   ```bash
   git add .
   git commit -m "단어장 업데이트"
   git push origin main
   ```
4. **Vercel과 GitHub 자동 배포 연결 (선택)**
   - [Vercel 프로젝트 설정 -> Git](https://vercel.com/dashboard)에서 `y3l512/toefl-voca` 저장소를 연결해 두면, 어느 컴퓨터에서든 `git push`만 하면 **Vercel 사이트가 자동으로 재배포**됩니다.

---

## 3단계: 기기 간 실시간 동기화 확인

1. 배포된 Vercel URL(또는 `http://localhost:8099`)로 PC와 스마트폰에서 접속합니다.
2. 상단 뱃지가 `🔥 Firebase 연결됨`으로 표시됩니다.
3. PC에서 찜하기(별표)를 누르거나 암기 완료 처리를 하면, 스마트폰 화면에서도 **새로고침 없이 실시간으로 동기화**됩니다! 🎉

---

## 4단계: ChatGPT Remote MCP 서버 연동 가이드

ChatGPT에서 공부 중 모르는 단어를 바로 VocaCards 단어장에 검색·등록할 수 있는 Streamable HTTP MCP 서버가 포함되어 있습니다.

### 1. Vercel 환경 변수 설정 (필수)
[Vercel Dashboard](https://vercel.com/dashboard) → `voca-cards-ios18` → **Settings → Environment Variables**에 아래 변수를 추가하고 Redeploy 합니다:

| 변수명 | 설명 | 예시 |
| :--- | :--- | :--- |
| `MCP_TOKEN_SECRET` | OAuth 토큰/코드 서명용 무작위 긴 비밀 문자열 (32자 이상 권장) | `openssl rand -hex 32` 생성값 |
| `MCP_ADMIN_PASSWORD` | ChatGPT 연결 승인 화면(`/oauth/authorize`)에서 입력할 본인 전용 비밀번호 | 본인이 기억할 비밀번호 |
| `MCP_BEARER_TOKEN` | *(선택)* curl / MCP Inspector 테스트용 정적 Bearer 토큰 | `openssl rand -hex 24` 생성값 |
| `FIREBASE_PROJECT_ID` | *(선택)* 기본값 `toefl-5be18` | `toefl-5be18` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | *(선택)* Firestore 보안 규칙 강화 시 사용할 서비스 계정 JSON 전체 | `{ ... }` |

### 2. ChatGPT 연결 방법
1. ChatGPT 웹/앱에서 **설정(Settings) → 커넥터(Connectors) / 앱(Apps)**로 이동해 **Developer mode(개발자 모드)**가 필요하면 활성화한 뒤 **Create / Add custom MCP server**를 선택합니다.
2. 아래 정보를 입력합니다:
   - **Name**: `VocaCards`
   - **MCP Server URL**: `https://voca-cards-ios18.vercel.app/mcp`
   - **Authentication**: **OAuth** 선택
3. 연결 버튼을 누르면 VocaCards 승인 창이 열립니다. **Vercel 환경 변수에 설정한 `MCP_ADMIN_PASSWORD`**를 입력해 승인합니다.
4. 연결 후 새 채팅에서 VocaCards 커넥터를 켜고 아래처럼 요청해 보세요:
   - *"VocaCards에서 deviate 뜻 찾아줘"*
   - *"mitigate, proliferate, corroborate 이 단어들 VocaCards에 예문까지 채워서 일괄 등록해 줘"*
