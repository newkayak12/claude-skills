# aws — 한국어

[English](README.md) · **한국어**

AWS CLI를 읽기 전용으로 씁니다. MCP 서버 하나(`readonly-aws`)에 도구 다섯 개(`profile`, `profile_save`,
`login`, `logout`, `query`)가 있고, 스킬 네 개가 이를 움직입니다. macOS 전용입니다. AWS CLI 2.32 이상이면 브라우저로
로그인합니다(`aws login`: 콘솔 사용자 이름, 비밀번호, MFA를 브라우저에 입력하고, 임시 자격 증명은 CLI가 알아서 갱신하며 `~/.aws`가
아닌 서버 전용 폴더에 둡니다). 그보다 오래된 CLI는 IAM 액세스 키 ID와 시크릿, 선택 MFA 세션을 쓰고, 콘솔 로그인 항목은 거절합니다.
역할(AssumeRole)은 지원하지 않습니다.

| 스킬 | 하는 일 |
|---|---|
| `aws:login` | 프로필에 사용자 이름과 비밀번호를 넣습니다(프로필에 없는 것만 묻습니다). 서버가 1Password에서 읽고, 없으면 macOS 숨김 입력 창으로 받아 Keychain에 넣습니다. `sts get-caller-identity`로 시험합니다. |
| `aws:logout` | 프로필의 캐시된 세션을 로컬에서 지웁니다. `forget: true`면 저장된 사용자 이름과 비밀번호도 지웁니다. |
| `aws:profile` | 프로필을 만들거나 고치고(이름, 계정, 리전, MFA 일련번호, 1Password 참조; 사용자 이름과 비밀번호는 아님), 모든 프로필을 계정, 비밀번호 출처, 세션 만료와 함께 보여주거나 활성 프로필을 바꿉니다. |
| `aws:query` | 읽기 전용 AWS CLI 호출 하나를 실행합니다. 답마다 프로필, 계정, 리전을 밝힙니다. |

```
dev(ap-northeast-2)로 로그인하고 EC2 인스턴스 목록 보여줘.
```

## 프로필

사용자 이름과 비밀번호보다 먼저 만듭니다. `profile_save`에 이름(`[a-z0-9_-]{1,32}`)과 리전, 선택으로 12자리 계정, `label`,
MFA 일련번호, 1Password `vault`/`item`/`otp_item`을 넘깁니다. 프로필은 여러 개 둘 수 있고, 이름 없는
`profile`은 전부(활성 표시 포함) 보여주며 `profile <이름>`은 전환합니다. 빠진 필드는 저장된 값 그대로이고
`null`은 지웁니다.

## 로그인

- **프로필**: `login <이름>`은 저장된 필드를 쓰고 없는 것만 한 번에 하나씩 묻습니다(이름 → 계정 → 리전 →
  MFA 일련번호; 사용자 이름, 비밀번호, MFA 코드는 1Password나 입력 창으로). 계정이 저장돼 있으면 다른 계정의 사용자 이름과 비밀번호는 거부합니다.
  `label` 기본값은 계정 ID입니다.
- **1Password**: `vault`와 `item`을 넘기면 서버가 `username`, `password` 필드만(대소문자 무시)
  `op item get`으로 읽습니다. MFA 일련번호가 있으면 일회용
  코드를 `otp_item`(같은 vault의 다른 항목)이 있으면 거기서, 없으면 `item`에서 `op item get --otp`로
  읽습니다. 참조만 저장합니다.
- **숨김 입력 창**(1Password 항목이 없을 때): 사용자 이름과 비밀번호를 macOS 숨김 입력 창에 입력하면
  Keychain 서비스 `readonly-aws`, 계정 `<profile>`에 저장됩니다. 이를 인자로 받는 도구가 없어 대화를
  거치지 않습니다. 입력 창이 취소되거나 실패하면 답이 `aws:profile`로 1Password vault와 item을 저장한 뒤
  다시 로그인하거나, 다시 시도해 입력 창에 입력하라고 안내합니다.
- **MFA(선택)**: `mfa_serial`을 넘기면(프로필 파일에 저장) 로그인이 `sts get-session-token`을
  **129600초(36시간)**, 즉 IAM 사용자 최대로 요청합니다. 거부되면 43200, 그다음 3600으로 낮춥니다.
  돌려받은 `Expiration`을 항상 보여줍니다. 세션은 Keychain 계정 `<profile>:session`에 캐시되고 만료되면
  조용히 갱신합니다. 30 s 구간 안에서 이미 쓴 TOTP 코드는 거부되며, 조용한 재로그인은 명확한 오류를
  내고 구간이 지난 뒤 한 번 다시 시도합니다.
- **MFA 일련번호 없음**: 저장된 사용자 이름과 비밀번호를 그대로 쓰며 `profile`은 만료를 `none`으로 보여줍니다.

## 로그아웃

캐시된 세션을 로컬에서 지우고 만료 시각을 알려줍니다. STS 토큰은 폐기할 수 없어 `Expiration`까지
유효합니다. `forget: true`는 저장된 사용자 이름과 비밀번호(또는 1Password 참조)도 지웁니다. MFA 일련번호가 없으면 세션이
없으므로 로그아웃이 그렇게 알려줍니다.

## 조회

- **한도**: 출력은 1 MiB에서 끊고, 호출마다 60 s 시간 제한이 있습니다.
- **기록**: 모든 호출이 `~/.config/aws-readonly-mcp/query.log`(권한 0600, 5 MB에서 롤링)에 명령
  형태만 남고 값은 적지 않습니다.
- **데이터 영역 읽기는 허용됩니다.** `lambda get-function-configuration`(환경 변수),
  `dynamodb get-item`, `logs get-log-events`, `athena get-query-results` 같은 `get-*`는 비밀이나
  데이터를 돌려줄 수 있습니다. 실제 한도는 IAM `ReadOnlyAccess` 정책이므로 IAM 사용자에게 이 정책만
  붙이길 권합니다. DB 행은 `database:query`로 갑니다.

### 읽기 전용 규칙

프롬프트가 아니라 서버가 거부합니다. 거부되면 `rejected [rule]: ...`가 돌아옵니다.

- **허용**: `describe-*`, `list-*`, `get-*`, `lookup-*`, `search-*`; `logs filter-log-events`; `sts get-caller-identity`;
  `s3://` URI를 준 `s3 ls`만.
- **거부**:
  - `secretsmanager get-secret-value`
  - `ssm get-parameter`, `get-parameters`, `get-parameters-by-path`, `get-parameter-history`의 `--with-decryption`
  - `kms decrypt`, `kms generate-data-key*`
  - `ls`를 뺀 고수준 `s3` 명령; `s3 presign`
  - `s3api get-object`, `get-object-torrent`, 출력 파일을 쓰는 모든 작업
  - `--output-file`
  - `lambda invoke`
  - `sts get-session-token`, `sts get-federation-token`
  - `eks get-token`
  - `ecr get-login-password`, `ecr get-authorization-token`
  - `ec2 get-password-data`
  - `--endpoint-url`, `--profile`, `--cli-input-*`
  - `--query`, `--max-items`, `--page-size`, `--no-paginate`, `--output json|text|table`을 뺀 모든 전역 플래그
  - `file://`, `fileb://`, `http://`, `https://`로 시작하는 인자 값

설치: `aws` CLI가 PATH에 있어야 하며, 없으면 서버가 'aws CLI not installed → aws:login installs it'라고 답하고 `aws:login`이 AWS CLI v2를 설치합니다(brew, 없으면 공식 pkg; 비밀번호를 물을 수 있음). `op`는 1Password 로그인에만
필요합니다. 플러그인이 묶인 파일 하나로 `plugin:aws:readonly-aws`를 띄우므로 설치에 npm도 네트워크도
필요 없습니다.

0.2.2: Codex에서도 같은 서버와 스킬을 씁니다(`.codex-plugin/plugin.json`).
0.2.3: 로그인 안내가 "access key" 대신 "사용자 이름"과 "비밀번호"라고 말합니다. 숨김 입력창에서 취소를 누르면 "Hidden-answer dialog failed" 대신 취소로 처리됩니다.
0.3.1: 실제 서버에서도 브라우저 로그인(`aws login`)을 씁니다. 0.3.0은 서버에서 액세스 키 입력창으로 빠졌습니다.
0.3.2: MFA serial이나 1Password 항목이 있는 프로필(인자나 저장값)은 `aws login`을 지원하는 CLI에서도 액세스 키 방식을 씁니다.
0.3.3: 1Password 항목의 username이 콘솔 이메일(AKIA/ASIA가 아님)이면 키를 `access key id`, `secret access key` 필드에서 읽습니다.
0.3.4: 1Password가 없으면 키 파일 `~/.config/aws-readonly-mcp/keys/<profile>`(`aws_access_key_id`, `aws_secret_access_key`)을 읽어 Keychain에 넣고 지웁니다. aws:login은 `op`가 있으면 1Password 필드를, 없으면 키 파일을 안내합니다.
0.4.0: 만료된 세션, 실패한 브라우저 로그인, 자격 증명·권한 오류가 각각 다음 할 일(어떤 aws:login을 돌릴지, 어떤 권한이 없는지)을 알려 줍니다.
