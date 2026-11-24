# Gemini (agy) 님블 확장

Antigravity CLI(`agy acp`)를 님블의 에이전트 제공자로 띄워요. 웹 검색, 파일 읽기와 고치기, 님블 도구(허용 목록 35개)를 쓸 수 있어요. 님블 코어는 고치지 않아요.

## 설치

1. agy 를 설치하고 `agy` 로 한 번 로그인하세요.
2. 일반 PowerShell 에서 설치 스크립트를 실행하세요.

   ```powershell
   C:\_PLM\scripts\nimbalyst\install-agy-gemini.ps1 -Source <이 폴더>
   ```

3. 님블을 다시 시작하세요. 첫 사용 때 백엔드 동의 창이 뜨면 허용하세요.

빌드는 없어요. `dist/` 가 소스예요.

## 쓰는 법

- 모델 선택 창에서 `Antigravity (agy)` 아래 모델을 고르세요. Gemini 4, Orchestrator, Claude Opus·Sonnet 5.5, GPT-OSS 120B 가 있어요. 이름의 High·Medium·Low 가 agy 의 생각 수준(`thought_level`)이에요.
- 설정의 Antigravity (agy) 화면에서 체크한 모델만 모델 선택 창에 나와요. 님블 본체는 확장 모델을 manifest 목록 그대로 보여 주므로, 체크를 바꾸면 `manifest.json` 의 `models` 를 다시 써요(전체 목록은 `dist/index.js` 의 `FAMILIES`). 그래서 저장소의 manifest.json 이 바뀐 채로 보일 수 있어요.
- 사용량은 왼쪽 버튼 줄의 "Gemini (agy) 사용량" 아래 패널과 설정의 Gemini (agy) 화면에서 봐요. 배지는 Gemini 모델 중 가장 많이 쓴 모델의 사용량(%)이에요.
- 설정에서 도구 실행 권한을 "모두 허용" 이나 "읽기만 허용" 으로 고를 수 있어요. 님블의 권한 창은 뜨지 않아요.
- 님블이 MCP 엔드포인트 파일(`mcp-endpoint.json`)을 쓰지 않았으면, 님블 도구 없이 진행하고 답 첫 줄에 알려요.

## 시험

```sh
node test/unit.mjs        # 네트워크 없이
node test/smoke.mjs       # 실제 agy: 도구, 생각, 취소, 이어서 하기
node test/proxy-agy.mjs   # 실제 agy -> 프록시 -> 가짜 님블 MCP
```

## 구조

| 파일 | 하는 일 |
|---|---|
| `dist/agent.js` | 백엔드 모듈. ACP `session/update` 를 님블 청크와 원본 기록 행으로 바꿔요 |
| `dist/acp.js` | `agy acp` JSON-RPC 클라이언트 |
| `dist/models.js` | 모델 id(`antigravity-gemini:<모델>@<effort>`)를 `set_config_option` 으로 넘겨요 |
| `dist/mcpProxy.js`, `dist/allowlist.js` | 님블 MCP 허용 목록 프록시와 스키마 줄이기 |
| `dist/usage.js` | `GetUserStatus` 로 크레딧과 모델별 남은 양을 읽어요 |
| `dist/index.js` | 렌더러: 중지 버튼 우회, 사용량 패널, 설정 패널 |
