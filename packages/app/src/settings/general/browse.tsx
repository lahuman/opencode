import { Button } from "@opencode/ui/button"
import { createSignal, onMount } from "solid-js"
import { EnterpriseDialog } from "@/providers/enterprise/presentation"
import { usePlatform } from "@/runtime/platform/platform"

export function BrowseDialog() {
  const api = usePlatform().enterprise!
  const [busy, setBusy] = createSignal(false)
  const [status, setStatus] = createSignal("확인 중")
  const [note, setNote] = createSignal("")

  async function run(action: "folder" | "pair" | "status") {
    setBusy(true)
    setNote("")
    await api.browse(action).then(
      (connected) => {
        if (action === "status") setStatus(connected ? "연결됨" : "연결되지 않음")

        if (action === "pair") setNote("별도 창에서 일회용 코드를 확인하세요. 연결 후 상태를 새로고침하세요.")
      },
      () => {
        if (action === "status") setStatus("확인 실패")
        setNote("resources\\browse 폴더와 실행 권한을 확인하세요.")
      },
    )
    setBusy(false)
  }

  onMount(() => void run("status"))

  return (
    <EnterpriseDialog size="large" title="브라우저 제어 (MCP)" description="CHAI · OpenCode Browse 오프라인 설치">
      <div class="flex flex-col items-start gap-4 px-5 pb-5 text-14-regular">
        <div class="flex items-center gap-3">
          <span role="status">브라우저 확장 연결 상태 · {status()}</span>
          <Button disabled={busy()} onClick={() => void run("status")}>상태 새로고침</Button>
        </div>
        <p>모든 사이트에 접근할 수 있는 확장입니다. 조직에서 허용한 전용 프로필에서만 사용하세요.</p>
        <p>1. Chrome 또는 Edge 확장 관리에서 개발자 모드를 켜고 ‘압축해제된 확장 프로그램 로드’로 아래 폴더를 선택하세요.</p>
        <Button disabled={busy()} onClick={() => void run("folder")}>확장 폴더 열기</Button>
        <p>2. 페어링을 실행하고 표시된 JSON을 프로젝트의 opencode.jsonc에 병합하세요. 확장 옵션에서 Advanced → Pairing code에 일회용 코드를 입력하고 Connect를 누르세요.</p>
        <Button disabled={busy()} onClick={() => void run("pair")}>페어링 실행</Button>
        <p role="alert">{note()}</p>
        <p>3. CHAI를 다시 시작한 후 프로젝트의 MCP 목록에서 browse 연결을 확인하세요. 위 상태는 로컬 브라우저와 확장의 연결을 표시합니다.</p>
      </div>
    </EnterpriseDialog>
  )
}
