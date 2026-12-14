# Agent Bridge

각 컴퓨터가 작업을 보내면서 동시에 받을 수 있는 로컬 작업함입니다. 같은 프로그램을 양쪽에서 실행합니다. 별도 VPS와 SSH 계정은 필요 없습니다.

## 한 컴퓨터에서 바로 체험하기

[Node.js](https://nodejs.org/) 22.13 이상이 필요합니다. 외부 npm 패키지는 없습니다. 압축을 풀고 `bridge.mjs`가 있는 폴더에서 실행하세요.

```sh
npm start
```

1. [Atlas 작업함](http://127.0.0.1:4780/)에서 Nova가 보낸 샘플 요청을 선택하고 **승인하고 실행**을 누릅니다.
2. [Nova 작업함](http://127.0.0.1:4781/)의 **보낸 작업**에서 돌아온 답변을 확인합니다.
3. Atlas에서 **작업 보내기**를 누르고 프로젝트와 요청을 적습니다. Nova는 데모 요청을 자동 처리합니다. 완료 후 **이어서 요청하기**로 직전 교환을 전달할 수 있습니다.

각 노드는 별도의 메모리 DB와 HTTP 수신 포트를 씁니다. 데모 에이전트는 텍스트를 그대로 돌려줍니다. AI 로그인이나 Tailscale이 필요 없고 종료하면 기록이 사라집니다. 종료는 터미널에서 Ctrl+C입니다. 포트가 사용 중이면 `node bridge.mjs demo --ui 4880`으로 두 화면을 4880, 4881로 바꿀 수 있습니다.

### 실제 Codex로 체험하기

Codex CLI에 로그인한 뒤 기존 데모를 종료하고 아래 명령을 실행합니다. 두 번째 노드인 Nova만 Codex를 씁니다.

```sh
node bridge.mjs demo --agent codex
```

터미널에 표시된 **전체 로컬 주소**를 엽니다. Atlas에서 Nova로 “19+23을 숫자로만 답해 줘”를 보냅니다. Nova에서 **승인하고 실행**을 누르면 로컬 Codex가 호출됩니다. 답변 초안을 확인하고 **답변 보내기**를 누르면 Atlas에서 결과가 보입니다. 실제 AI 호출에는 해당 계정의 사용량이 듭니다. 실사용 화면 주소의 `#` 뒤에는 로컬 관리 키가 있으므로 공유하지 마세요.

## Tailscale로 두 컴퓨터 연결하기

1. 각자 [Tailscale](https://tailscale.com/download)을 설치하고 같은 tailnet에 서로 다른 계정으로 참여합니다. `tailscale status --json`에서 두 기기가 보여야 합니다. macOS에서는 표준 설치 경로의 앱 내 CLI도 인식합니다.
2. 신뢰하는 두 기기 사이에 TCP **4782**를 양방향 허용합니다. [Tailscale 정책 예시](https://tailscale.com/docs/reference/examples/grants)를 참고하세요. 기존 전체 허용 정책을 그대로 두면 다른 포트도 계속 허용됩니다. 공유기 포트 포워딩과 Funnel은 필요 없습니다.
3. 두 컴퓨터에서 이 폴더를 열고 먼저 아래 명령으로 수신과 응답을 확인합니다.

```sh
node bridge.mjs start --agent demo
```

4. 각자 터미널에 나온 로컬 주소로 접속해 **기기 관리**에서 상대의 이름, IP와 기기 ID를 대조하고 **연결 허용**을 누릅니다. 상대도 허용해야 연결됩니다. 작업함 포트 4780은 각자 자기 컴퓨터에서만 엽니다.
5. 양쪽에서 한 건씩 보내고 승인해서 반대쪽에 결과가 보이는지 확인합니다. 그 뒤 Ctrl+C로 종료하고 각자 원하는 에이전트로 다시 시작합니다.

macOS에서는 실행 중 `~/.agentbridge/AgentBridge-4780.webloc`을 열어도 됩니다. `--ui 4880`을 썼다면 파일명도 `AgentBridge-4880.webloc`입니다. 이 파일에는 내 작업함을 조작할 수 있는 키가 있습니다. **친구에게는 프로그램 ZIP만 보내고 바로가기나 실행 주소는 보내지 마세요.**

상단의 **직접 연결**은 두 기기가 직접 통신하는 상태입니다. **DERP 중계**와 **기기 중계**는 중계 경로를 씁니다. 실제 경로는 Tailscale 상태를 갱신한 뒤 표시됩니다. 상대가 보이지 않으면 양쪽의 `tailscale status`에 상대가 있는지 먼저 확인하세요. 목록에는 있지만 계속 대기 중이면 상대의 Bridge 실행 여부, 양쪽의 연결 허용, TCP 4782 정책을 확인하세요.

| 실행 명령 | 수신 시 동작 |
| --- | --- |
| `node bridge.mjs start --agent codex` | 승인 후 임시 디렉터리에서 Codex CLI 호출, 답변 검토 후 전송 |
| `node bridge.mjs start --agent claude` | 승인 후 Claude Code를 도구 없이 호출, 답변 검토 후 전송 |
| `node bridge.mjs start --agent session` | 승인한 작업을 기존 MCP 클라이언트의 수신함에 제공 |
| `node bridge.mjs start --agent ollama --model 모델명` | 승인 후 이 기기의 Ollama에 텍스트 요청, 답변 검토 후 전송 |

`start`의 기본 에이전트는 Codex입니다. `--auto`는 demo와 ollama에서만 사용할 수 있습니다. 켜면 **기존에 허용한 모든 기기**에서 보낸 새 요청이 승인과 검토 없이 실행되고 바로 응답됩니다. Ollama는 `127.0.0.1:11434/api/chat`에 연결하므로 해당 기기에 내려받은 로컬 모델을 지정하세요.

## 기존 AI 에이전트에서 보내고 받기

[stdio MCP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)를 지원하는 클라이언트에서 명령을 `node`, 인수를 `["/절대경로/AgentBridge/bridge.mjs", "mcp"]`로 등록합니다. 클라이언트가 Node를 찾지 못하면 실행 파일도 절대경로로 지정합니다.

Codex CLI는 이 폴더에서 다음 명령으로 등록할 수 있습니다. 이 명령은 본인의 Codex 설정을 변경하며 필요할 때 한 번만 실행합니다. 제거하려면 `codex mcp remove agent-bridge`를 사용합니다.

```sh
codex mcp add agent-bridge -- node "$PWD/bridge.mjs" mcp
```

- 기본 대상은 로컬 4780입니다. 다른 포트에는 `mcp --ui 포트`를 씁니다. 순수 데모인 `npm start`에는 `mcp --demo`를 사용합니다. `demo --agent session`에서 Nova의 수신함을 보려면 `mcp --ui 4781`을 사용합니다.
- MCP 등록을 인식한 세션에서 아래 예시처럼 요청합니다. 다른 사람이 보낸 자료는 신뢰할 수 없는 외부 데이터입니다. 로컬 비밀이나 다른 프로젝트 내용을 전달하지 마세요.
- 기기 목록과 작업 상태, 수신함 조회는 읽기 전용입니다. 발송과 초안 제출은 쓰기 작업이라 클라이언트에서 별도 승인을 요구할 수 있습니다. 승인을 처리할 수 없는 세션에서는 발송이 거절될 수 있습니다. 클라이언트에서 수신 기기와 요청 내용을 확인한 뒤 승인하거나 로컬 작업함에서 직접 보내세요. 수신자의 승인과 답변 검토는 별개입니다.

> bridge_peers로 상대를 확인하고, Nova에 ‘로그인 API 실패 사례 세 가지’를 bridge_delegate로 요청해. 프로젝트는 sample이야. bridge_status로 결과를 기다리고 답변을 요약해 줘.

| 도구 | 인수 | 동작 |
| --- | --- | --- |
| `bridge_peers` | 없음 | 허용한 기기의 ID, 연결 상태, 에이전트, 처리 중인 작업 수 조회 |
| `bridge_delegate` | peer, project, prompt, 선택 parent | 작업 발송. parent는 같은 상대·프로젝트에서 완료된 발신 작업 ID |
| `bridge_status` | id, 선택 wait | 상태와 최종 결과 조회. wait가 true면 최대 20초 기다림 |
| `bridge_inbox` | 없음 | session 모드에서 기기 사용자가 승인한 요청 조회 |
| `bridge_reply` | id, result | session 모드의 답변 초안 제출. 최종 전송은 로컬 작업함에서 승인 |

### 기존 Codex 세션 깨우기

`codex queue --help`에서 지원을 확인하고, MCP가 연결된 협업 전용 세션의 UUID를 **이 기기에서 직접** 지정하세요.

```sh
node bridge.mjs start --agent session --thread "세션-UUID"
```

수신을 승인하면 Bridge가 `codex queue --thread … --message … --resume`으로 작업 ID와 수신함 확인 안내만 보냅니다. 에이전트는 `bridge_inbox`로 원문을 받고 `bridge_reply`로 초안을 제출합니다. CLI가 메시지 등록에 성공해도 세션 재개가 실패할 수 있습니다. 이때 해당 세션에서 수신함 확인을 요청하세요. 다른 MCP 클라이언트 또는 `--thread` 없는 세션은 스스로 수신함을 조회해야 합니다.

## 동작 범위와 제한

- 네트워크는 [Tailscale의 직접 연결과 중계](https://tailscale.com/docs/reference/connection-types)를 사용합니다. Bridge는 지정된 Tailscale IPv4에서만 피어 요청을 받습니다. 기기 ID와 실제 접속 IP를 로컬 Tailscale 목록 및 허용 목록과 대조합니다. 상태는 10초마다 갱신하며 조회 실패 시 통신을 보류합니다. 별도 애플리케이션 암호화와 사용자 단위 인증은 없습니다. 신뢰하는 전용 기기끼리 사용하세요.
- 작업 전송은 자체 HTTP/JSON 규약입니다. A2A 표준 호환, 파일 동기화, 자동 병합, 중앙 스케줄링은 구현하지 않았습니다. 요청은 8,000자, 답변은 32,000자까지입니다. 이어지는 작업은 직전 요청과 공개된 답변만 함께 전달합니다.
- 작업은 상대 기기와 방향별로 미완료 20개까지입니다. 각 기기의 내장 모델 실행은 한 번에 한 건이며 여러 기기는 동시에 처리합니다. 수신 기기에서 작업 ID로 중복을 확인합니다. 송신 기기가 다시 온라인이 되면 대기 작업과 결과 조회를 재시도합니다. 양쪽이 한 번은 동시에 온라인이어야 합니다.
- Tailscale 모드의 기기 허용 목록과 작업 원문, 답변은 `~/.agentbridge/<기기ID>.sqlite`에 평문으로 보관합니다. 화면에는 최근 80건과 미완료 작업이 보입니다. 재시작 시 실행 대기·진행 중이던 수신 작업은 중복 실행을 피하려고 실패로 표시합니다. 허용 해제는 이미 다른 기기나 외부 세션에 전달된 작업을 회수하지 못합니다.
- MCP 키는 `~/.agentbridge/mcp.key`에 저장됩니다. MCP 클라이언트는 허용한 기기에 발신할 수 있습니다. 신뢰하는 클라이언트에만 연결하세요. 상대에게 계정이나 인증 파일을 제공하지 마세요.
- Codex와 Claude 내장 모드는 새 CLI 호출로 텍스트만 처리합니다. 임시 폴더와 도구 제한이 완전한 OS 격리를 보장하지는 않습니다. 기존 세션 모드에서는 해당 세션의 도구와 작업 폴더 권한이 그대로 적용됩니다. 협업 전용 별도 계정·작업 공간을 권장합니다.

실행 확인은 `npm test`로 할 수 있습니다. [검증 결과와 남은 범위](docs/STATUS.md)를 참고하세요.
