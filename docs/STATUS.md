# 검증 기록

## 2026-12-15 · Agent Bridge 0.1.0

- 개발 경계는 `Tools/AgentBridge`의 독립 Git 저장소입니다. Node.js 22.22.2, macOS arm64에서 확인했습니다. 설치된 앱, Tailscale 설정, Codex 전역 MCP 설정은 변경하지 않았습니다.
- `python3 _운영/tools/check_roots.py`에서 Agent Bridge가 PASS로 표시됐습니다. 최초 커밋 전에는 HEAD가 없어서 실패했고 첫 커밋 후 다시 검사한 결과 49건 통과, 기존 보존 항목 2건, 오류 0건입니다.
- `npm start`로 두 노드를 한 프로세스 안에 띄웠습니다. 127.0.0.1에서 서로 다른 포트와 DB로 실제 HTTP 요청을 주고받았습니다. Atlas와 Nova에서 반대 방향의 대기·완료 상태를 확인했습니다.
- `npm test` 기본 검사 11건이 통과했습니다. 두 노드 동시 송수신, 수신 거절, 초안 비공개, 승인한 답변만 전달, 후속 문맥, 중복 ID, 형식 및 대기열 크기, 연결 해제·복구, SQLite 재시작, MCP 자식 프로세스 간 위임 및 역할 구분을 포함합니다. Tailscale 상태는 합성 입력, Ollama 응답과 Codex 기존 세션 알림은 대역을 사용했습니다.
- 실사용량이 드는 선택 검사 두 개는 기본 실행에서 제외합니다. `BRIDGE_LIVE=codex node --test --test-name-pattern='optional live codex'`를 별도로 실행했습니다. Codex CLI 0.170.0이 수신 기기에서 19+23에 42로 답했고 검토 중에는 송신자에게 답변이 노출되지 않았습니다. 전송 후 송신자에게 42가 도착했습니다.
- `node --check`로 CLI, 라이브러리, 브라우저 스크립트, 테스트의 구문을 확인했습니다. Node 22의 내장 SQLite 실험 기능 경고가 stderr에 표시됩니다.
- 실제 발신 Codex에서 MCP 읽기 전용 도구 표시를 구분한 후 `bridge_peers`로 Nova를 조회했습니다. 이어서 `bridge_delegate`는 쓰기 권한이 필요해 승인할 수 없는 비대화형 세션에서 거절됐습니다. 발신과 수신 모두가 실제 Codex인 무인 왕복은 확인되지 않았습니다. 테스트 MCP 클라이언트의 발송과 실제 Codex 수신은 각각 통과했습니다.

## 확인하지 못한 범위

- 이 컴퓨터에는 Tailscale이 설치돼 있지 않습니다. `node bridge.mjs start`가 설치 안내 후 종료되는 동작을 확인했습니다. 서로 다른 컴퓨터의 직접 연결·DERP 중계·방화벽은 확인하지 못했습니다.
- Claude Code 로그인과 로컬 Ollama 모델이 없어 두 모델의 실제 추론은 확인하지 못했습니다. 사용 중인 개인 대화에 알림을 보내지 않았습니다.
- 격리 Playwright MCP가 승인 정책으로 실행되지 않아 실제 브라우저의 렌더링과 클릭 동작은 검증하지 못했습니다. 사용자 데스크톱과 기존 브라우저는 사용하지 않았습니다.
