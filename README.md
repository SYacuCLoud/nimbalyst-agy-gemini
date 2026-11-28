# Gemini (agy) 님블 확장

[Nimbalyst](https://nimbalyst.com) 확장이에요. Antigravity CLI(`agy acp`)를 님블의 에이전트 제공자로 붙여서, 님블 세션에서 Gemini 모델을 쓸 수 있어요. 웹 검색, 파일 읽기와 고치기, 님블 도구를 쓸 수 있고 님블 본체는 고치지 않아요.

Windows 에서만 써 봤어요. 개인이 만든 확장이고, Google 이나 Nimbalyst 가 만든 것이 아니에요.

## 필요한 것

- Nimbalyst 데스크톱 앱
- Antigravity CLI(`agy`). 설치한 뒤 터미널에서 `agy` 를 한 번 실행해 로그인하세요. 확장은 `%LOCALAPPDATA%\agy\bin\agy.exe` 를 찾아요.
- Node.js. 시험 스크립트를 돌릴 때만 필요해요.

## 설치

빌드는 없어요. `dist/` 가 소스예요.

1. 이 저장소를 받으세요.

   ```sh
   git clone https://github.com/SYacuCLoud/nimbalyst-agy-gemini.git
   ```

2. 일반 PowerShell 에서 님블 확장 폴더에 연결(junction)을 만드세요. `<받은 폴더>` 는 1번에서 받은 폴더의 경로로 바꾸세요.

   ```ps1
   New-Item -ItemType Junction -Path "$env:APPDATA\@nimbalyst\electron\extensions\agy-gemini-extension" -Target "<받은 폴더>"
   ```

3. 님블을 다시 시작하세요. 처음 쓸 때 백엔드 동의 창이 뜨면 허용하세요.

지울 때는 2번에서 만든 `agy-gemini-extension` 연결만 지우세요.

## 쓰는 법

- **모델 고르기**: 모델 선택 창에서 `Antigravity (agy)` 아래 모델을 고르세요. Gemini 4(Neon, Carbon, Argon, Hydrogen), Gemini 3.8 Flash, Orchestrator, Claude Opus 5.5 와 Sonnet 5.5, GPT-OSS 120B 가 있어요. 이름 끝의 High, Medium, Low 는 agy 의 생각 수준(`thought_level`)이에요.
- **보일 모델 정하기**: 설정의 Antigravity (agy) 화면에서 체크한 모델만 모델 선택 창에 나와요. 체크를 바꾸면 확장이 `manifest.json` 의 `models` 를 다시 써요. 그래서 받은 폴더의 `manifest.json` 이 바뀐 것으로 보일 수 있어요.
- **사용량 보기**: 왼쪽 버튼 줄의 "Gemini (agy) 사용량" 패널과 설정 화면에서 봐요. 배지는 Gemini 모델 가운데 가장 많이 쓴 모델의 사용량(%)이에요.
- **도구 실행 권한**: 설정에서 "모두 허용"이나 "읽기만 허용"을 고르세요. 님블의 권한 창은 뜨지 않아요.
- **님블 도구**: 확장이 님블 MCP 도구를 허용 목록으로 골라 agy 에 넘겨요. agy 가 도구 수와 이름 길이에 한도를 두기 때문이에요. 목록은 `dist/allowlist.js` 에 있어요.

## 알려진 제약

- agy 는 MCP 호출을 3분에 끊어요. 에이전트가 띄운 질문 창에 3분 안에 답하지 않으면 그 질문은 실패해요.
- 다른 세션이 보낸 끼어들기(`send_prompt` 의 `interrupt`)로는 agy 세션의 턴이 끊기지 않아요. 확장의 `agy-gemini_cancel_turn` 도구나 화면의 중지 버튼으로 끊으세요.
- 부모 세션은 `respond_to_prompt` 로 agy 하위 세션의 질문에 답하지 못해요. 사람이 화면에서 답해야 해요.
- 님블이 MCP 엔드포인트 파일(`mcp-endpoint.json`)을 쓰지 않았으면 님블 도구 없이 답하고, 답 첫 줄에 그 사실을 알려요.
- 이름에 "웹"이 붙은 모델(`web-gemini-*`)은 이 저장소만으로는 동작하지 않아요. OpenAI 호환 로컬 서버가 따로 있어야 하고, 주소는 환경 변수 `GEMINI_WEB_URL`(기본값 `http://127.0.0.1:8091/v1`)로 정해요. 그 서버는 이 저장소에 없어요. `dist/usage.js` 에는 만든 사람의 PC 경로로 서버를 띄우는 코드가 남아 있어요.

## 보안

- 확장은 비밀번호나 토큰을 저장하지 않아요. 로그인은 agy 가 맡아요.
- 님블 도구 프록시는 `127.0.0.1` 에서만 듣고, 실행할 때마다 새로 만든 무작위 값을 주소에 넣어요.
- 사용량은 이 PC 에서 도는 agy 프로세스에 물어서 읽어요.

## 시험

```sh
node test/unit.mjs        # 네트워크 없이 돌아요
node test/smoke.mjs       # 실제 agy 로 도구, 생각, 취소, 이어서 하기를 봐요
node test/proxy-agy.mjs   # 실제 agy 에서 프록시를 거쳐 가짜 님블 MCP 까지 봐요
```

## 구조

| 파일 | 하는 일 |
| --- | --- |
| `dist/agent.js` | 백엔드 모듈이에요. ACP `session/update` 를 님블 청크와 원본 기록 행으로 바꿔요. |
| `dist/acp.js` | `agy acp` 와 JSON-RPC 로 말해요. |
| `dist/models.js` | 모델 id(`antigravity-gemini:<모델>@<effort>`)를 agy 설정으로 넘겨요. |
| `dist/mcpProxy.js`, `dist/allowlist.js` | 님블 MCP 도구를 허용 목록으로 고르고 스키마를 줄여 넘겨요. |
| `dist/usage.js`, `dist/usageBackend.js` | 크레딧과 모델별 남은 양을 읽어요. |
| `dist/web.js` | 도구 없는 웹 Gemini 모델의 대화를 로컬 서버로 보내요. |
| `dist/index.js` | 렌더러예요. 중지 버튼, 턴 중간 기록 갱신, 사용량 패널, 설정 패널을 맡아요. |
