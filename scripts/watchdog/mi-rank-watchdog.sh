#!/bin/zsh
# 순위 수집 워치독. 한 틱(10분)에 두 가지 일을 하고, 확장 등록 버전을 보고한다.
# (i) 수집 장애 감시·Chrome 재기동 — 공개 집계 엔드포인트
#     (/api/rank-collection-health)의 queue/worker 신호를 판정하고, 장애가 30분 이상
#     연속으로 관측될 때만 Chrome 을 정상 종료 후 다시 연다. 한 연속 장애에는 1회만
#     시도하고 강제 종료 폴백은 없다. commit 정체는 서버/DB 진단 대상이라 재기동하지 않는다.
# (ii) 저장소 대비 설치 사본 드리프트 점검·자가 복구 — Application Support 사본이
#     저장소보다 뒤처졌는지 14개 파일 해시로 대조하고, 게이트를 모두 통과할 때만
#     설치기를 다시 돌려 사본을 스스로 되살린다.
# (iii) 보고만(1.1.34) — 수집 프로필 Secure Preferences 에 등록된 확장 서비스 워커
#     버전을 디스크 manifest 버전과 대조해 extension_sw_current/extension_sw_stale 을
#     남긴다(아래 extension_sw_registration_pass 주석).
# (iv) 화면 알림(2026-12-23) — 이 맥에서 사람이 풀어야 하는 두 가지만 맥 알림으로 띄운다.
#     ① 수집 확장이 꺼짐(extension_disabled) ② 순위 저장이 2시간 이상 없음(commit_gap).
#     12-04 정지 때 이 스크립트는 64시간 동안 326번 기록만 하고 아무에게도 말하지 않았다.
#     같은 종류는 3시간에 한 번만 띄우고, 풀리면 다음 사고에 바로 띄우도록 기록을 지운다.
# 판정을 내린 모든 분기는 반드시 한 줄을 로그로 남긴다. 다만 동기화 원본이 설정된
# 적 없는 기계에서는 (ii) 가 아무 줄도 남기지 않고 조용히 건너뛴다.
set -euo pipefail
umask 077

USER_HOME="${HOME:-/Users/$(/usr/bin/id -un)}"
SUPPORT_DIRECTORY="${USER_HOME}/Library/Application Support/MomentInsight"
SCHEDULER_CONFIG_PATH="${SUPPORT_DIRECTORY}/naver-shopping-chrome-scheduler.conf"
WATCHDOG_CONFIG_PATH="${SUPPORT_DIRECTORY}/mi-rank-watchdog.conf"
STATE_PATH="${SUPPORT_DIRECTORY}/mi-rank-watchdog.state"
LOG_DIRECTORY="${USER_HOME}/Library/Logs/MomentInsight"
LOG_PATH="${LOG_DIRECTORY}/mi-rank-watchdog.log"

PRODUCTION_HEALTH_URL="https://insight.momentlabs.co.kr/api/rank-collection-health"
STALL_REQUIRED_SECONDS=1800
RESTART_COOLDOWN_SECONDS=10800
CURL_MAX_SECONDS=15
QUIT_SETTLE_SECONDS=8
LOG_MAX_BYTES=1048576
DRY_RUN="${MI_RANK_WATCHDOG_DRY_RUN:-0}"
SYNC_COOLDOWN_SECONDS=10800
SYNC_INSTALL_TIMEOUT_SECONDS=180
SYNC_FETCH_TIMEOUT_SECONDS=60
RUNTIME_COPY_PATH="${SUPPORT_DIRECTORY}/NaverShoppingBridge"
SYNC_CONF_PATH="${SUPPORT_DIRECTORY}/mi-rank-runtime-sync.conf"
SYNC_DISABLED="${MI_RANK_WATCHDOG_SYNC_DISABLED:-0}"
# 확장 id 는 manifest.json 의 key 로 정해진다(윈도우 업데이터의 $extensionId 와 같다.
# 테스트가 key 에서 다시 계산해 대조한다).
EXTENSION_ID="pflggephankeefaeoaafkmggampnaefm"
EXTENSION_SW_LAST_PATH="${SUPPORT_DIRECTORY}/mi-extension-sw.last"
EXTENSION_SW_PROBE_TIMEOUT_SECONDS=5
NOTIFY_STATE_PATH="${SUPPORT_DIRECTORY}/mi-rank-watchdog.notify"
NOTIFY_REPEAT_SECONDS=10800
NOTIFY_TIMEOUT_SECONDS=10
# 네이버 확인 요구 뒤에는 원래 60~70분을 쉰다. 앞선 저장까지 더하면 정상 범위의 공백이 최대
# 96분이었다(2026-10-04~12-23 실측). 그보다 긴 120분부터 "사람이 볼 일"로 본다.
NOTIFY_COMMIT_GAP_MINUTES=120
NOTIFY_CLEAR_MINUTES=45

# 아래 14개는 scripts/install-naver-shopping-chrome-bridge.mjs 의 RUNTIME_FILES 를
# 그대로 옮긴 것이다. 구성원과 순서가 그 목록과 같아야 한다(테스트가 설치기 소스를
# 파싱해 이 배열과 1:1 로 대조한다). 설치기에 파일이 늘면 여기도 같이 늘려야 한다.
RUNTIME_SYNC_FILES=(
  "scripts/run-naver-shopping-native-host.sh"
  "scripts/run-naver-shopping-chrome-scheduler.sh"
  "scripts/naver-shopping-native-host.mjs"
  "scripts/naver-shopping-native-host-core.mjs"
  "scripts/naver-shopping-local-worker.mjs"
  "src/server/local-worker-auth.mjs"
  "src/server/security.mjs"
  "src/server/handlers/naver-shopping-rank.mjs"
  "src/server/naver-shopping/local-worker-contract.mjs"
  "src/server/naver-shopping/source-status.mjs"
  "src/server/naver-shopping/provider-runtime.mjs"
  "src/server/naver-shopping/mobile-top-fallback.mjs"
  "tools/naver-shopping-rank-collector/src/contract.mjs"
  "tools/naver-shopping-rank-collector/src/provider.mjs"
)

/bin/mkdir -p "${LOG_DIRECTORY}"
/bin/chmod 700 "${LOG_DIRECTORY}"
if [[ -f "${LOG_PATH}" ]]; then
  LOG_BYTES="$(/usr/bin/stat -f '%z' "${LOG_PATH}" 2>/dev/null || print 0)"
  if [[ "${LOG_BYTES}" =~ '^[0-9]+$' ]] && (( LOG_BYTES > LOG_MAX_BYTES )); then
    /bin/mv -f "${LOG_PATH}" "${LOG_PATH}.1"
    /bin/chmod 600 "${LOG_PATH}.1"
  fi
fi
/usr/bin/touch "${LOG_PATH}"
/bin/chmod 600 "${LOG_PATH}"

log_event() {
  /bin/date -u '+%Y-%m-%dT%H:%M:%SZ' | /usr/bin/tr -d '\n' >> "${LOG_PATH}"
  print -r -- " $1" >> "${LOG_PATH}"
}

# ── 상태 읽기 ────────────────────────────────────────────────
# 찢어진 상태 파일이 "영원히 정체"로 읽히면 안 된다. 파싱 불가 줄은 무시하고 0 을 쓴다.
# 키가 두 개뿐인 옛 상태 파일도 그대로 읽혀야 한다(last_sync_at 과
# recovery_attempted 는 0 이 된다).
STALLED_SINCE=0
LAST_RESTART_AT=0
LAST_SYNC_AT=0
RECOVERY_ATTEMPTED=0
if [[ -f "${STATE_PATH}" ]]; then
  STATE_LINES=("${(@f)$(/bin/cat "${STATE_PATH}")}")
  for STATE_LINE in "${STATE_LINES[@]}"; do
    if [[ "${STATE_LINE}" =~ '^stalled_since=[0-9]+$' ]]; then
      STALLED_SINCE="${STATE_LINE#stalled_since=}"
    elif [[ "${STATE_LINE}" =~ '^last_restart_at=[0-9]+$' ]]; then
      LAST_RESTART_AT="${STATE_LINE#last_restart_at=}"
    elif [[ "${STATE_LINE}" =~ '^last_sync_at=[0-9]+$' ]]; then
      LAST_SYNC_AT="${STATE_LINE#last_sync_at=}"
    elif [[ "${STATE_LINE}" =~ '^recovery_attempted=[01]$' ]]; then
      RECOVERY_ATTEMPTED="${STATE_LINE#recovery_attempted=}"
    fi
  done
fi

write_state() {   # $1=stalled_since $2=last_restart_at $3=last_sync_at $4=recovery_attempted
  if [[ "${DRY_RUN}" == "1" ]]; then
    log_event "dry_run state_write_skipped stalled_since=$1 last_restart_at=$2 last_sync_at=$3 recovery_attempted=$4"
    return 0
  fi
  local temp
  /bin/mkdir -p "${SUPPORT_DIRECTORY}"
  temp="$(/usr/bin/mktemp "${SUPPORT_DIRECTORY}/mi-rank-watchdog.state.XXXXXX")"
  /usr/bin/printf 'stalled_since=%s\nlast_restart_at=%s\nlast_sync_at=%s\nrecovery_attempted=%s\n' \
    "$1" "$2" "$3" "$4" > "${temp}"
  /bin/chmod 600 "${temp}"
  /bin/mv -f "${temp}" "${STATE_PATH}"
}

# ── 맥 화면 알림 ─────────────────────────────────────────────
# 상태 파일은 "종류=마지막으로 띄운 시각" 줄뿐이다. 정체 상태 파일(STATE_PATH)과 섞지 않는다 —
# 그 파일의 네 키는 재기동 판단의 재료라 알림 때문에 다시 쓰이면 안 된다.
notify_last_at() {   # $1=종류
  local LAST=""
  LAST="$(/usr/bin/sed -n -E "s/^$1=([0-9]+)\$/\1/p" "${NOTIFY_STATE_PATH}" 2>/dev/null | /usr/bin/tail -n 1)" || LAST=""
  [[ "${LAST}" =~ '^[0-9]+$' ]] || LAST=0
  print -r -- "${LAST}"
}

notify_record() {   # $1=종류 $2=시각(0 이면 기록을 지운다)
  local TEMP="" KEEP_STATUS=0
  TEMP="$(/usr/bin/mktemp "${NOTIFY_STATE_PATH}.XXXXXX" 2>/dev/null)" || return 0
  if [[ -f "${NOTIFY_STATE_PATH}" ]]; then
    # 상태 1 은 "남는 줄 없음"이라 정상이다. 2 이상은 읽기 실패 — 다른 종류의 기록을 지우지 않게 원본을 둔다.
    /usr/bin/grep -v "^$1=" "${NOTIFY_STATE_PATH}" > "${TEMP}" 2>/dev/null
    KEEP_STATUS=$?
    if (( KEEP_STATUS > 1 )); then
      /bin/rm -f "${TEMP}"
      return 0
    fi
  fi
  if (( $2 > 0 )); then
    print -r -- "$1=$2" >> "${TEMP}" || { /bin/rm -f "${TEMP}"; return 0 }
  fi
  /bin/chmod 600 "${TEMP}" 2>/dev/null
  /bin/mv -f "${TEMP}" "${NOTIFY_STATE_PATH}" 2>/dev/null || /bin/rm -f "${TEMP}"
  return 0
}

notify_owner() {   # $1=종류 $2=제목 $3=내용
  setopt localoptions
  set +e
  local LAST="" NOTIFY_NOW=""
  NOTIFY_NOW="$(/bin/date '+%s')"
  LAST="$(notify_last_at "$1")"
  # 시계가 뒤로 가서 LAST 가 미래면 다시 띄운다(조용해지는 쪽으로 틀리지 않는다).
  if (( LAST > 0 && NOTIFY_NOW >= LAST && NOTIFY_NOW - LAST < NOTIFY_REPEAT_SECONDS )); then
    return 0
  fi
  if [[ "${DRY_RUN}" == "1" ]]; then
    log_event "dry_run owner_notify_would_send kind=$1"
    return 0
  fi
  # 내용은 인자로 넘긴다 — 따옴표가 섞여도 스크립트 문장이 되지 않는다. 알림 서비스가 답하지 않아도
  # 아래 재기동 판단이 밀리지 않도록, 확장 점검과 같은 kill -0 방식으로 정해진 시간만 기다린다.
  local NOTIFY_PID=0 NOTIFY_WAITED=0
  /usr/bin/osascript \
    -e 'on run argv' \
    -e 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Basso"' \
    -e 'end run' "$2" "$3" >/dev/null 2>&1 &
  NOTIFY_PID=$!
  while (( NOTIFY_WAITED < NOTIFY_TIMEOUT_SECONDS )); do
    kill -0 "${NOTIFY_PID}" 2>/dev/null || break
    /bin/sleep 1
    NOTIFY_WAITED=$(( NOTIFY_WAITED + 1 ))
  done
  if kill -0 "${NOTIFY_PID}" 2>/dev/null; then
    # 기다리지 않는다 — 종료 요청까지 무시하는 프로세스를 wait 하면 여기서 다시 붙잡힌다.
    kill "${NOTIFY_PID}" 2>/dev/null
    log_event "owner_notify_failed kind=$1 reason=timeout"
    return 0
  fi
  if wait "${NOTIFY_PID}" 2>/dev/null; then
    log_event "owner_notified kind=$1"
    notify_record "$1" "${NOTIFY_NOW}"
  else
    log_event "owner_notify_failed kind=$1 reason=refused"
  fi
  return 0
}

notify_clear() {   # $1=종류. 풀렸으니 다음 사고에는 3시간을 기다리지 않고 바로 띄운다.
  setopt localoptions
  set +e
  [[ "${DRY_RUN}" == "1" ]] && return 0
  [[ "$(notify_last_at "$1")" == "0" ]] && return 0
  notify_record "$1" 0
  return 0
}

# 30분 임계는 신뢰 가능한 연속 관측이어야 한다. 네트워크/본문/제어면 관측이 끊기면
# 정체 시계만 지운다. 이미 실행한 복구 latch 는 명시적인 ok:true 건강 관측 전까지
# 보존해야 간헐적인 관측 장애가 같은 사고를 새 사고로 둔갑시키지 못한다.
reset_recovery_observation() {
  if (( STALLED_SINCE > 0 )); then
    write_state 0 "${LAST_RESTART_AT}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
  fi
}

# ── 수집 진행 중 판정(드리프트 경로와 정체 재기동 경로가 함께 쓰는 단 하나의 구현) ──
# 참이면(return 0) "지금 이 맥이 순위 수집을 돌리고 있다"는 뜻이다. 두 경로가 이 판정을
# 각자 구현하면 한쪽만 고쳐져 "드리프트는 피하는데 재기동은 수집을 죽이는" 비대칭이
# 생기므로 구현은 여기 하나뿐이고 두 호출자가 같은 함수를 부른다.
#
# 신호 (1) 네이티브 호스트 프로세스. 확장이 chrome.runtime.connectNative 로 포트를
# 열고 있는 동안에만 존재한다
# (tools/naver-shopping-chrome-extension/service-worker.js:816, :530 주석).
# 프로세스 argv 에는 상대 경로가 들어가므로 반드시 파일명만으로 맞춰야 한다.
#
# 신호 (2) 워커 잠금. moment-insight-n-shopping-worker.lock 은 owner.json 을 담은
# 디렉터리다(scripts/naver-shopping-local-worker.mjs:540-551). :638 에서 claim-lane
# 이전에 잠그고 :1149 에서 release-lane 이후에 푸므로 잠금 구간이 리스 구간을 완전히
# 포함한다 — 잠금이 없으면 이 맥은 리스를 쥐고 있지 않다(안전한 방향의 판정이다).
# LaunchAgent 의 TMPDIR 이 Chrome 자식 프로세스와 다른 /var/folders 경로로 풀릴 수
# 있어 후보 세 곳을 차례로 본다. 죽은 소유자의 잠금은 최대 8시간
# (DEFAULT_LOCK_STALE_MS, :24) 남을 수 있으므로, 디렉터리가 있고 owner.json 의 pid
# 가 살아 있을 때만 유효한 잠금으로 친다.
#
# fail-safe 방향은 "거짓"이다. 판정 재료를 하나도 못 읽으면 수집 중이 아니라고 답한다 —
# 이 함수가 참을 남발하면 드리프트 복구도 정체 재기동도 영원히 멈추기 때문이다.
# 어떤 단계가 실패해도 셸이 통째로 죽지 않도록 함수 안에서 errexit 를 끈다
# (setopt localoptions 로 옵션 변경은 반환 시 자동으로 되돌아간다).
collection_in_progress() {
  setopt localoptions
  set +e

  if /usr/bin/pgrep -f 'naver-shopping-native-host\.mjs' >/dev/null 2>&1; then
    return 0
  fi

  local DARWIN_TEMP_DIRECTORY=""
  DARWIN_TEMP_DIRECTORY="$(/usr/bin/getconf DARWIN_USER_TEMP_DIR 2>/dev/null)" || DARWIN_TEMP_DIRECTORY=""
  local -a LOCK_ROOTS=()
  if [[ -n "${TMPDIR:-}" ]]; then
    LOCK_ROOTS+=("${TMPDIR%/}")
  fi
  if [[ -n "${DARWIN_TEMP_DIRECTORY}" ]]; then
    LOCK_ROOTS+=("${DARWIN_TEMP_DIRECTORY%/}")
  fi
  LOCK_ROOTS+=("/tmp")
  local LOCK_ROOT="" LOCK_DIRECTORY="" OWNER_JSON="" OWNER_PID=""
  for LOCK_ROOT in "${LOCK_ROOTS[@]}"; do
    LOCK_DIRECTORY="${LOCK_ROOT}/moment-insight-n-shopping-worker.lock"
    [[ -d "${LOCK_DIRECTORY}" ]] || continue
    OWNER_JSON="$(/bin/cat "${LOCK_DIRECTORY}/owner.json" 2>/dev/null)" || OWNER_JSON=""
    [[ -n "${OWNER_JSON}" ]] || continue
    [[ "${OWNER_JSON}" =~ '"pid"[[:space:]]*:[[:space:]]*([0-9]+)' ]] || continue
    OWNER_PID="${match[1]}"
    if kill -0 "${OWNER_PID}" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

# ── Chrome 재기동(정체 경로와 동기화 경로가 함께 쓰는 단 하나의 구현) ──────────
# scripts/rank-collection-stability.test.mjs 는 이 함수 안의 두 문자열을 원문 그대로
# 찾는다. (1) 여덟 줄 아래의 /usr/bin/open 호출 첫 줄 — n30 스케줄러 원본과 바이트가
# 같아야 한다. (2) 프로필 디렉터리 검증 정규식 리터럴. 둘 다 형태를 바꾸면 테스트가
# 깨지므로 공백 하나도 손대지 말 것.
chrome_restart_cycle() {   # $1 = 시작 로그 문구
  # setopt localoptions 로 이 함수 안의 옵션 변경이 반환 시 자동으로 되돌려진다.
  # errexit 를 끈 채 단계마다 상태를 직접 확인하므로, 어느 한 단계가 실패해도 셸이
  # 통째로 죽지 않는다. 드리프트 경로가 정체 감시를 중단시키는 일은 없어야 한다.
  setopt localoptions
  set +e

  if [[ ! -f "${SCHEDULER_CONFIG_PATH}" ]]; then
    log_event "chrome_config_invalid reason=config_missing"
    return 1
  fi
  local -a CONFIG_LINES
  CONFIG_LINES=("${(@f)$(/bin/cat "${SCHEDULER_CONFIG_PATH}")}")
  local CHROME_APPLICATION_PATH="${CONFIG_LINES[1]:-}"
  local PROFILE_DIRECTORY="${CONFIG_LINES[2]:-}"
  local CHROME_EXECUTABLE="${CHROME_APPLICATION_PATH}/Contents/MacOS/Google Chrome"
  if [[ -z "${CHROME_APPLICATION_PATH}" || ! -d "${CHROME_APPLICATION_PATH}" || ! -x "${CHROME_EXECUTABLE}" ]]; then
    log_event "chrome_config_invalid reason=chrome_application_missing"
    return 1
  fi
  if [[ ! "${PROFILE_DIRECTORY}" =~ '^(Default|Profile [1-9][0-9]{0,2})$' ]]; then
    log_event "chrome_config_invalid reason=chrome_profile_directory_invalid"
    return 1
  fi

  # 시작 로그는 검증을 모두 통과한 뒤에 남는다(설정이 깨진 기계가 매 틱 "시작"을
  # 찍고 실패하면 로그만 늘고 판독이 어려워진다).
  log_event "$1"

  local QUIT_OUTPUT=""
  local QUIT_STATUS=0
  QUIT_OUTPUT="$(/usr/bin/osascript -e 'quit app "Google Chrome"' 2>&1)"
  QUIT_STATUS=$?
  if (( QUIT_STATUS != 0 )); then
    # 쿨다운은 성공·실패를 가리지 않고 시도 시점에 걸린다(10분마다 재시도하는 루프 차단).
    if print -r -- "${QUIT_OUTPUT}" | /usr/bin/grep -Eq '\-1743|[Nn]ot authoriz|[Nn]ot allowed to send'; then
      log_event "chrome_quit_unauthorized status=${QUIT_STATUS}"
    else
      log_event "chrome_quit_failed status=${QUIT_STATUS}"
    fi
    write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
    return 1
  fi

  /bin/sleep "${QUIT_SETTLE_SECONDS}"

  # `quit app` returns 0 as soon as Chrome accepts the event; a beforeunload
  # prompt or the owner's own windows can keep the process alive. In that case
  # /usr/bin/open --args would only re-activate the surviving instance and drop the
  # profile argument (2026-09-11 10:58 실측: chrome_restarted 를 찍었지만 10:29 에
  # 뜬 프로세스가 그대로였고 Profile 5 는 열리지 않음). Hand the profile launch
  # to the running instance instead and say so. Only a real restart re-reads the
  # unpacked manifest, so this is logged as incomplete, not as restarted. Even a
  # real restart may keep the registered service worker (2026-09-29 F3, see
  # extension_sw_registration_pass).
  if /usr/bin/pgrep -x 'Google Chrome' >/dev/null 2>&1; then
    log_event "chrome_quit_incomplete"
    "${CHROME_EXECUTABLE}" \
      "--profile-directory=${PROFILE_DIRECTORY}" \
      --no-startup-window \
      --no-first-run \
      --no-default-browser-check >/dev/null 2>&1
    local FORWARD_STATUS=$?
    if (( FORWARD_STATUS != 0 )); then
      log_event "chrome_profile_forward_failed status=${FORWARD_STATUS}"
      write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
      return 1
    fi
    log_event "chrome_profile_forwarded profile=${PROFILE_DIRECTORY}"
    write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
    return 1
  fi

  local OPEN_STATUS=0
  /usr/bin/open -gj "${CHROME_APPLICATION_PATH}" --args \
    "--profile-directory=${PROFILE_DIRECTORY}" \
    --no-first-run \
    --no-default-browser-check
  OPEN_STATUS=$?
  if (( OPEN_STATUS != 0 )); then
    log_event "chrome_start_failed status=${OPEN_STATUS}"
    write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
    return "${OPEN_STATUS}"
  fi

  log_event "chrome_restarted profile=${PROFILE_DIRECTORY}"
  write_state 0 "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
  return 0
}

NOW="$(/bin/date -u '+%s')"

# ── 저장소 대비 설치 사본 드리프트 ───────────────────────────
# 수집은 전부 Application Support 사본에서 돌기 때문에, 사본이 저장소보다 뒤처지면
# 수집이 로컬에서 조용히 전부 죽는다. 매 틱 14개 파일을 해시로 대조하고, 게이트를
# 모두 통과했을 때만 설치기를 다시 돌린다.
# 반환값: 0 = 헬스 프로브로 계속 진행, 10 = 이번 틱 종료.
# 이 함수는 절대 exit 하지 않는다. 어떤 실패도 로그 한 줄로 강등되고, 정체 감시는
# 그대로 이어진다.
# ── 동기화 원본 fast-forward ──────────────────────────────────
# 2026-09-12 14:10 → 09-13 13:27 사고: 서버 런타임은 1.1.26→1.1.28 로 올라갔는데 이 맥의
# 동기화 원본(체크아웃)은 1.1.25 에 머물렀다. 워치독은 "원본과 사본이 같다"(runtime_in_sync)
# 만 보므로 둘 다 낡은 상태를 정상으로 읽었고, 대기기는 매분 신원 불일치(exit 1)로 죽은 채
# 윈도우가 꺼진 12시간 동안 인계하지 못했다. 이제 원본이 배포 브랜치(origin/main)보다
# 뒤처지면 여기서 fast-forward 하고, 이어지는 드리프트 동기화가 사본·Chrome 을 갱신한다.
# 손대지 않는 경우: origin 이 없음(조용히), main 이 아님, 원격과 갈라짐(로컬 커밋 있음),
# 런타임 파일이 더러움, 수집 진행 중, 드라이런. fast-forward 는 git 이 덮어쓸 로컬 변경이
# 있으면 스스로 거부하므로 사람의 작업을 잃는 경로는 없다.
# 런타임 버전 리터럴(scripts/naver-shopping-local-worker.mjs 의 EXPECTED_RUNTIME_VERSION).
# 원본과 사본이 다르면 "릴리스 드리프트"다 — 쿨다운은 흔들리는 저장소가 설치기를 10분마다
# 돌리는 것을 막는 장치이지 릴리스를 3시간 미루라는 뜻이 아니다(2026-09-13 13:56 실측:
# fast-forward 직후 사본 동기화가 sync_suppressed_cooldown 으로 16:27까지 밀림).
runtime_version_of() {   # $1 = file
  /usr/bin/sed -n -E 's/^const EXPECTED_RUNTIME_VERSION = "([0-9]+\.[0-9]+\.[0-9]+)";.*/\1/p' "$1" 2>/dev/null \
    | /usr/bin/head -n 1
}

sync_source_fast_forward() {   # $1 = SYNC_SOURCE_PATH
  setopt localoptions
  set +e
  local SOURCE="$1"
  /usr/bin/git -C "${SOURCE}" rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  /usr/bin/git -C "${SOURCE}" remote get-url origin >/dev/null 2>&1 || return 0
  local BRANCH=""
  BRANCH="$(/usr/bin/git -C "${SOURCE}" symbolic-ref --short -q HEAD 2>/dev/null)" || BRANCH=""
  if [[ "${BRANCH}" != "main" ]]; then
    log_event "sync_source_pull_skipped reason=not_on_main"
    return 0
  fi
  # macOS 에는 timeout(1) 이 없다. 설치기와 같은 방식으로 상한까지 센다(ssh 원격은 저속
  # 제한이 없어 무한 대기가 가능하다).
  local FETCH_PID=0 FETCH_WAITED=0 FETCH_STATUS=0
  /usr/bin/git -C "${SOURCE}" fetch --quiet origin main >/dev/null 2>&1 &
  FETCH_PID=$!
  while (( FETCH_WAITED < SYNC_FETCH_TIMEOUT_SECONDS )); do
    kill -0 "${FETCH_PID}" 2>/dev/null || break
    /bin/sleep 1
    FETCH_WAITED=$(( FETCH_WAITED + 1 ))
  done
  if kill -0 "${FETCH_PID}" 2>/dev/null; then
    kill "${FETCH_PID}" 2>/dev/null
    wait "${FETCH_PID}" 2>/dev/null
    log_event "sync_source_fetch_failed status=timeout"
    return 0
  fi
  wait "${FETCH_PID}"
  FETCH_STATUS=$?
  if (( FETCH_STATUS != 0 )); then
    log_event "sync_source_fetch_failed status=${FETCH_STATUS}"
    return 0
  fi
  local LOCAL_HEAD="" REMOTE_HEAD=""
  LOCAL_HEAD="$(/usr/bin/git -C "${SOURCE}" rev-parse --short=7 HEAD 2>/dev/null)" || LOCAL_HEAD=""
  REMOTE_HEAD="$(/usr/bin/git -C "${SOURCE}" rev-parse --short=7 origin/main 2>/dev/null)" || REMOTE_HEAD=""
  if [[ -z "${LOCAL_HEAD}" || -z "${REMOTE_HEAD}" || "${LOCAL_HEAD}" == "${REMOTE_HEAD}" ]]; then
    return 0
  fi
  if ! /usr/bin/git -C "${SOURCE}" merge-base --is-ancestor HEAD origin/main >/dev/null 2>&1; then
    log_event "sync_source_behind action=none reason=diverged local=${LOCAL_HEAD} origin=${REMOTE_HEAD}"
    return 0
  fi
  local PORCELAIN="" PORCELAIN_STATUS=0
  PORCELAIN="$(/usr/bin/git -C "${SOURCE}" status --porcelain -- \
    "${RUNTIME_SYNC_FILES[@]}" "tools/naver-shopping-chrome-extension" 2>/dev/null)"
  PORCELAIN_STATUS=$?
  if (( PORCELAIN_STATUS != 0 )) || [[ -n "${PORCELAIN}" ]]; then
    log_event "sync_source_behind action=none reason=repository_dirty local=${LOCAL_HEAD} origin=${REMOTE_HEAD}"
    return 0
  fi
  # Chrome 은 확장을 이 체크아웃에서 언팩으로 읽는다. 수집 중에 파일을 바꾸면 새 콘텐츠
  # 스크립트가 옛 서비스워커와 섞이므로 드리프트 동기화와 같은 가드로 이번 틱은 미룬다.
  if collection_in_progress; then
    log_event "sync_source_behind action=deferred reason=collection_active local=${LOCAL_HEAD} origin=${REMOTE_HEAD}"
    return 0
  fi
  if [[ "${DRY_RUN}" == "1" ]]; then
    log_event "dry_run sync_source_would_fast_forward local=${LOCAL_HEAD} origin=${REMOTE_HEAD}"
    return 0
  fi
  local MERGE_STATUS=0
  /usr/bin/git -C "${SOURCE}" merge --ff-only --quiet origin/main >/dev/null 2>&1
  MERGE_STATUS=$?
  if (( MERGE_STATUS != 0 )); then
    log_event "sync_source_fast_forward_failed status=${MERGE_STATUS} local=${LOCAL_HEAD} origin=${REMOTE_HEAD}"
    return 0
  fi
  log_event "sync_source_fast_forwarded from=${LOCAL_HEAD} to=${REMOTE_HEAD}"
  return 0
}

runtime_drift_pass() {
  setopt localoptions
  set +e

  if [[ "${SYNC_DISABLED}" == "1" ]]; then
    log_event "sync_disabled"
    return 0
  fi

  local SYNC_SOURCE_PATH="${MI_RANK_WATCHDOG_SYNC_SOURCE_PATH:-}"
  if [[ -z "${SYNC_SOURCE_PATH}" && -f "${SYNC_CONF_PATH}" ]]; then
    SYNC_SOURCE_PATH="$(/usr/bin/head -n 1 "${SYNC_CONF_PATH}" 2>/dev/null)" || SYNC_SOURCE_PATH=""
  fi
  if [[ -z "${SYNC_SOURCE_PATH}" ]]; then
    # 동기화 원본을 설치한 적이 없는 기계다. 로그 한 줄도 남기지 않고 물러난다.
    # 켠 적 없는 기능이 10분마다 로그를 더럽히면 정체 판독이 어려워진다.
    return 0
  fi
  if [[ "${SYNC_SOURCE_PATH}" != /* ]] \
    || [[ ! -d "${SYNC_SOURCE_PATH}" ]] \
    || [[ ! -f "${SYNC_SOURCE_PATH}/scripts/install-naver-shopping-chrome-bridge.mjs" ]]; then
    log_event "sync_check_failed reason=sync_source_unresolved"
    return 0
  fi

  # guard 0 — 원본 저장소가 배포 브랜치보다 뒤처졌으면 먼저 따라잡는다(위 함수 주석).
  sync_source_fast_forward "${SYNC_SOURCE_PATH}"

  # 사본이 아예 없는 것은 드리프트가 아니다. 최초 설치는 소유자의 일이지
  # 워치독의 일이 아니다.
  if [[ ! -d "${RUNTIME_COPY_PATH}" ]]; then
    log_event "sync_check_failed reason=runtime_copy_missing"
    return 0
  fi

  local REL="" SOURCE_FILE="" COPY_FILE="" SOURCE_HASH="" COPY_HASH=""
  local DRIFT_COUNT=0
  for REL in "${RUNTIME_SYNC_FILES[@]}"; do
    SOURCE_FILE="${SYNC_SOURCE_PATH}/${REL}"
    COPY_FILE="${RUNTIME_COPY_PATH}/${REL}"
    SOURCE_HASH="$(/usr/bin/shasum -a 256 "${SOURCE_FILE}" 2>/dev/null)" || SOURCE_HASH=""
    SOURCE_HASH="${SOURCE_HASH%% *}"
    COPY_HASH="$(/usr/bin/shasum -a 256 "${COPY_FILE}" 2>/dev/null)" || COPY_HASH=""
    COPY_HASH="${COPY_HASH%% *}"
    if [[ -z "${SOURCE_HASH}" || -z "${COPY_HASH}" ]]; then
      log_event "sync_check_failed reason=hash_unreadable file=${REL}"
      return 0
    fi
    if [[ "${SOURCE_HASH}" != "${COPY_HASH}" ]]; then
      DRIFT_COUNT=$(( DRIFT_COUNT + 1 ))
    fi
  done

  if (( DRIFT_COUNT == 0 )); then
    log_event "runtime_in_sync files=14"
    return 0
  fi

  # guard 2 — 저장소 신뢰. 클린 트리 게이트가 "저장소 파일을 고치는 순간 10분 주기
  # 자동 실행이 된다"는 사태를 막는 유일한 장치다. 커밋된 상태만 실행된다.
  local GIT_WORKTREE_STATUS=0
  /usr/bin/git -C "${SYNC_SOURCE_PATH}" rev-parse --is-inside-work-tree >/dev/null 2>&1
  GIT_WORKTREE_STATUS=$?
  if (( GIT_WORKTREE_STATUS != 0 )); then
    log_event "sync_check_failed reason=not_a_git_worktree"
    return 0
  fi
  local GIT_PORCELAIN=""
  local GIT_PORCELAIN_STATUS=0
  GIT_PORCELAIN="$(/usr/bin/git -C "${SYNC_SOURCE_PATH}" status --porcelain -- \
    "${RUNTIME_SYNC_FILES[@]}" "tools/naver-shopping-chrome-extension" 2>/dev/null)"
  GIT_PORCELAIN_STATUS=$?
  # 조회 자체가 실패하면 깨끗한지 알 수 없다. fail-closed 로 건너뛴다.
  if (( GIT_PORCELAIN_STATUS != 0 )) || [[ -n "${GIT_PORCELAIN}" ]]; then
    log_event "drift_detected files=${DRIFT_COUNT} sync_skipped=repository_dirty"
    return 0
  fi

  # guard 1 — 수집 진행 중. 신호 두 개 중 하나라도 잡히면 이번 틱은 손대지 않는다.
  # 판정은 위 collection_in_progress() 하나뿐이다(신호 두 개의 근거는 그 함수 주석 참조).
  # 이것이 낭비 방지가 아니라 손상 방지인 이유:
  # installRuntime(scripts/install-naver-shopping-chrome-bridge.mjs:207-215)은
  # 스테이징 없이 copyFileSync 로 목적지를 제자리에서 덮어쓴다. 그리고 목록 1번이
  # scripts/run-naver-shopping-native-host.sh — 바로 그 순간 Chrome 이 실행하고 있을
  # 수 있는 zsh 스크립트다. zsh 는 스크립트를 오프셋 단위로 나눠 읽으므로, 돌고 있는
  # 인터프리터 밑에서 그 아이노드를 잘라내고 다시 쓰면 쓰레기를 읽을 수 있다.
  if collection_in_progress; then
    log_event "drift_detected files=${DRIFT_COUNT} sync_skipped=collection_active"
    return 0
  fi

  # 릴리스 드리프트 판정(위 runtime_version_of 주석). 아래 두 쿨다운을 이번 틱만 건너뛴다.
  local SOURCE_RUNTIME_VERSION="" COPY_RUNTIME_VERSION="" RELEASE_DRIFT=0
  SOURCE_RUNTIME_VERSION="$(runtime_version_of "${SYNC_SOURCE_PATH}/scripts/naver-shopping-local-worker.mjs")"
  COPY_RUNTIME_VERSION="$(runtime_version_of "${RUNTIME_COPY_PATH}/scripts/naver-shopping-local-worker.mjs")"
  if [[ -n "${SOURCE_RUNTIME_VERSION}" && -n "${COPY_RUNTIME_VERSION}" \
    && "${SOURCE_RUNTIME_VERSION}" != "${COPY_RUNTIME_VERSION}" ]]; then
    RELEASE_DRIFT=1
  fi

  # guard 4 — 쿨다운.
  local SYNC_ELAPSED=$(( NOW - LAST_SYNC_AT ))
  if (( LAST_SYNC_AT > 0 && SYNC_ELAPSED < 0 )); then
    # 시계가 뒤로 점프해 last_sync_at 이 미래다. 남은 쿨다운을 계산할 수 없으므로
    # fail-closed 로 동기화를 보류하고 쿨다운 기준점만 현재 시각으로 재고정한다.
    log_event "sync_cooldown_clock_reset previous=${LAST_SYNC_AT}"
    write_state "${STALLED_SINCE}" "${LAST_RESTART_AT}" "${NOW}" "${RECOVERY_ATTEMPTED}"
    return 0
  fi
  if (( LAST_SYNC_AT > 0 && SYNC_ELAPSED < SYNC_COOLDOWN_SECONDS )); then
    if (( RELEASE_DRIFT == 1 )); then
      log_event "sync_cooldown_bypassed reason=runtime_version_drift source=${SOURCE_RUNTIME_VERSION} copy=${COPY_RUNTIME_VERSION}"
    else
      log_event "drift_detected files=${DRIFT_COUNT} sync_suppressed_cooldown seconds_left=$(( SYNC_COOLDOWN_SECONDS - SYNC_ELAPSED ))"
      return 0
    fi
  fi

  if [[ "${DRY_RUN}" == "1" ]]; then
    log_event "dry_run drift_sync_would_run files=${DRIFT_COUNT}"
    return 0
  fi

  # guard 3 — 설치기는 스테이징도 롤백도 없다.
  # scripts/install-naver-shopping-chrome-bridge.mjs:207-215 는 14개 파일을
  # statSync+copyFileSync 로 하나씩 돈다. 도중에 throw 나면 사본이 부분 갱신 상태로
  # 남는다. 그래서 워치독이 스스로 백업을 뜨고 실패하면 되돌린다.
  local BACKUP_PATH="${RUNTIME_COPY_PATH}.backup-$$"
  local BACKUP_STATUS=0
  /bin/rm -rf "${BACKUP_PATH}"
  /bin/cp -Rp "${RUNTIME_COPY_PATH}" "${BACKUP_PATH}"
  BACKUP_STATUS=$?
  if (( BACKUP_STATUS != 0 )); then
    log_event "sync_check_failed reason=backup_failed"
    /bin/rm -rf "${BACKUP_PATH}"
    return 0
  fi

  # node 탐색은 scripts/run-naver-shopping-native-host.sh:26-31 과 같은 방식이다.
  # launchd 의 PATH 에는 Homebrew 가 없으므로 잠깐만 넓혀 찾고 곧바로 되돌린다.
  local SAVED_PATH="${PATH}"
  local NODE_BIN=""
  export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
  NODE_BIN="$(command -v node)" || NODE_BIN=""
  export PATH="${SAVED_PATH}"
  if [[ -z "${NODE_BIN}" ]]; then
    log_event "sync_check_failed reason=node_missing"
    /bin/rm -rf "${BACKUP_PATH}"
    return 0
  fi

  # 설치기를 CLI 로 실행하지 않는다. 같은 일을 하는 npm 스크립트를 거치는 실행도,
  # 파일 경로를 인자로 넘기는 실행도 모두 금지다. 설치기 :296-297 이 process.argv[1] 로
  # "직접 실행"을 판정하고, 그 경로에 걸리면 installChromeBridge() 가 기본값 전부로
  # 돌아간다. 기본값 경로의 실측 결과는 이렇다.
  #  · installChromeScheduler(:277-283)가 naver-shopping-chrome-scheduler.conf 를 다시
  #    쓴다. 워치독이 어느 Chrome·어느 프로필을 끄고 다시 열지 읽어 오는 바로 그
  #    파일이다. 자기 입력을 자기가 망가뜨리는 셈이 된다.
  #  · 이어서 스케줄러 에이전트에 launchctl bootout/bootstrap/enable/kickstart 를 건다.
  #    그 plist 는 RunAtLoad 이고 래퍼는 Chrome 을 띄운다. 꺼져 있던 맥에서는 이것이
  #    Chrome 을 시작시키고, periodInMinutes 1 짜리 rank-remote 알람이 붙어 60초 안에
  #    수집이 시작된다. 10분 주기 점검이 할 일이 절대 아니다.
  # 그래서 모듈로 불러들여 함수만 부른다. argv[1] 이 없으니 자동 실행 판정이 거짓이
  # 되고, 옵션 두 개로 부작용을 모두 끈다. disableOldAutomaticWorker:false 가 없으면
  # :262 가 매 동기화마다 launchctl bootout·disable 을 돈다. 저장소 경로에 공백과
  # 한글이 있으므로 file:// 문자열을 손으로 잇지 말고 pathToFileURL 로 변환한다.
  # 작업 디렉터리는 옮길 필요가 없다 — 설치기가 :225-227 에서 자기 import.meta.url 로
  # 저장소 경로를 스스로 구한다.
  # keychainReady 는 :233, 즉 첫 쓰기(:236 installRuntime) 세 줄 앞에서 확인되므로
  # 키체인이 비어 있으면 부작용 없이 그대로 실패한다. 따로 감쌀 필요가 없다.
  # 설치기 표준출력에는 절대경로와 확장 id 가 찍히므로 절대 로그로 남기지 않는다.
  local INSTALL_PID=0
  local INSTALL_WAITED=0
  local INSTALL_TIMED_OUT=0
  local INSTALL_STATUS=0
  MI_BRIDGE_INSTALLER="${SYNC_SOURCE_PATH}/scripts/install-naver-shopping-chrome-bridge.mjs" \
    "${NODE_BIN}" --input-type=module -e 'const { pathToFileURL } = await import("node:url"); const m = await import(pathToFileURL(process.env.MI_BRIDGE_INSTALLER).href); m.installChromeBridge({ installChromeScheduler: false, disableOldAutomaticWorker: false });' >/dev/null 2>&1 &
  INSTALL_PID=$!
  # macOS 에는 timeout(1) 이 없다. kill -0 으로 생존만 확인하며 상한까지 센다.
  while (( INSTALL_WAITED < SYNC_INSTALL_TIMEOUT_SECONDS )); do
    kill -0 "${INSTALL_PID}" 2>/dev/null || break
    /bin/sleep 1
    INSTALL_WAITED=$(( INSTALL_WAITED + 1 ))
  done
  if kill -0 "${INSTALL_PID}" 2>/dev/null; then
    INSTALL_TIMED_OUT=1
    kill "${INSTALL_PID}" 2>/dev/null
  fi
  wait "${INSTALL_PID}"
  INSTALL_STATUS=$?

  if (( INSTALL_TIMED_OUT == 1 )); then
    # 백업을 병합이 아니라 통째로 되돌린다. 부분 갱신 사본이 남으면 안 된다.
    /bin/rm -rf "${RUNTIME_COPY_PATH}"
    /bin/mv -f "${BACKUP_PATH}" "${RUNTIME_COPY_PATH}"
    log_event "drift_sync_failed status=timeout"
    LAST_SYNC_AT="${NOW}"
    write_state "${STALLED_SINCE}" "${LAST_RESTART_AT}" "${NOW}" "${RECOVERY_ATTEMPTED}"
    return 0
  fi
  if (( INSTALL_STATUS != 0 )); then
    # 실패도 쿨다운을 건다. 깨진 설치를 10분마다 다시 시도하면 안 된다.
    /bin/rm -rf "${RUNTIME_COPY_PATH}"
    /bin/mv -f "${BACKUP_PATH}" "${RUNTIME_COPY_PATH}"
    log_event "drift_sync_failed status=${INSTALL_STATUS}"
    LAST_SYNC_AT="${NOW}"
    write_state "${STALLED_SINCE}" "${LAST_RESTART_AT}" "${NOW}" "${RECOVERY_ATTEMPTED}"
    return 0
  fi
  /bin/rm -rf "${BACKUP_PATH}"
  log_event "drift_sync_ok files=${DRIFT_COUNT}"
  LAST_SYNC_AT="${NOW}"
  write_state "${STALLED_SINCE}" "${LAST_RESTART_AT}" "${NOW}" "${RECOVERY_ATTEMPTED}"

  # 동기화가 성공했을 때만 여기까지 온다. 확장 쪽 절반이 아직 남아 있다.
  # 확장은 사본으로 복사되지 않는다(installChromeBridge:229-232 는 manifest.json 을
  # 읽어 확장 id 만 뽑는다). 확장은 저장소 폴더에서 unpacked 로 로드된다.
  # service-worker.js:93 이 chrome.runtime.getManifest().version 을 네이티브 호스트에
  # 넘기고, 사본의 runtimeIdentityInput(scripts/naver-shopping-local-worker.mjs:198-224)
  # 은 그 값이 사본의 EXPECTED_RUNTIME_VERSION(:164)과 다르면
  # local_worker_runtime_identity_invalid 로 던진다. Chrome 은 브라우저 시작 시에만
  # unpacked 확장을 다시 읽으므로, 사본만 갱신하면 살아 있는 Chrome 이 옛 manifest
  # 버전을 새 사본에 계속 먹인다 — 방향만 반대인 불일치다. 즉 사본 동기화만으로는
  # 부족하고 Chrome 재시작까지 해야 manifest 버전이 맞물린다.
  # 단 재시작이 등록된 서비스 워커까지 바꾼다는 보장은 없다(2026-09-29 F3: 09-28 재시작
  # 뒤에도 1.1.32 서비스 워커가 1.1.33 파일 아래에서 돌았다). 1.1.34 부터는 확장이
  # 자기 빌드와 manifest(디스크 포함)가 다르면 스스로 다시 불러오고, 아래
  # extension_sw_registration_pass 가 등록 버전을 보고한다.
  if ! /usr/bin/pgrep -x 'Google Chrome' >/dev/null 2>&1; then
    # 다음 Chrome 시작이 새 확장을 스스로 읽는다. 지금 할 일은 없다.
    log_event "sync_chrome_restart_skipped reason=not_running"
    return 10
  fi
  local SYNC_RESTART_ELAPSED=$(( NOW - LAST_RESTART_AT ))
  if (( LAST_RESTART_AT > 0 && SYNC_RESTART_ELAPSED >= 0 && SYNC_RESTART_ELAPSED < RESTART_COOLDOWN_SECONDS )); then
    if (( RELEASE_DRIFT == 1 )); then
      log_event "sync_chrome_restart_cooldown_bypassed reason=runtime_version_drift source=${SOURCE_RUNTIME_VERSION} copy=${COPY_RUNTIME_VERSION}"
    else
      log_event "sync_chrome_restart_suppressed_cooldown seconds_left=$(( RESTART_COOLDOWN_SECONDS - SYNC_RESTART_ELAPSED ))"
      return 10
    fi
  fi
  # 재기동 성패와 무관하게 이번 틱은 exit 0 으로 끝낸다. 드리프트 기능이 워치독
  # 자체를 실패(비영 종료)로 만들면 안 된다. 함수는 이미 chrome_restarted /
  # chrome_quit_failed / chrome_quit_unauthorized / chrome_start_failed 중 한 줄을
  # 남기고, 성공이든 실패든 시도 시점에 last_restart_at 을 걸어 둔다.
  chrome_restart_cycle "sync_chrome_restart_begin"
  return 10
}

set +e
runtime_drift_pass
DRIFT_VERDICT=$?
set -e
if (( DRIFT_VERDICT == 10 )); then
  exit 0
fi

# ── 확장 서비스 워커 등록 버전(1.1.34, 보고만) ──────────────────
# 2026-09-29 실측(F3): Profile 5 는 디스크의 확장 파일·manifest 가 1.1.33 이고 09-28 에
# Chrome 을 재시작했는데도 09-19 에 등록된 1.1.32 서비스 워커를 09-29 15:41 까지
# 실행했다(Secure Preferences extensions.settings.<id>.service_worker_registration_info
# .version = "1.1.32"). chrome://extensions 새로고침이 1.1.33 을 다시 등록했다.
# 서버 지문은 디스크 파일 해시라 이것을 못 본다. 이 패스는 보고만 한다: Chrome 재기동은
# 이것을 고친다는 보장이 없고, 실행 중인 Chrome 의 확장을 밖에서 안전하게 다시 불러올
# 수단이 없으며, 1.1.34+ 확장은 스스로 다시 불러온다.
# 로그: 낡음·판독 실패는 매 틱, 정상은 값이 바뀔 때 한 번(extension_sw_current).
# 수집 프로필 설정이 없는 기계(테스트 HOME 포함)에서는 한 줄도 남기지 않는다.
# 절대경로·확장 id 는 로그에 남기지 않는다(버전과 프로필 이름만). node 판독은 설치기와
# 같은 백그라운드 + kill -0 방식으로 EXTENSION_SW_PROBE_TIMEOUT_SECONDS 까지만 기다린다.
# 설치된 워치독 사본(launchd 가 실행하는 Application Support 사본)은 드리프트 동기화
# 대상이 아니므로 이 패스는 워치독을 다시 설치한 뒤부터 돈다.
extension_sw_registration_pass() {
  setopt localoptions
  set +e
  [[ -f "${SCHEDULER_CONFIG_PATH}" ]] || return 0
  local -a CONFIG_LINES
  CONFIG_LINES=("${(@f)$(/bin/cat "${SCHEDULER_CONFIG_PATH}" 2>/dev/null)}")
  local CHROME_APPLICATION_PATH="${CONFIG_LINES[1]:-}"
  local PROFILE_DIRECTORY="${CONFIG_LINES[2]:-}"
  if [[ ! "${PROFILE_DIRECTORY}" =~ '^(Default|Profile [1-9][0-9]{0,2})$' ]]; then
    log_event "extension_sw_check_failed reason=chrome_profile_directory_invalid"
    return 0
  fi
  if [[ "${CHROME_APPLICATION_PATH:t}" != "Google Chrome.app" ]]; then
    log_event "extension_sw_check_failed reason=chrome_channel_unsupported"
    return 0
  fi
  local PROFILE_LABEL="${PROFILE_DIRECTORY// /_}"
  local PROFILE_PATH="${USER_HOME}/Library/Application Support/Google/Chrome/${PROFILE_DIRECTORY}"
  local SAVED_PATH="${PATH}" NODE_BIN=""
  export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
  NODE_BIN="$(command -v node)" || NODE_BIN=""
  export PATH="${SAVED_PATH}"
  if [[ -z "${NODE_BIN}" ]]; then
    log_event "extension_sw_check_failed reason=node_missing"
    return 0
  fi
  local PROBE_OUTPUT="" PROBE_PID=0 PROBE_WAITED=0 RESULT=""
  PROBE_OUTPUT="$(/usr/bin/mktemp "${SUPPORT_DIRECTORY}/mi-extension-sw.probe.XXXXXX" 2>/dev/null)" || PROBE_OUTPUT=""
  if [[ -z "${PROBE_OUTPUT}" ]]; then
    log_event "extension_sw_check_failed reason=probe_failed profile=${PROFILE_LABEL}"
    return 0
  fi
  MI_EXTENSION_ID="${EXTENSION_ID}" MI_CHROME_PROFILE_PATH="${PROFILE_PATH}" "${NODE_BIN}" -e '
const fs = require("fs");
const path = require("path");
const version = (value) => (/^[0-9]+[.][0-9]+[.][0-9]+$/.test(String(value ?? "")) ? String(value) : "none");
let parsed = false;
let settings = null;
let accountMode;
let localMode;
for (const name of ["Secure Preferences", "Preferences"]) {
  try {
    const preferences = JSON.parse(fs.readFileSync(path.join(process.env.MI_CHROME_PROFILE_PATH, name), "utf8"));
    parsed = true;
    // 두 파일을 모두 읽어 모은다 — 계정 값과 이 기기 값이 서로 다른 파일에 있을 수 있다.
    accountMode ??= preferences?.account_values?.extensions?.ui?.developer_mode;
    localMode ??= preferences?.extensions?.ui?.developer_mode;
    const found = preferences?.extensions?.settings?.[process.env.MI_EXTENSION_ID];
    if (!settings && found && typeof found === "object") settings = found;
  } catch {}
}
if (!parsed) { process.stdout.write("prefs_unreadable"); process.exit(0); }
if (!settings) { process.stdout.write("extension_not_installed"); process.exit(0); }
let disk = "none";
try {
  if (typeof settings.path === "string" && path.isAbsolute(settings.path)) {
    disk = version(JSON.parse(fs.readFileSync(path.join(settings.path, "manifest.json"), "utf8")).version);
  }
} catch {}
// 꺼짐 사유는 크롬 버전에 따라 숫자 목록이거나 비트를 더한 숫자 하나다. 칸이 없거나 비면 켜진 것이다.
// 아는 모양이 아니면 "unknown" — 모르는 값을 꺼짐이라고 단정해 알리지 않는다.
const known = (value) => Number.isInteger(value) && value >= 0;
const reasons = settings.disable_reasons;
let enabled = "unknown";
if (reasons === undefined || reasons === null) enabled = "yes";
else if (Array.isArray(reasons)) { if (reasons.every(known)) enabled = reasons.some((value) => value > 0) ? "no" : "yes"; }
else if (known(reasons)) enabled = reasons === 0 ? "yes" : "no";
// 크롬은 계정에서 받은 값이 있으면 이 기기 값보다 먼저 쓴다. 12-04 정지 때 이 기기 값은 켜짐, 계정
// 값은 꺼짐이었다.
const effectiveMode = typeof accountMode === "boolean" ? accountMode : localMode;
const developerMode = typeof effectiveMode === "boolean" ? (effectiveMode ? "on" : "off") : "unknown";
process.stdout.write(`registered=${version(settings.service_worker_registration_info?.version)} disk=${disk} enabled=${enabled} devmode=${developerMode}`);
' > "${PROBE_OUTPUT}" 2>/dev/null &
  PROBE_PID=$!
  # macOS 에는 timeout(1) 이 없다. kill -0 으로 생존만 확인하며 상한까지 센다.
  while (( PROBE_WAITED < EXTENSION_SW_PROBE_TIMEOUT_SECONDS )); do
    kill -0 "${PROBE_PID}" 2>/dev/null || break
    /bin/sleep 1
    PROBE_WAITED=$(( PROBE_WAITED + 1 ))
  done
  if kill -0 "${PROBE_PID}" 2>/dev/null; then
    kill "${PROBE_PID}" 2>/dev/null
    wait "${PROBE_PID}" 2>/dev/null
    /bin/rm -f "${PROBE_OUTPUT}"
    log_event "extension_sw_check_failed reason=probe_timeout profile=${PROFILE_LABEL}"
    return 0
  fi
  wait "${PROBE_PID}" 2>/dev/null
  RESULT="$(/bin/cat "${PROBE_OUTPUT}" 2>/dev/null)" || RESULT=""
  /bin/rm -f "${PROBE_OUTPUT}"
  if [[ "${RESULT}" == "prefs_unreadable" || "${RESULT}" == "extension_not_installed" ]]; then
    log_event "extension_sw_check_failed reason=${RESULT} profile=${PROFILE_LABEL}"
    return 0
  fi
  if [[ ! "${RESULT}" =~ '^registered=([0-9]+\.[0-9]+\.[0-9]+|none) disk=([0-9]+\.[0-9]+\.[0-9]+|none) enabled=(yes|no|unknown) devmode=(on|off|unknown)$' ]]; then
    log_event "extension_sw_check_failed reason=probe_failed profile=${PROFILE_LABEL}"
    return 0
  fi
  local REGISTERED="${match[1]}" DISK="${match[2]}" ENABLED="${match[3]}" DEVELOPER_MODE="${match[4]}"
  # 꺼진 확장은 서비스 워커 등록도 사라져 아래에서 extension_sw_stale 로 보일 수 있다. 할 일이
  # 다르므로(업데이트가 아니라 켜기) 먼저 가려내고 이 틱의 버전 대조는 하지 않는다.
  if [[ "${ENABLED}" == "no" ]]; then
    log_event "extension_disabled devmode=${DEVELOPER_MODE} profile=${PROFILE_LABEL}"
    if [[ "${DEVELOPER_MODE}" == "off" ]]; then
      notify_owner extension_disabled "순위 수집 확장이 꺼졌습니다" \
        "크롬 '개발' 프로필 → chrome://extensions → 오른쪽 위 '개발자 모드'를 켜 주세요."
    else
      notify_owner extension_disabled "순위 수집 확장이 꺼졌습니다" \
        "크롬 '개발' 프로필 → chrome://extensions → '개발자 모드'와 Moment Insight 스위치가 모두 켜져 있는지 봐 주세요."
    fi
    return 0
  fi
  [[ "${ENABLED}" == "yes" ]] && notify_clear extension_disabled
  if [[ "${DISK}" == "none" ]]; then
    log_event "extension_sw_check_failed reason=manifest_unreadable profile=${PROFILE_LABEL}"
    return 0
  fi
  if [[ "${REGISTERED}" != "${DISK}" ]]; then
    log_event "extension_sw_stale registered=${REGISTERED} expected=${DISK} profile=${PROFILE_LABEL}"
    return 0
  fi
  local CURRENT_LINE="version=${DISK} profile=${PROFILE_LABEL}" LAST_LINE=""
  LAST_LINE="$(/usr/bin/head -n 1 "${EXTENSION_SW_LAST_PATH}" 2>/dev/null)" || LAST_LINE=""
  [[ "${LAST_LINE}" == "${CURRENT_LINE}" ]] && return 0
  log_event "extension_sw_current ${CURRENT_LINE}"
  [[ "${DRY_RUN}" == "1" ]] && return 0
  print -r -- "${CURRENT_LINE}" > "${EXTENSION_SW_LAST_PATH}.$$" 2>/dev/null \
    && /bin/chmod 600 "${EXTENSION_SW_LAST_PATH}.$$" 2>/dev/null \
    && /bin/mv -f "${EXTENSION_SW_LAST_PATH}.$$" "${EXTENSION_SW_LAST_PATH}" 2>/dev/null
  /bin/rm -f "${EXTENSION_SW_LAST_PATH}.$$" 2>/dev/null
  return 0
}

set +e
extension_sw_registration_pass
set -e

# ── 헬스 URL 허용목록 ────────────────────────────────────────
HEALTH_URL="${MI_RANK_WATCHDOG_HEALTH_URL:-}"
if [[ -z "${HEALTH_URL}" && -f "${WATCHDOG_CONFIG_PATH}" ]]; then
  HEALTH_URL="$(/usr/bin/head -n 1 "${WATCHDOG_CONFIG_PATH}")"
fi
if [[ -z "${HEALTH_URL}" ]]; then
  HEALTH_URL="${PRODUCTION_HEALTH_URL}"
fi
if [[ "${HEALTH_URL}" != "${PRODUCTION_HEALTH_URL}" ]] \
  && [[ ! "${HEALTH_URL}" =~ '^http://(127\.0\.0\.1|localhost):[0-9]{1,5}/api/rank-collection-health$' ]]; then
  log_event "health_url_invalid"
  exit 1
fi

# ── 프로브 ───────────────────────────────────────────────────
set +e
BODY="$(/usr/bin/curl --fail --silent --show-error --location \
  --max-time "${CURL_MAX_SECONDS}" --retry 0 --tlsv1.2 \
  -H 'Accept: application/json' "${HEALTH_URL}" 2>/dev/null)"
CURL_STATUS=$?
set -e
if (( CURL_STATUS != 0 )); then
  # 네트워크 장애는 정체가 아니다. 연속 관측을 끊고 물러난다.
  log_event "health_unreachable curl_status=${CURL_STATUS} action=none continuity=reset"
  reset_recovery_observation
  exit 0
fi
if print -r -- "${BODY}" | /usr/bin/grep -Eq '"ok"[[:space:]]*:[[:space:]]*true'; then
  HEALTH_OK=1
elif print -r -- "${BODY}" | /usr/bin/grep -Eq '"ok"[[:space:]]*:[[:space:]]*false'; then
  # 장애 신호나 필수 관측 실패는 HTTP 200/ok:false 로 온다. 아래에서 알려진 복구
  # 신호가 실제로 켜졌을 때만 제한된 복구를 시작한다.
  HEALTH_OK=0
else
  log_event "health_body_unusable action=none continuity=reset"
  reset_recovery_observation
  exit 0
fi
if print -r -- "${BODY}" | /usr/bin/grep -Eq '"queueStalled"[[:space:]]*:[[:space:]]*true'; then
  QUEUE_STALLED=1
elif print -r -- "${BODY}" | /usr/bin/grep -Eq '"queueStalled"[[:space:]]*:[[:space:]]*false'; then
  QUEUE_STALLED=0
else
  log_event "health_body_unusable action=none continuity=reset"
  reset_recovery_observation
  exit 0
fi

# 새 신호는 rolling deploy 중 구형 응답과 호환되도록 없으면 false 로 둔다. true/false 가
# 명시되면 그 값을 사용한다. queue/worker 만 30분 연속 판정과 1회 복구 상태를 공유한다.
# commit 정체는 Chrome 으로 풀 수 없는 서버/DB 진단 신호이므로 관측만 한다.
WORKER_OUTDATED=0
if print -r -- "${BODY}" | /usr/bin/grep -Eq '"workerOutdated"[[:space:]]*:[[:space:]]*true'; then
  WORKER_OUTDATED=1
fi
COMMIT_STALLED=0
if print -r -- "${BODY}" | /usr/bin/grep -Eq '"commitStalled"[[:space:]]*:[[:space:]]*true'; then
  COMMIT_STALLED=1
fi
RECOVERY_REQUIRED=$(( QUEUE_STALLED || WORKER_OUTDATED ))
RECOVERY_REASON=""
if (( QUEUE_STALLED == 1 )); then
  RECOVERY_REASON="queue"
fi
if (( WORKER_OUTDATED == 1 )); then
  RECOVERY_REASON="${RECOVERY_REASON:+${RECOVERY_REASON}+}worker"
fi
# BSD sed(1) 은 라벨 없는 t 를 세미콜론으로 끝낼 수 없다. -n 과 p 플래그로 추출한다.
STALLED_MINUTES="$(print -r -- "${BODY}" | /usr/bin/sed -n -E 's/.*"stalledMinutes"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')"
if [[ -z "${STALLED_MINUTES}" ]]; then
  STALLED_MINUTES="unknown"
fi

# ── 오래 멈춤 알림 ───────────────────────────────────────────
# 아래 판정(재기동 여부)과 별개다. 최상위 ok 는 플레이스 지연에도 거짓이 되므로 쓰지 않고, 상품 레인의
# 커밋 나이와 활성 상품 추적기 수만 본다(둘 다 쉬는 시간·수동 정지에도 사실값이다). 읽지 못하면 이번
# 틱의 알림만 건너뛴다. 확장 꺼짐 알림과는 따로 띄운다 — 이 맥만 빠진 것(윈도우가 이어서 수집)과
# 수집 전체가 멈춘 것은 급한 정도가 다르다.
COMMIT_AGE_MINUTES="$(print -r -- "${BODY}" | /usr/bin/sed -n -E 's/.*"lastCommitAgeMinutes"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')" || COMMIT_AGE_MINUTES=""
ACTIVE_PRODUCT="$(print -r -- "${BODY}" | /usr/bin/sed -n -E 's/.*"activeProduct"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')" || ACTIVE_PRODUCT=""
if [[ "${COMMIT_AGE_MINUTES}" =~ '^[0-9]+$' && "${ACTIVE_PRODUCT}" =~ '^[0-9]+$' ]]; then
  if (( ACTIVE_PRODUCT > 0 && COMMIT_AGE_MINUTES >= NOTIFY_COMMIT_GAP_MINUTES )); then
    notify_owner commit_gap "순위 수집이 $(( COMMIT_AGE_MINUTES / 60 ))시간째 멈춰 있습니다" \
      "① 데스크탑 전원 ② 이 맥 크롬 '개발' 프로필에 네이버 확인 화면이 있는지 봐 주세요. 그래도 안 되면 Claude에게 '수집 확인'이라고 말해 주세요."
  elif (( COMMIT_AGE_MINUTES < NOTIFY_CLEAR_MINUTES )); then
    # 상품 저장이 실제로 다시 이어질 때만 푼다. 다른 장애로 ok 가 거짓이어도 다음 사고에 바로 알린다.
    notify_clear commit_gap
  fi
fi

# ── 판정 ─────────────────────────────────────────────────────
if (( RECOVERY_REQUIRED == 0 )); then
  if (( COMMIT_STALLED == 1 )); then
    log_event "commit_stalled action=none"
    reset_recovery_observation
    exit 0
  fi
  if (( HEALTH_OK == 0 )); then
    # 필수 관측 query 실패나 수동복구 필요 상태처럼 ok:false 이지만 Chrome 으로
    # 풀 수 있는 신호가 없는 경우다. 추측으로 재기동하지 않고 연속 관측을 끊는다.
    log_event "health_not_recoverable action=none continuity=reset"
    reset_recovery_observation
    exit 0
  fi
  if (( STALLED_SINCE > 0 )); then
    log_event "stall_cleared stalled_minutes=${STALLED_MINUTES}"
    write_state 0 "${LAST_RESTART_AT}" "${LAST_SYNC_AT}" 0
  elif (( RECOVERY_ATTEMPTED == 1 )); then
    log_event "recovery_incident_cleared stalled_minutes=${STALLED_MINUTES}"
    write_state 0 "${LAST_RESTART_AT}" "${LAST_SYNC_AT}" 0
  else
    log_event "healthy stalled_minutes=${STALLED_MINUTES}"
  fi
  exit 0
fi

if (( STALLED_SINCE <= 0 )); then
  # 첫 정체 관측만으로는 절대 재기동하지 않는다(맥 절전 복귀 오탐 차단).
  log_event "stall_started signal=${RECOVERY_REASON} stalled_minutes=${STALLED_MINUTES}"
  write_state "${NOW}" "${LAST_RESTART_AT}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
  exit 0
fi

STALLED_SECONDS=$(( NOW - STALLED_SINCE ))
if (( STALLED_SECONDS < 0 )); then
  log_event "stall_clock_reset previous=${STALLED_SINCE}"
  write_state "${NOW}" "${LAST_RESTART_AT}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
  exit 0
fi
if (( STALLED_SECONDS < STALL_REQUIRED_SECONDS )); then
  log_event "stall_pending seconds=${STALLED_SECONDS} required=${STALL_REQUIRED_SECONDS}"
  exit 0
fi

COOLDOWN_ELAPSED=$(( NOW - LAST_RESTART_AT ))
if (( LAST_RESTART_AT > 0 && COOLDOWN_ELAPSED < 0 )); then
  # 시계가 뒤로 점프해 last_restart_at 이 미래다. 남은 쿨다운을 계산할 수 없으므로
  # fail-closed 로 재기동을 보류하고 쿨다운 기준점만 현재 시각으로 재고정한다.
  log_event "restart_cooldown_clock_reset previous=${LAST_RESTART_AT}"
  write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
  exit 0
fi
if (( LAST_RESTART_AT > 0 && COOLDOWN_ELAPSED < RESTART_COOLDOWN_SECONDS )); then
  log_event "restart_suppressed_cooldown seconds_left=$(( RESTART_COOLDOWN_SECONDS - COOLDOWN_ELAPSED ))"
  exit 0
fi

# 한 사고에서 Chrome 복구는 성공·실패와 무관하게 최대 한 번이다. 신뢰 불가 관측은
# 정체 시계만 끊으며 latch 를 지우지 않는다. 명시적인 ok:true 건강 관측만 위에서
# latch 를 지우므로 네트워크가 흔들려도 두 번째 복구 시도가 생기지 않는다.
if (( RECOVERY_ATTEMPTED == 1 )); then
  log_event "restart_suppressed_incident_already_attempted stalled_seconds=${STALLED_SECONDS}"
  exit 0
fi

# ── 재기동 무효/유해 가드 ────────────────────────────────────
# 여기까지 왔다는 것은 "복구 신호가 30분 이상 이어졌고 쿨다운도 비었다"는 뜻이다.
# 그래도 Chrome 을 다시 열어 진행 중인 수집을 절단하면 유해하므로 먼저 물러난다.
# 두 분기 모두 상태 파일을 쓰지 않는다 — 쿨다운(last_restart_at)을 태우면 정작 재기동이
# 유효해지는 순간에 3시간을 손 놓게 되고, 정체 시작점(stalled_since)을 지우면 30분
# 누적이 리셋돼 다음 틱이 다시 stall_started 부터 시작한다. 둘 다 이번 틱만 물러난다.
# queue/worker 두 판정 축은 위에서 동일한 임계를 통과했다.

# 가드 1 — 이 맥이 지금 수집 중이다. 드리프트 경로와 완전히 같은 판정을 그대로 쓴다.
# 정체 판정은 서버가 본 전체 대기열 이야기이고, 이 신호는 "그 정체를 지금 풀고 있는
# 수집이 이 맥에서 돌고 있다"는 국지적 사실이다. 그 순간 Chrome 을 끄면 진행 중인
# 수집 사이클이 통째로 죽어 정체가 오히려 길어진다.
if collection_in_progress; then
  log_event "restart_deferred_collection_active stalled_seconds=${STALLED_SECONDS}"
  exit 0
fi

# 가드 2 — queueStalled 단독인데 레인이 이미 살아 있다.
# 헬스 본문 파싱은 이 스크립트의 기존 방식(jq 없이 grep/sed)을 그대로 따른다.
# 신선 기준 15분은 서버의 WORKER_HEARTBEAT_STALE_MINUTES 와 같은 값이다
# (src/server/naver-shopping/worker-runtime-expectation.mjs). 축이 갈라지면 한쪽은
# 생존, 다른 쪽은 침묵이라고 동시에 보고하는 구간이 생긴다.
# 하트비트가 15분 안쪽이면 수집기 프로세스가 이미 queue 를 풀고 있으므로 이번 틱만
# 물러난다. workerOutdated 가 직접 켜졌다면 신선한 하트비트가 바로 장애의 일부일 수
# 있으므로 이 가드로 다시 숨기지 않는다. commitStalled 는 위에서 이미 재기동 없이
# 종료했다. 파싱 실패도 생존으로 단정하지 않는다.
HEARTBEAT_FRESH_MINUTES=15
# BSD sed(1) 은 라벨 없는 t 를 세미콜론으로 끝낼 수 없다. -n 과 p 플래그로 추출한다.
HEARTBEAT_AGE_MINUTES="$(print -r -- "${BODY}" | /usr/bin/sed -n -E 's/.*"heartbeatAgeMinutes"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')"
LANE_ALIVE=0
if (( QUEUE_STALLED == 1 && WORKER_OUTDATED == 0 )) \
  && [[ "${HEARTBEAT_AGE_MINUTES}" =~ '^[0-9]+$' ]] \
  && (( HEARTBEAT_AGE_MINUTES < HEARTBEAT_FRESH_MINUTES )); then
  LANE_ALIVE=1
fi
if (( LANE_ALIVE == 1 )); then
  log_event "restart_skipped_lane_alive heartbeat_age_minutes=${HEARTBEAT_AGE_MINUTES:-unknown} stalled_seconds=${STALLED_SECONDS}"
  exit 0
fi

if [[ "${DRY_RUN}" == "1" ]]; then
  log_event "dry_run restart_would_run stalled_seconds=${STALLED_SECONDS}"
  exit 0
fi

# ── 재기동 ───────────────────────────────────────────────────
# 실행 전 latch 와 시도 시각을 먼저 영구 저장한다. 프로세스가 재기동 중 끊기거나
# Chrome 종료가 실패해도 다음 10분 틱이 같은 사고를 다시 실행하지 못한다.
RECOVERY_ATTEMPTED=1
write_state "${STALLED_SINCE}" "${NOW}" "${LAST_SYNC_AT}" "${RECOVERY_ATTEMPTED}"
set +e
chrome_restart_cycle "restart_begin stalled_seconds=${STALLED_SECONDS}"
RESTART_STATUS=$?
set -e
exit "${RESTART_STATUS}"
