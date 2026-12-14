# CHAI Rune Windows x64

ZIP 전체를 쓰기 가능한 로컬 폴더에 풀고 CHAI.exe를 실행합니다. resources 아래의 실행 파일은 직접 실행하지 않습니다. 사용자 데이터는 data에 보관합니다.

## 사내 LiteLLM 연결

기본 모델 목록은 비어 있습니다. resources/enterprise/providers.json에 승인된 프록시와 실제 모델 별칭을 지정하고 재시작합니다. 아래 주소와 이름은 예시입니다.

```json
{"schemaVersion":1,"default":{"providerID":"litellm","modelID":"model-alias"},"providers":[{"id":"litellm","baseURL":"https://proxy.example.invalid/v1","models":[{"id":"model-alias"}]}]}
```

인증이 필요한 경우 조직의 비밀 관리 도구에서 CHAI.exe 실행 프로세스에만 CHAI_LITELLM_KEY를 제공합니다. 설정 파일과 명령줄에 키를 쓰지 않습니다. 키를 제공하기 전에 프록시 주소를 확인합니다.

## 브라우저 제어

조직 정책에서 허용할 때만 전용 브라우저 프로필에서 resources/browse/guide.html을 열고 extension 폴더를 로드합니다. resources/browse/pair.cmd를 실행해 브라우저를 연결합니다. 표시된 MCP 설정을 대상 프로젝트의 opencode.jsonc에 병합한 뒤 재시작합니다. 페어링 코드는 공유하지 않습니다.
