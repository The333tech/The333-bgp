#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="${THE333_PROJECT_DIR:-/opt/the333-bgp}"
INSTALL_CHANNEL="${THE333_CHANNEL:-beta}"
INSTALL_VERSION="${THE333_VERSION:-}"
RELEASE_INDEX_URL="${PRODUCT_UPDATE_MANIFEST_URL:-https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20}"
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
INSTALL_SOURCE_DIR="${SCRIPT_DIR}"
DRY_RUN="false"
NON_INTERACTIVE="false"
INSTALL_ACTION="${THE333_INSTALL_ACTION:-}"
DOCKER_CMD=(docker)
RESOLVED_GOBGP_IMAGE=""
RESOLVED_BACKEND_IMAGE=""
RESOLVED_PORTAL_IMAGE=""
MIN_PROJECT_FREE_MB=512
RECOMMENDED_PROJECT_FREE_MB=1024
MIN_FRESH_DOCKER_READY_MB=4096
RECOMMENDED_FRESH_DOCKER_READY_MB=6144
MIN_FRESH_DOCKER_INSTALL_MB=5120
RECOMMENDED_FRESH_DOCKER_INSTALL_MB=8192
MIN_REPAIR_FREE_MB=3072
RECOMMENDED_REPAIR_FREE_MB=5120

usage() {
  cat <<'USAGE'
Usage:
  install.sh [--dry-run] [--non-interactive] [--action update|repair|backup|status|quit]

Environment for --non-interactive:
  THE333_PROJECT_DIR=/opt/the333-bgp
  THE333_BIND_IP=192.168.1.10
  LOCAL_AS=64512
  ROUTER_ID=192.168.1.10
  BGP_NEXTHOP=192.168.1.10
  PEER_ADDRESS=192.168.1.1
  PEER_AS=65455
  BGP_COMMUNITY=64512:500
  WEB_PASSWORD=strong-password
  PRODUCT_UPDATE_MANIFEST_URL=https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20
  THE333_CHANNEL=beta
  THE333_VERSION=
  THE333_IMAGE_MODE=source|prebuilt
  THE333_GOBGP_IMAGE=ghcr.io/the333tech/the333-bgp-core@sha256:...
  THE333_BACKEND_IMAGE=ghcr.io/the333tech/the333-bgp-backend@sha256:...
  THE333_PORTAL_IMAGE=ghcr.io/the333tech/the333-bgp-portal@sha256:...
  THE333_INSTALL_ACTION=update
USAGE
}

log() {
  printf '[install] %s\n' "$*" >&2
}

fail() {
  printf '[install] ERROR: %s\n' "$*" >&2
  exit 1
}

require_tty() {
  [[ -r /dev/tty ]] || fail "interactive terminal is unavailable; rerun with --non-interactive and required environment variables"
}

ask() {
  local prompt="$1"
  local default="$2"
  local value
  require_tty
  read -r -p "${prompt} [${default}]: " value </dev/tty || fail "Ввод прерван"
  printf '%s\n' "${value:-$default}"
}

ask_secret() {
  local prompt="$1"
  local value
  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    printf '%s\n' "${WEB_PASSWORD:-}"
    return 0
  fi
  require_tty
  read -r -s -p "${prompt}: " value </dev/tty || fail "Ввод прерван"
  printf '\n' >&2
  printf '%s\n' "${value}"
}

confirm() {
  local prompt="$1"
  local default="${2:-N}"
  local answer
  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    [[ "${default}" =~ ^[YyДд]$ ]]
    return $?
  fi
  require_tty
  read -r -p "${prompt} [${default}]: " answer </dev/tty || fail "Ввод прерван"
  answer="${answer:-$default}"
  [[ "${answer}" =~ ^[YyДд]$ ]]
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || return 1
}

docker_cli() {
  "${DOCKER_CMD[@]}" "$@"
}

docker_compose() {
  local compose_files=(-f docker-compose.yml -f docker-compose.portal.yml)
  local tls_enabled="false"
  if [[ -f .env ]]; then
    tls_enabled="$(awk -F= '$1 == "PORTAL_TLS_ENABLED" {print tolower($2); exit}' .env | tr -d '[:space:]')"
  fi
  case "${tls_enabled}" in
    1|true|yes|on) compose_files+=(-f docker-compose.tls.yml) ;;
  esac
  docker_cli compose "${compose_files[@]}" "$@"
}

runtime_image_mode() {
  local mode=""
  if [[ -f "${PROJECT_DIR}/.env" ]]; then
    mode="$(awk -F= '$1 == "THE333_IMAGE_MODE" {print tolower($2); exit}' "${PROJECT_DIR}/.env" | tr -d '[:space:]')"
  fi
  mode="${mode:-${THE333_IMAGE_MODE:-source}}"
  case "${mode}" in
    source|prebuilt) printf '%s\n' "${mode}" ;;
    *) fail "THE333_IMAGE_MODE must be source or prebuilt" ;;
  esac
}

validate_prebuilt_image_ref() {
  local key="$1"
  local repository="$2"
  local reference="$3"
  [[ "${reference}" =~ ^${repository}@sha256:[0-9a-f]{64}$ ]] \
    || fail "${key} must be an immutable ${repository}@sha256:<digest> reference"
}

resolve_prebuilt_image_refs() {
  local manifest="$1"
  local version="$2"
  local refs=()

  if [[ -n "${THE333_GOBGP_IMAGE:-}" || -n "${THE333_BACKEND_IMAGE:-}" || -n "${THE333_PORTAL_IMAGE:-}" ]]; then
    [[ -n "${THE333_GOBGP_IMAGE:-}" && -n "${THE333_BACKEND_IMAGE:-}" && -n "${THE333_PORTAL_IMAGE:-}" ]] \
      || fail "all three THE333_*_IMAGE references are required in prebuilt mode"
    refs=("${THE333_GOBGP_IMAGE}" "${THE333_BACKEND_IMAGE}" "${THE333_PORTAL_IMAGE}")
  else
    [[ -f "${manifest}" && ! -L "${manifest}" ]] \
      || fail "verified release has no safe update-manifest.json for prebuilt images"
    mapfile -t refs < <(python3 - "${manifest}" "${version}" <<'PY'
import json
import sys
from pathlib import Path

manifest_path = Path(sys.argv[1])
version = sys.argv[2]
try:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
except (json.JSONDecodeError, UnicodeDecodeError) as exc:
    raise SystemExit("release image manifest is invalid") from exc
matches = [item for item in manifest.get("versions", []) if str(item.get("version")) == version]
if len(matches) != 1 or not isinstance(matches[0].get("images"), dict):
    raise SystemExit(f"release {version} has no prebuilt image manifest")
images = matches[0]["images"]
for name in ("core", "backend", "portal"):
    print(str(images.get(name, "")).strip())
PY
    )
    [[ "${#refs[@]}" -eq 3 ]] || fail "release ${version} has an incomplete prebuilt image manifest"
  fi

  validate_prebuilt_image_ref THE333_GOBGP_IMAGE 'ghcr\.io/the333tech/the333-bgp-core' "${refs[0]}"
  validate_prebuilt_image_ref THE333_BACKEND_IMAGE 'ghcr\.io/the333tech/the333-bgp-backend' "${refs[1]}"
  validate_prebuilt_image_ref THE333_PORTAL_IMAGE 'ghcr\.io/the333tech/the333-bgp-portal' "${refs[2]}"
  RESOLVED_GOBGP_IMAGE="${refs[0]}"
  RESOLVED_BACKEND_IMAGE="${refs[1]}"
  RESOLVED_PORTAL_IMAGE="${refs[2]}"
}

prepare_runtime_images() {
  local mode
  mode="$(runtime_image_mode)"
  if [[ "${mode}" == "prebuilt" ]]; then
    log "Step 6/7: Pulling immutable prebuilt images from GHCR."
    docker_compose pull the333-gobgp-core the333-bgp-backend the333-portal
    return
  fi
  log "Step 6/7: Building Docker images from source."
  docker_compose build
}

start_runtime() {
  local mode
  mode="$(runtime_image_mode)"
  log "Step 7/7: Starting The333-BGP containers (${mode} image mode)."
  if [[ "${mode}" == "prebuilt" ]]; then
    docker_compose up -d --no-build --remove-orphans
  else
    docker_compose up -d --remove-orphans
  fi
}

configure_docker_access() {
  if docker info >/dev/null 2>&1; then
    DOCKER_CMD=(docker)
    return 0
  fi

  [[ "${EUID}" -ne 0 ]] || fail "Docker daemon is unavailable for root"
  need_cmd sudo || fail "Docker is installed, but the current user cannot access the daemon and sudo is unavailable"

  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    sudo -n docker info >/dev/null 2>&1 || fail "Docker daemon access requires an interactive sudo session"
  else
    sudo docker info >/dev/null || fail "Docker daemon is unavailable through sudo"
  fi

  DOCKER_CMD=(sudo docker)
  log "Docker daemon доступен через sudo. Команды установки будут выполнены с повышенными правами."
}

sudo_cmd() {
  if [[ "${DRY_RUN}" == "true" ]]; then
    printf '[install] dry-run:'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi

  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

detect_ip() {
  ip route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}'
}

network_candidates() {
  python3 - <<'PY'
import ipaddress
import json
import subprocess

def read(*args):
    return json.loads(subprocess.check_output(["ip", "-j", "-4", *args], timeout=4))

try:
    devices = read("address", "show", "up", "scope", "global")
    routes = read("route", "show", "default")
except (OSError, ValueError, subprocess.SubprocessError):
    raise SystemExit(0)

private = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
for device in devices:
    name = device["ifname"]
    if name.startswith(("docker", "br-", "veth", "tun", "tap", "wg", "awg", "tailscale")):
        continue
    for addr in device.get("addr_info", []):
        if addr.get("family") != "inet" or addr.get("scope") != "global":
            continue
        local = ipaddress.ip_interface(f"{addr['local']}/{addr['prefixlen']}")
        if not any(local.ip in net for net in private):
            continue
        gateways = {ipaddress.ip_address(route["gateway"]) for route in routes
                    if route.get("dev") == name and route.get("gateway")}
        valid = [ip for ip in gateways if ip in local.network and ip != local.ip]
        print(local.ip, valid[0] if len(gateways) == len(valid) == 1 else "-")
PY
}

choose_network() {
  local candidates suggested_ip suggested_peer advanced
  candidates=""
  suggested_ip="${THE333_BIND_IP:-}"
  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    [[ -n "${PEER_ADDRESS:-}" ]] || fail "PEER_ADDRESS is required for unattended installation"
    suggested_ip="${suggested_ip:-$(detect_ip || true)}"
  else
    candidates="$(network_candidates)"
    if [[ -n "${candidates}" ]]; then
      log "Локальные адреса VM: $(awk '{printf "%s%s", (NR>1?", ":""), $1}' <<< "${candidates}")"
      if [[ "${candidates}" != *$'\n'* ]]; then
        suggested_ip="${suggested_ip:-${candidates%% *}}"
      fi
    fi
  fi
  while true; do
    bind_ip="$(ask_ipv4 "IP этой VM для портала и BGP" "${suggested_ip}" THE333_BIND_IP)"
    suggested_peer="${PEER_ADDRESS:-}"
    advanced=false
    if [[ "${NON_INTERACTIVE}" != "true" ]]; then
      if ! ip -o -4 address show up | awk -v ip="${bind_ip}" '{split($4,a,"/"); if (a[1]==ip) ok=1} END{exit !ok}'; then
        log "Этот адрес не назначен активному интерфейсу VM. Проверь IP."
        suggested_ip=""
        continue
      fi
      if [[ -z "${suggested_peer}" ]]; then
        suggested_peer="$(awk -v ip="${bind_ip}" '$1==ip && $2!="-" {print $2}' <<< "${candidates}")"
        if [[ -n "${suggested_peer}" ]]; then
          log "Предложен шлюз VM. Если MikroTik имеет другой IP, введи его вручную."
        else
          log "Шлюз не определён однозначно. Введи IP своего MikroTik."
        fi
      fi
    fi
    peer_ip="$(ask_ipv4 "IP MikroTik (BGP-пир)" "${suggested_peer}" PEER_ADDRESS)"
    if [[ "${NON_INTERACTIVE}" != "true" ]]; then
      if [[ "${peer_ip}" == "${bind_ip}" || "${peer_ip}" == 0.0.0.0 ]]; then
        log "Нужен адрес роутера, а не адрес VM."
        continue
      fi
      if confirm "Задать ASN, Router ID, next hop, community и защиту TTL вручную? (д/н)" N; then
        advanced=true
      fi
    fi
    local_as="${LOCAL_AS:-64512}"
    peer_as="${PEER_AS:-65455}"
    router_id="${ROUTER_ID:-${bind_ip}}"
    nexthop="${BGP_NEXTHOP:-${bind_ip}}"
    community="${BGP_COMMUNITY:-64512:500}"
    if [[ "${advanced}" == "true" ]]; then
      local_as="$(ask_asn "ASN сервиса" "${local_as}" LOCAL_AS)"
      peer_as="$(ask_asn "ASN MikroTik" "${peer_as}" PEER_AS)"
      router_id="$(ask_ipv4 "Router ID сервиса" "${router_id}" ROUTER_ID)"
      nexthop="$(ask_ipv4 "BGP next hop" "${nexthop}" BGP_NEXTHOP)"
      community="$(ask_community "BGP community" "${community}")"
    fi
    validate_asn "${local_as}" || fail "invalid LOCAL_AS"
    validate_asn "${peer_as}" || fail "invalid PEER_AS"
    validate_ipv4 "${router_id}" || fail "invalid ROUTER_ID"
    validate_ipv4 "${nexthop}" || fail "invalid BGP_NEXTHOP"
    validate_community "${community}" || fail "invalid BGP_COMMUNITY"
    bgp_peer_mode="${BGP_PEER_MODE:-$(detect_bgp_peer_mode "${peer_ip}")}"
    bgp_ttl_security_enabled="${BGP_TTL_SECURITY_ENABLED:-false}"
    case "${bgp_ttl_security_enabled,,}" in
      true|1|yes|on) bgp_ttl_security_enabled=true ;;
      false|0|no|off) bgp_ttl_security_enabled=false ;;
      *) fail "BGP_TTL_SECURITY_ENABLED must be true or false" ;;
    esac
    if [[ "${bgp_peer_mode}" != direct ]]; then
      bgp_ttl_security_enabled=false
    elif [[ "${advanced}" == "true" ]]; then
      bgp_ttl_security_enabled=false
      log "GTSM требует такой же настройки TTL на MikroTik. Если включить защиту только с одной стороны, BGP-сессия не установится."
      if confirm "Включить GTSM? (д/н)" N; then
        bgp_ttl_security_enabled=true
      fi
    fi
    log "VM: ${bind_ip} (AS ${local_as}) → MikroTik: ${peer_ip} (AS ${peer_as})"
    log "Router ID: ${router_id}; next hop: ${nexthop}; community: ${community}; режим: ${bgp_peer_mode}; GTSM: ${bgp_ttl_security_enabled}."
    if [[ "${NON_INTERACTIVE}" == true ]] || confirm "Адрес MikroTik и настройки верны? (д/н)" N; then
      return 0
    fi
  done
}

detect_bgp_peer_mode() {
  local peer_ip="$1"
  local route
  route="$(ip -4 route get "${peer_ip}" 2>/dev/null | head -1 || true)"
  if [[ -n "${route}" && " ${route} " != *" via "* ]]; then
    printf 'direct\n'
  else
    printf 'multihop\n'
  fi
}

validate_ipv4() {
  local value="$1"
  [[ "${value}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  local IFS=.
  local a b c d
  read -r a b c d <<< "${value}"
  for octet in "$a" "$b" "$c" "$d"; do
    [[ "${octet}" =~ ^(0|[1-9][0-9]{0,2})$ ]] || return 1
    (( 10#${octet} <= 255 )) || return 1
  done
}

validate_asn() {
  local value="$1"
  [[ "${value}" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
  (( value > 0 && value <= 4294967295 ))
}

validate_community() {
  local value="$1"
  [[ "${value}" =~ ^([0-9]{1,5}):([0-9]{1,5})$ ]] || return 1
  (( 10#${BASH_REMATCH[1]} <= 65535 && 10#${BASH_REMATCH[2]} <= 65535 ))
}

validate_password() {
  local value="$1"
  [[ "${#value}" -ge 8 ]]
}

validate_release_selection() {
  case "${INSTALL_CHANNEL}" in
    stable|beta) ;;
    *) fail "THE333_CHANNEL must be stable or beta" ;;
  esac
  if [[ -n "${INSTALL_VERSION}" && ! "${INSTALL_VERSION}" =~ ^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$ ]]; then
    fail "THE333_VERSION has an invalid format"
  fi
  [[ "${RELEASE_INDEX_URL}" == https://* ]] || fail "PRODUCT_UPDATE_MANIFEST_URL must use HTTPS"
  [[ "${RELEASE_INDEX_URL}" != *$'\n'* && "${RELEASE_INDEX_URL}" != *$'\r'* ]] \
    || fail "PRODUCT_UPDATE_MANIFEST_URL contains a line break"
}

ask_ipv4() {
  local prompt="$1"
  local default="$2"
  local env_name="${3:-}"
  local value

  if [[ "${NON_INTERACTIVE}" == "true" && -n "${env_name}" ]]; then
    value="${!env_name:-${default}}"
    validate_ipv4 "${value}" || fail "invalid ${env_name}: ${value}"
    printf '%s\n' "${value}"
    return 0
  fi

  while true; do
    value="$(ask "${prompt}" "${default}")"
    if validate_ipv4 "${value}"; then
      printf '%s\n' "${value}"
      return 0
    fi
    log "Некорректный IPv4: ${value}"
  done
}

ask_asn() {
  local prompt="$1"
  local default="$2"
  local env_name="${3:-}"
  local value

  if [[ "${NON_INTERACTIVE}" == "true" && -n "${env_name}" ]]; then
    value="${!env_name:-${default}}"
    validate_asn "${value}" || fail "invalid ${env_name}: ${value}"
    printf '%s\n' "${value}"
    return 0
  fi

  while true; do
    value="$(ask "${prompt}" "${default}")"
    if validate_asn "${value}"; then
      printf '%s\n' "${value}"
      return 0
    fi
    log "Некорректный ASN: ${value}. Диапазон: 1..4294967295"
  done
}

ask_community() {
  local prompt="$1"
  local default="$2"
  local value

  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    value="${BGP_COMMUNITY:-${default}}"
    validate_community "${value}" || fail "invalid BGP_COMMUNITY: ${value}"
    printf '%s\n' "${value}"
    return 0
  fi

  while true; do
    value="$(ask "${prompt}" "${default}")"
    if validate_community "${value}"; then
      printf '%s\n' "${value}"
      return 0
    fi
    log "Некорректный BGP Community: ${value}. Ожидается формат 0..65535:0..65535"
  done
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run)
        DRY_RUN="true"
        shift
        ;;
      --non-interactive)
        NON_INTERACTIVE="true"
        shift
        ;;
      --action)
        [[ $# -ge 2 ]] || fail "--action requires update, repair, backup, status or quit"
        INSTALL_ACTION="$2"
        shift 2
        ;;
      --update)
        INSTALL_ACTION="update"
        shift
        ;;
      --repair)
        INSTALL_ACTION="repair"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        fail "unknown argument: $1"
        ;;
    esac
  done
}

check_basic_tools() {
  local missing=()
  local cmd
  for cmd in awk curl tar grep sed ip python3 sha256sum; do
    need_cmd "${cmd}" || missing+=("${cmd}")
  done
  if [[ "${#missing[@]}" -gt 0 ]]; then
    fail "required commands are missing: ${missing[*]}"
  fi
}

make_password_hash() {
  local password="$1"
  printf '%s' "${password}" | python3 -c '
import binascii
import hashlib
import os
import sys

password = sys.stdin.buffer.read()
iterations = 600000
salt = os.urandom(16)
digest = hashlib.pbkdf2_hmac("sha256", password, salt, iterations)
print("pbkdf2_sha256:%d:%s:%s" % (
    iterations,
    binascii.hexlify(salt).decode("ascii"),
    binascii.hexlify(digest).decode("ascii"),
))
'
}

make_token() {
  if need_cmd openssl; then
    openssl rand -hex 32 | tr -d '\n'
  else
    tr -dc 'A-Fa-f0-9' </dev/urandom | head -c 64
  fi
}

check_os() {
  if [[ -f /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    log "Detected OS: ${PRETTY_NAME:-${ID:-unknown}}"
    case "${ID:-}" in
      ubuntu|debian)
        ;;
      *)
        log "Warning: automatic Docker install is tested only on Ubuntu/Debian. Existing Docker may still work."
        ;;
    esac
  else
    log "Warning: /etc/os-release not found; OS detection skipped."
  fi
}

check_memory() {
  local mem_kb
  mem_kb="$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || true)"

  if [[ -n "${mem_kb}" && "${mem_kb}" =~ ^[0-9]+$ && "${mem_kb}" -lt 900000 ]]; then
    fail "not enough RAM: $((mem_kb / 1024)) MB available. Need at least 1 GB; recommended 2 GB+."
  fi
  if [[ -n "${mem_kb}" && "${mem_kb}" =~ ^[0-9]+$ && "${mem_kb}" -lt 1800000 ]]; then
    log "Warning: RAM is below the recommended 2 GB level ($((mem_kb / 1024)) MB)."
  fi
}

existing_path_for_df() {
  local path="$1"
  while [[ ! -e "${path}" && "${path}" != "/" ]]; do
    path="$(dirname "${path}")"
  done
  printf '%s\n' "${path}"
}

disk_stats_for_path() {
  local path probe
  path="$1"
  probe="$(existing_path_for_df "${path}")"
  df -Pk "${probe}" 2>/dev/null | awk 'NR==2 {print $1, $4}'
}

check_storage_target() {
  local label="$1"
  local path="$2"
  local min_mb="$3"
  local recommended_mb="$4"
  local stats device free_kb free_mb

  stats="$(disk_stats_for_path "${path}")"
  device="${stats%% *}"
  free_kb="${stats##* }"
  if [[ -z "${device}" || -z "${free_kb}" || ! "${free_kb}" =~ ^[0-9]+$ ]]; then
    fail "cannot determine free disk space for ${label} (${path})"
  fi
  free_mb=$((free_kb / 1024))

  if (( free_mb < min_mb )); then
    fail "not enough free disk space for ${label}: ${free_mb} MB available on ${device}, at least ${min_mb} MB required"
  fi

  if (( free_mb < recommended_mb )); then
    log "Warning: ${label} has ${free_mb} MB free on ${device}; ${recommended_mb} MB or more is recommended."
  else
    log "Disk preflight passed for ${label}: ${free_mb} MB free on ${device}."
  fi

  printf '%s\n' "${device}"
}

docker_stack_available() {
  need_cmd docker && docker compose version >/dev/null 2>&1
}

docker_root_dir() {
  docker_cli info --format '{{.DockerRootDir}}' 2>/dev/null
}

check_disk_policy() {
  local mode="$1"
  local image_mode
  local docker_path docker_min_mb docker_recommended_mb
  local project_stats docker_stats project_device docker_device

  image_mode="$(runtime_image_mode)"

  if [[ "${image_mode}" == "prebuilt" ]]; then
    local phase="${2:-install}" version helper
    helper="${INSTALL_SOURCE_DIR}/scripts/update-storage.py"
    [[ -f "${helper}" ]] || fail "verified release has no storage planner"
    if [[ "${mode}" == "fresh-docker-install" ]]; then
      # This only admits repository setup. APT's actual selected packages are
      # checked separately, then the real Docker data directories are discovered.
      python3 "${helper}" setup --project "${PROJECT_DIR}" \
        || fail "not enough free disk space for package setup"
      return 0
    fi
    version="$(tr -d '[:space:]' < "${INSTALL_SOURCE_DIR}/VERSION")"
    resolve_prebuilt_image_refs "${INSTALL_SOURCE_DIR}/update-manifest.json" "${version}"
    if [[ "${mode}" == "repair" && -z "${THE333_GOBGP_IMAGE:-}${THE333_BACKEND_IMAGE:-}${THE333_PORTAL_IMAGE:-}" ]]; then
      local references_text core_version
      local -a repair_refs=()
      core_version="$(awk -F= '$1 == "GOBGP_CORE_IMAGE_VERSION" {print $2; exit}' "${INSTALL_SOURCE_DIR}/.env.example")"
      references_text="$(python3 "${INSTALL_SOURCE_DIR}/scripts/migrate-env.py" \
        --env "${PROJECT_DIR}/.env" --project-dir "${INSTALL_SOURCE_DIR}" --version "${version}" \
        --target-core-version "${core_version}" --list-prebuilt-images)" \
        || fail "cannot resolve repair image references"
      mapfile -t repair_refs <<< "${references_text}"
      [[ "${#repair_refs[@]}" -eq 3 ]] || fail "incomplete repair image references"
      RESOLVED_GOBGP_IMAGE="${repair_refs[0]}"
      RESOLVED_BACKEND_IMAGE="${repair_refs[1]}"
      RESOLVED_PORTAL_IMAGE="${repair_refs[2]}"
    fi
    local -a storage_arguments=("${phase}" --project "${PROJECT_DIR}" --release "${INSTALL_SOURCE_DIR}")
    if [[ "${phase}" == "install" || "${phase}" == "images" || "${phase}" == "copied" ]]; then
      storage_arguments+=(--images "${RESOLVED_GOBGP_IMAGE}" "${RESOLVED_BACKEND_IMAGE}" "${RESOLVED_PORTAL_IMAGE}")
    fi
    python3 "${helper}" "${storage_arguments[@]}" --docker-command "${DOCKER_CMD[@]}" \
      || fail "not enough free disk space or storage cannot be verified; existing data were kept"
    return 0
  fi

  if [[ "${mode}" == "repair" && "${2:-}" == "images" ]]; then
    UPDATE_MIN_FREE_BYTES=0 python3 "${INSTALL_SOURCE_DIR}/scripts/update-storage.py" backup \
      --project "${PROJECT_DIR}" --release "${INSTALL_SOURCE_DIR}" \
      --build-reserve "$((MIN_REPAIR_FREE_MB * 1048576 - 134217728))" --docker-command "${DOCKER_CMD[@]}" \
      || fail "not enough free disk space for repair backup and rollback"
  fi

  case "${mode}" in
    fresh-docker-install)
      docker_path="/var/lib/docker"
      docker_min_mb="${MIN_FRESH_DOCKER_INSTALL_MB}"
      docker_recommended_mb="${RECOMMENDED_FRESH_DOCKER_INSTALL_MB}"
      ;;
    fresh-docker-ready)
      docker_path="$(docker_root_dir)"
      [[ -n "${docker_path}" ]] || fail "cannot determine Docker Root Dir"
      docker_min_mb="${MIN_FRESH_DOCKER_READY_MB}"
      docker_recommended_mb="${RECOMMENDED_FRESH_DOCKER_READY_MB}"
      ;;
    repair)
      docker_path="$(docker_root_dir)"
      [[ -n "${docker_path}" ]] || fail "cannot determine Docker Root Dir"
      docker_min_mb="${MIN_REPAIR_FREE_MB}"
      docker_recommended_mb="${RECOMMENDED_REPAIR_FREE_MB}"
      ;;
    *)
      fail "unknown disk preflight mode: ${mode}"
      ;;
  esac

  project_stats="$(disk_stats_for_path "${PROJECT_DIR}")"
  docker_stats="$(disk_stats_for_path "${docker_path}")"
  project_device="${project_stats%% *}"
  docker_device="${docker_stats%% *}"

  if [[ -n "${project_device}" && "${project_device}" == "${docker_device}" ]]; then
    check_storage_target \
      "project and Docker storage" \
      "${docker_path}" \
      "${docker_min_mb}" \
      "${docker_recommended_mb}" >/dev/null
    return 0
  fi

  check_storage_target \
    "project storage" \
    "${PROJECT_DIR}" \
    "${MIN_PROJECT_FREE_MB}" \
    "${RECOMMENDED_PROJECT_FREE_MB}" >/dev/null
  check_storage_target \
    "Docker storage" \
    "${docker_path}" \
    "${docker_min_mb}" \
    "${docker_recommended_mb}" >/dev/null
}

check_project_dir_safety() {
  [[ "${PROJECT_DIR}" == /* ]] || fail "THE333_PROJECT_DIR must be an absolute path"
  [[ "${PROJECT_DIR}" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "THE333_PROJECT_DIR contains unsupported characters"
  case "${PROJECT_DIR}" in
    ""|"/"|"/root"|"/root/"*|"/home"|"/home/"*|"/opt"|"/usr"|"/var")
      fail "unsafe THE333_PROJECT_DIR: ${PROJECT_DIR}"
      ;;
  esac
}

show_firewall_notice() {
  log "Firewall note: Docker publishes ports through iptables/nftables. If ufw/firewalld is enabled, verify access rules for 179, 8088 and 8090."
  log "Security note: do not expose ports 8090, 8088 or 179 directly to the Internet."
}

port_is_busy() {
  local port="$1"
  if need_cmd ss; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\\])${port}$"
    return $?
  fi
  return 1
}

check_ports() {
  local busy=()
  local port
  for port in 179 8088 8090; do
    if port_is_busy "${port}"; then
      busy+=("${port}")
    fi
  done

  if [[ "${#busy[@]}" -eq 0 ]]; then
    return 0
  fi

  log "Найдены занятые порты: ${busy[*]}"
  if [[ "${DRY_RUN}" == "true" ]]; then
    log "Dry-run: установка потребует освободить эти порты или подтвердить продолжение."
    return 0
  fi

  log "Если это старая установка The333-BGP, запусти install.sh ещё раз с тем же PROJECT_DIR: будет предложено обновление."
  confirm "Продолжить установку несмотря на занятые порты?" "N" || fail "ports are busy: ${busy[*]}"
}

ensure_docker() {
  if docker_stack_available; then
    log "Step 1/7: Docker and Docker Compose plugin are already installed. Skipping Docker installation."
    configure_docker_access
    return 0
  fi

  log "Step 1/7: Docker or Docker Compose plugin not found."
  if [[ "${DRY_RUN}" == "true" ]]; then
    log "Dry-run: Docker installation would be offered on supported Ubuntu/Debian systems."
    return 0
  fi

  if [[ "${NON_INTERACTIVE}" == "true" ]]; then
    fail "Docker is required. Install Docker first, or rerun installer interactively to allow apt installation."
  fi

  require_tty
  read -r -p "Попробовать установить Docker через apt? [y/N]: " answer </dev/tty
  [[ "${answer}" =~ ^[Yy]$ ]] || fail "Docker is required"

  need_cmd apt-get || fail "automatic Docker install supports apt-based systems only"
  # shellcheck source=/dev/null
  . /etc/os-release
  local docker_os
  case "${ID:-}" in
    ubuntu|debian)
      docker_os="${ID}"
      ;;
    *)
      fail "automatic Docker install supports Ubuntu/Debian only. Install Docker manually and rerun install.sh"
      ;;
  esac

  sudo_cmd apt-get update
  apt_install_checked ca-certificates curl gnupg
  sudo_cmd install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/${docker_os}/gpg" | sudo_cmd gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  sudo_cmd chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${docker_os} ${VERSION_CODENAME} stable" | sudo_cmd tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo_cmd apt-get update
  apt_install_checked docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  log "Docker installed successfully."
  configure_docker_access
}

apt_install_checked() {
  local helper="${INSTALL_SOURCE_DIR}/scripts/check-apt-storage.py"
  if [[ ! -f "${helper}" ]]; then
    INSTALL_SOURCE_DIR="$(download_repo_if_needed)"
    helper="${INSTALL_SOURCE_DIR}/scripts/check-apt-storage.py"
  fi
  [[ -f "${helper}" ]] || fail "verified release has no package storage planner"
  sudo_cmd python3 "${helper}" "$@" || fail "APT storage preflight failed; package installation was not started"
  sudo_cmd apt-get install -y --no-install-recommends "$@"
}

normalize_release_index() {
  python3 -c '
import json
import re
import sys

try:
    payload = json.load(sys.stdin)
except (json.JSONDecodeError, UnicodeDecodeError):
    raise SystemExit("release index is not valid JSON")
if isinstance(payload, dict):
    print(json.dumps(payload, ensure_ascii=False))
    raise SystemExit(0)
if not isinstance(payload, list):
    raise SystemExit("release index must be an object or GitHub releases array")

def weight(value):
    raw = str(value).lstrip("vV")
    match = re.match(r"^(\d+(?:\.\d+)*)", raw)
    numbers = [int(part) for part in match.group(1).split(".")] if match else []
    return (*(numbers + [0, 0, 0])[:3], -1 if re.search(r"(?:b|-beta(?:\.|$))", raw, re.I) else 0)

versions = []
latest = {"stable": None, "beta": None}
for release in payload[:20]:
    if not isinstance(release, dict) or release.get("draft"):
        continue
    tag = str(release.get("tag_name") or "").strip()
    version = tag[1:] if tag.lower().startswith("v") else tag
    if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z._+-]{0,63}", version):
        continue
    channel = "beta" if release.get("prerelease") else "stable"
    expected = f"the333-bgp-v{version}.tar.gz"
    asset = next((item for item in release.get("assets", []) if isinstance(item, dict) and item.get("name") == expected), None)
    if not asset:
        continue
    digest = str(asset.get("digest") or "")
    sha256 = digest.split(":", 1)[1] if digest.startswith("sha256:") else ""
    archive_url = str(asset.get("browser_download_url") or "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", sha256) or not archive_url.startswith("https://"):
        continue
    versions.append({
        "version": version,
        "channel": channel,
        "archive_url": archive_url,
        "sha256": sha256,
    })
if not versions:
    raise SystemExit("GitHub releases index has no usable release assets")
versions.sort(key=lambda item: weight(item["version"]), reverse=True)
for item in versions:
    if latest[item["channel"]] is None:
        latest[item["channel"]] = item["version"]
print(json.dumps({"product": "The333-BGP", "latest": latest, "versions": versions}, ensure_ascii=False))
'
}

select_install_version_json() {
  python3 -c '
import json
import sys

manifest = json.load(sys.stdin)
channel, target = sys.argv[1:]
if channel not in {"stable", "beta"}:
    raise SystemExit("THE333_CHANNEL must be stable or beta")
versions = manifest.get("versions", [])
if target:
    selected = next((item for item in versions if str(item.get("version")) == target), None)
else:
    latest = (manifest.get("latest") or {}).get(channel)
    selected = next((item for item in versions if str(item.get("version")) == str(latest)), None)
if not selected:
    raise SystemExit(f"no release found for channel={channel!r} version={target!r}")
print(json.dumps(selected, ensure_ascii=False))
' "${INSTALL_CHANNEL}" "${INSTALL_VERSION}"
}

extract_bootstrap_release() {
  local archive="$1"
  local destination="$2"
  python3 - "${archive}" "${destination}" <<'PY'
import os
import shutil
import sys
import tarfile
from pathlib import Path, PurePosixPath

archive_path = Path(sys.argv[1]).resolve()
destination = Path(sys.argv[2]).resolve()
destination.mkdir(parents=True, exist_ok=True)
if any(destination.iterdir()):
    raise SystemExit("release extraction directory must be empty")

with tarfile.open(archive_path, mode="r:gz") as archive:
    members = archive.getmembers()
    if len(members) > 20_000:
        raise SystemExit("release archive has too many members")
    roots = set()
    expanded = 0
    validated = []
    for member in members:
        if "\\" in member.name:
            raise SystemExit("release archive contains an unsafe path")
        path = PurePosixPath(member.name)
        if path.is_absolute() or not path.parts or any(part in {"", ".", ".."} for part in path.parts):
            raise SystemExit("release archive contains an unsafe path")
        if not (member.isdir() or member.isfile()):
            raise SystemExit("release archive contains an unsupported member type")
        roots.add(path.parts[0])
        expanded += max(0, member.size)
        if expanded > 512 * 1024 * 1024:
            raise SystemExit("release archive exceeds the expanded size limit")
        validated.append((member, path.parts))
    if len(roots) != 1:
        raise SystemExit("release archive must contain one top-level directory")

    required = sum(((member.size + 4095) // 4096 + 2) * 4096 for member, _parts in validated)
    usage = shutil.disk_usage(destination)
    reserve = min(128 * 1024**2, max(8 * 1024**2, usage.total // 20))
    if usage.free < required + reserve:
        raise SystemExit("not enough free disk space for release extraction; installed files were not changed")

    destination_root = destination.resolve()
    for member, parts in validated:
        if len(parts) == 1:
            continue
        target = destination.joinpath(*parts[1:])
        target.parent.resolve().relative_to(destination_root)
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
            os.chmod(target, 0o755)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        source = archive.extractfile(member)
        if source is None:
            raise SystemExit("release archive member cannot be read")
        with source, target.open("xb") as output:
            shutil.copyfileobj(source, output, length=1024 * 1024)
        os.chmod(target, 0o755 if member.mode & 0o111 else 0o644)
PY
}

download_manifest_file() {
  local url="$1" output="$2" headers result
  DOWNLOAD_FAILURE=release_index
  headers="$(mktemp)" || return 1
  if curl --fail --silent --location --connect-timeout 10 --max-time 45 \
    --proto '=https' --proto-redir '=https' --max-filesize 2097152 \
    --dump-header "${headers}" "${url}" --output "${output}"; then
    rm -f "${headers}"
    return 0
  fi
  # Only the final HTTP response counts. Do not log Location or signed URLs.
  result="$(awk '
    /^HTTP\// { sub(/\r$/, ""); status=$2; limited=0 }
    tolower($1)=="x-ratelimit-remaining:" && $2 ~ /^0\r?$/ { limited=1 }
    tolower($1)=="retry-after:" && NF>1 { limited=1 }
    END {
      if (status==429 || (status==403 && limited)) print "release_rate_limit"
      else if (status==403) print "release_forbidden"
      else print "release_index"
    }' "${headers}")"
  rm -f "${headers}"
  DOWNLOAD_FAILURE="${result:-release_index}"
  case "${DOWNLOAD_FAILURE}" in
    release_rate_limit) log "Release request rate limited. Wait for the rate limit to reset before retrying." ;;
    release_forbidden) log "HTTP 403: access denied; no confirmed rate limit. Check access to the release." ;;
    *) log "Release metadata unavailable. Check network, DNS and HTTPS access." ;;
  esac
  return 1
}

fetch_install_index() {
  local output="$1"
  download_manifest_file "${RELEASE_INDEX_URL}" "${output}" && return 0
  [[ "${RELEASE_INDEX_URL}" == 'https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20' ]] || return 1
  [[ "${INSTALL_VERSION}" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?b?$ ]] || return 1
  log "Using the official versioned manifest for v${INSTALL_VERSION}."
  download_manifest_file "https://github.com/The333tech/The333-bgp/releases/download/v${INSTALL_VERSION}/update-manifest.json" "${output}"
}

download_repo_if_needed() {
  if [[ -n "${SCRIPT_DIR}" && -f "${SCRIPT_DIR}/docker/backend.Dockerfile" && -d "${SCRIPT_DIR}/app" && -d "${SCRIPT_DIR}/portal" ]]; then
    printf '%s\n' "${SCRIPT_DIR}"
    return 0
  fi

  need_cmd curl || fail "curl is required"
  local tmp index_file index_size manifest version_json archive_url sha archive archive_size archive_limit
  tmp="$(mktemp -d)"
  log "Reading release index..."
  index_file="${tmp}/release-index.json"
  if ! fetch_install_index "${index_file}"; then
    rm -rf "${tmp}"
    fail "release index download failed"
  fi
  index_size="$(wc -c < "${index_file}")"
  if (( index_size > 2097152 )); then
    rm -rf "${tmp}"
    fail "release index exceeds the 2 MB limit"
  fi
  if ! manifest="$(normalize_release_index < "${index_file}")"; then
    rm -rf "${tmp}"
    fail "release index validation failed"
  fi
  if ! version_json="$(printf '%s' "${manifest}" | select_install_version_json)"; then
    rm -rf "${tmp}"
    fail "requested release is not in the manifest"
  fi
  if [[ "${RELEASE_INDEX_URL}" == https://api.github.com/repos/The333tech/The333-bgp/releases* ]] &&
    ! python3 -c 'import json,re,sys
v = json.load(sys.stdin)["version"]
match = re.fullmatch(r"(\d+)\.(\d+)(?:\.\d+)?b?", v)
sys.exit(0 if match and tuple(map(int, match.groups())) >= (0, 97) else 1)' <<< "${version_json}"; then
    rm -rf "${tmp}"
    fail "Нужен выпуск с порталом React v0.97b или новее. Проверь доступность релиза на GitHub."
  fi
  archive_url="$(printf '%s' "${version_json}" | python3 -c 'import json,sys; print((json.load(sys.stdin).get("archive_url") or "").strip())')"
  sha="$(printf '%s' "${version_json}" | python3 -c 'import json,sys; print((json.load(sys.stdin).get("sha256") or "").strip())')"
  [[ "${archive_url}" == https://* ]] || fail "release archive URL must use HTTPS"
  [[ "${sha}" =~ ^[A-Fa-f0-9]{64}$ ]] || fail "release asset has no valid SHA-256 digest"
  archive="${tmp}/the333.tar.gz"
  archive_limit="$(python3 - "${tmp}" <<'PY'
import shutil
import sys
usage = shutil.disk_usage(sys.argv[1])
reserve = min(128 * 1024**2, max(8 * 1024**2, usage.total // 20))
print(max(0, min(268435456, usage.free - reserve)))
PY
  )"
  (( archive_limit > 0 )) || fail "not enough free disk space for release download"
  log "Downloading release archive for SHA-256 verification..."
  if ! curl \
    --fail \
    --silent --connect-timeout 15 --max-time 300 \
    --location \
    --proto '=https' \
    --proto-redir '=https' \
    --max-filesize "${archive_limit}" \
    "${archive_url}" \
    --output "${archive}"; then
    rm -rf "${tmp}"
    fail "release archive download failed"
  fi
  archive_size="$(wc -c < "${archive}")"
  if (( archive_size > 268435456 )); then
    rm -rf "${tmp}"
    fail "release archive exceeds the 256 MB compressed-size limit"
  fi
  if ! printf '%s  %s\n' "${sha}" "${archive}" | sha256sum -c - >/dev/null; then
    rm -rf "${tmp}"
    fail "release archive SHA-256 verification failed"
  fi
  mkdir -p "${tmp}/src"
  if ! extract_bootstrap_release "${archive}" "${tmp}/src"; then
    rm -rf "${tmp}"
    fail "release archive extraction failed"
  fi
  printf '%s\n' "${tmp}/src"
}

copy_project_files() {
  local src="$1"
  local preserve_config="${2:-false}"
  log "Step 4/7: Copying project files into ${PROJECT_DIR}."
  sudo_cmd mkdir -p "${PROJECT_DIR}"
  sudo_cmd chown "$(id -u):$(id -g)" "${PROJECT_DIR}"

  for item in app portal docs docker deploy extras requirements.in requirements.txt docker-compose.yml docker-compose.portal.yml docker-compose.tls.yml VERSION CHANGELOG.md README.md LICENSE SECURITY.md scripts update-manifest.json update-manifest.example.json .env.example .dockerignore .gitattributes .gitignore install.sh; do
    if [[ -e "${src}/${item}" ]]; then
      rm -rf "${PROJECT_DIR:?}/${item}"
      cp -a "${src}/${item}" "${PROJECT_DIR}/${item}"
    fi
  done

  rm -f "${PROJECT_DIR}/Dockerfile" "${PROJECT_DIR}/entrypoint.sh" "${PROJECT_DIR}/app/updater.py"

  if [[ "${preserve_config}" == "true" ]]; then
    mkdir -p "${PROJECT_DIR}/config"
    if [[ -d "${src}/config" ]]; then
      local cfg target
      for cfg in "${src}"/config/*; do
        [[ -e "${cfg}" ]] || continue
        target="${PROJECT_DIR}/config/$(basename "${cfg}")"
        cp -a "${cfg}" "${target}"
      done
    fi
    log "Файлы поставки config обновлены; неизвестные пользовательские файлы и data сохранены."
  else
    rm -rf "${PROJECT_DIR:?}/config"
    cp -a "${src}/config" "${PROJECT_DIR}/config"
  fi

  mkdir -p "${PROJECT_DIR}/data/gobgp-state" "${PROJECT_DIR}/data/secrets" "${PROJECT_DIR}/backups"
  if [[ ! -f "${PROJECT_DIR}/data/secrets/bgp_tcp_md5" ]]; then
    : > "${PROJECT_DIR}/data/secrets/bgp_tcp_md5"
  fi
  chmod 600 "${PROJECT_DIR}/data/secrets/bgp_tcp_md5"
  chmod +x \
    "${PROJECT_DIR}/docker/gobgp-entrypoint.sh" \
    "${PROJECT_DIR}/docker/backend-entrypoint.sh" \
    "${PROJECT_DIR}/scripts/host-updater.py" \
    "${PROJECT_DIR}/scripts/extract-release.py" \
    "${PROJECT_DIR}/scripts/migrate-env.py" \
    "${PROJECT_DIR}/scripts/the333bgp.sh" \
    "${PROJECT_DIR}/install.sh"
}

write_env() {
  local src="$1"
  log "Step 3/7: Настройка сети, BGP и портала."
  local bind_ip local_as router_id nexthop peer_ip peer_as community bgp_peer_mode bgp_ttl_security_enabled web_user web_password web_password_hash update_url host_updater_token generated_password product_version image_mode
  choose_network
  web_user="admin"
  log "Портал запросит только пароль; внутренняя учётная запись admin фиксирована."
  generated_password="false"
  while true; do
    web_password="$(ask_secret "Пароль портала (от 8 символов). Enter = сгенерировать")"
    if [[ -z "${web_password}" ]]; then
      web_password="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
      generated_password="true"
    fi
    validate_password "${web_password}" && break
    [[ "${NON_INTERACTIVE}" != "true" ]] || fail "portal password must be at least 8 characters"
    log "Слишком короткий пароль. Попробуй ещё раз."
  done
  web_password_hash="$(make_password_hash "${web_password}")"

  copy_project_files "${src}" "false"
  update_url="${PRODUCT_UPDATE_MANIFEST_URL:-https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20}"
  host_updater_token="${HOST_UPDATER_TOKEN:-$(make_token)}"
  product_version="$(tr -d '[:space:]' < "${PROJECT_DIR}/VERSION" 2>/dev/null || true)"
  product_version="${product_version:-0.99.1b}"
  image_mode="$(runtime_image_mode)"
  RESOLVED_GOBGP_IMAGE=""
  RESOLVED_BACKEND_IMAGE=""
  RESOLVED_PORTAL_IMAGE=""
  if [[ "${image_mode}" == "prebuilt" ]]; then
    resolve_prebuilt_image_refs "${PROJECT_DIR}/update-manifest.json" "${product_version}"
  fi
  log "Runtime image mode: ${image_mode}"

  if [[ -f "${PROJECT_DIR}/.env" ]]; then
    cp "${PROJECT_DIR}/.env" "${PROJECT_DIR}/.env.backup-$(date +%Y%m%d-%H%M%S)"
  fi

  cat > "${PROJECT_DIR}/.env" <<ENV
APP_NAME=The333-BGP
THE333_BIND_IP=${bind_ip}
PUID=$(id -u)
PGID=$(id -g)

LOCAL_AS=${local_as}
ROUTER_ID=${router_id}
BGP_NEXTHOP=${nexthop}
BGP_LISTEN_PORT=1179
GOBGP_CORE_IMAGE_VERSION=4.9.0-r5
THE333_IMAGE_MODE=${image_mode}
THE333_GOBGP_IMAGE=${RESOLVED_GOBGP_IMAGE}
THE333_BACKEND_IMAGE=${RESOLVED_BACKEND_IMAGE}
THE333_PORTAL_IMAGE=${RESOLVED_PORTAL_IMAGE}
PEER_ADDRESS=${peer_ip}
PEER_AS=${peer_as}
BGP_COMMUNITY=${community}
BGP_PEER_MODE=${bgp_peer_mode}
BGP_DOCKER_BRIDGE_HOPS=1
BGP_MULTIHOP_TTL=10
BGP_TTL_SECURITY_ENABLED=${bgp_ttl_security_enabled}
BGP_TTL_SECURITY_MIN=255
BGP_TCP_MD5_CONFIGURED=false
BGP_GRACEFUL_RESTART=true
BGP_GRACEFUL_RESTART_TIME=300
BGP_REJECT_INBOUND_ROUTES=true
GOBGP_RECOVERY_POLL_SECONDS=5

WEB_USER=${web_user}
WEB_PASSWORD=
WEB_PASSWORD_HASH=${web_password_hash}
AUTH_MAX_FAILURES=10
AUTH_WINDOW_SECONDS=300
AUTH_BLOCK_SECONDS=600
AUTH_ALLOW_BASIC=false
AUTH_TRUSTED_PROXY_CIDRS=172.16.0.0/12
SESSION_COOKIE_NAME=the333_session
SESSION_TTL_SECONDS=43200
SESSION_COOKIE_SECURE=false
SESSION_MAX_ACTIVE=8
PORTAL_TLS_ENABLED=false
PORTAL_TLS_CERT_PATH=/etc/the333-bgp/tls/portal.crt
PORTAL_TLS_KEY_PATH=/etc/the333-bgp/tls/portal.key
WEB_HOST=0.0.0.0
WEB_PORT=8088

AUTO_UPDATE=true
UPDATE_INTERVAL_SECONDS=21600
MAX_PREFIXES=30000
MIN_PREFIXES_TO_APPLY=1
MIN_EXPECTED_PREFIXES=0
MAX_DELTA_PERCENT=35
REMOTE_FETCH_MAX_BYTES=16777216
REMOTE_FETCH_MAX_REDIRECTS=5
REMOTE_FETCH_CACHE_GRACE_SECONDS=86400
AGGREGATE_PREFIXES=true

SERVICE_ROUTES_ENABLED=true
SERVICE_DNS_CACHE_GRACE_SECONDS=86400
SERVICE_GEOSITE_MAX_DOMAINS_PER_PROVIDER=100
SERVICE_GEOIP_MAX_PREFIXES_PER_PROVIDER=500

SYSTEM_BACKUP_RETENTION=20
SYSTEM_BACKUP_MAX_BYTES=134217728

PRODUCT_VERSION=${product_version}
PRODUCT_CHANNEL=${INSTALL_CHANNEL}
PRODUCT_UPDATE_MANIFEST_URL=${update_url}
PRODUCT_UPDATE_ENABLED=true
PRODUCT_UPDATE_MODE=host-updater
PRODUCT_UPDATE_TIMEOUT_SECONDS=1800
UPDATE_STORAGE_POLICY=adaptive
UPDATE_MIN_FREE_BYTES=0
HOST_UPDATER_SOCKET=/run/the333-bgp/updater.sock
HOST_UPDATER_RUN_DIR=/run/the333-bgp
HOST_UPDATER_RESULT_DIR=${PROJECT_DIR}/data/host-updater-results
HOST_UPDATER_TOKEN=${host_updater_token}
ENV

  chmod 600 "${PROJECT_DIR}/.env"

  if [[ "${generated_password}" == "true" ]]; then
    printf '\n[install] Сгенерированный пароль портала: %s\n' "${web_password}"
    log "Сохрани пароль сейчас: в .env записан только необратимый хеш, повторно показать пароль нельзя."
  fi
}

install_host_updater_service() {
  need_cmd python3 || fail "python3 is required for host updater"
  need_cmd systemctl || fail "systemd is required for automatic portal updates"

  local template="${PROJECT_DIR}/deploy/systemd/the333-bgp-updater.service.in"
  local rendered project_gid
  [[ -f "${template}" ]] || fail "host updater systemd template is missing"
  rendered="$(mktemp)"
  project_gid="$(awk -F= '$1 == "PGID" {print $2; exit}' "${PROJECT_DIR}/.env" 2>/dev/null | tr -d '[:space:]')"
  [[ "${project_gid}" =~ ^[0-9]+$ ]] || project_gid="$(id -g)"

  python3 - "${template}" "${PROJECT_DIR}" "${project_gid}" > "${rendered}" <<'PY'
from pathlib import Path
import sys

template = Path(sys.argv[1]).read_text(encoding="utf-8")
project_dir = sys.argv[2]
project_gid = sys.argv[3]
if "\n" in project_dir or "\r" in project_dir:
    raise SystemExit("invalid project directory")
print(
    template
    .replace("@PROJECT_DIR@", project_dir)
    .replace("@PROJECT_GID@", project_gid),
    end="",
)
PY

  sudo_cmd install -d -m 0750 /run/the333-bgp
  sudo_cmd install -m 0644 "${rendered}" /etc/systemd/system/the333-bgp-updater.service
  rm -f "${rendered}"
  sudo_cmd systemctl daemon-reload
  sudo_cmd systemctl enable --now the333-bgp-updater.service

  local attempts=20
  while (( attempts > 0 )); do
    [[ -S /run/the333-bgp/updater.sock ]] && return 0
    attempts=$((attempts - 1))
    sleep 1
  done

  sudo_cmd systemctl status --no-pager the333-bgp-updater.service || true
  fail "host updater socket did not become ready"
}

resume_backend_after_interrupted_fallback_backup() {
  local signal="$1"
  trap - INT TERM
  set +e
  if [[ "${backend_was_running:-false}" == "true" ]]; then
    log "Repair backup interrupted by ${signal}; starting backend before exit."
    docker_cli start the333-bgp-backend >/dev/null 2>&1 || true
  fi
  [[ -n "${archive:-}" ]] && rm -f "${archive}"
  [[ "${signal}" == "INT" ]] && exit 130
  exit 143
}

fallback_backup_existing_install() {
  local old_umask
  old_umask="$(umask)"
  umask 077
  mkdir -p "${PROJECT_DIR}/backups"
  local ts archive backend_was_running backup_rc restart_rc status
  ts="$(date +%Y%m%d-%H%M%S)"
  archive="$(mktemp --suffix=.tar.gz "${PROJECT_DIR}/backups/the333-bgp-before-installer-upgrade-${ts}-XXXXXXXX")"
  backend_was_running="false"
  backup_rc=0
  restart_rc=0

  if docker_cli container inspect the333-bgp-backend >/dev/null 2>&1 \
    && [[ "$(docker_cli inspect -f '{{.State.Running}}' the333-bgp-backend 2>/dev/null || true)" == "true" ]]; then
    log "Pausing backend briefly for a consistent repair backup; GoBGP remains online."
    docker_cli stop --time 30 the333-bgp-backend >/dev/null \
      || fail "backend could not be paused for a consistent repair backup"
    backend_was_running="true"
    trap 'resume_backend_after_interrupted_fallback_backup INT' INT
    trap 'resume_backend_after_interrupted_fallback_backup TERM' TERM
  fi

  log "Creating fallback backup: ${archive}"
  if tar \
    --exclude='./backups' \
    --exclude='./portal/node_modules' \
    --exclude='./portal/dist' \
    --exclude='./portal/dist-diagnostics' \
    --exclude='./.git' \
    --exclude='./.venv' \
    -czf "${archive}" \
    -C "${PROJECT_DIR}" \
    .; then
    backup_rc=0
  else
    backup_rc=$?
  fi

  if [[ "${backend_was_running}" == "true" ]]; then
    log "Starting backend after the repair snapshot."
    if ! docker_cli start the333-bgp-backend >/dev/null; then
      restart_rc=1
    else
      for _ in $(seq 1 60); do
        status="$(docker_cli inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' the333-bgp-backend 2>/dev/null || true)"
        [[ "${status}" == "healthy" || "${status}" == "running" ]] && break
        if [[ "${status}" == "unhealthy" || "${status}" == "exited" || "${status}" == "dead" ]]; then
          restart_rc=1
          break
        fi
        sleep 2
      done
      [[ "${status}" == "healthy" || "${status}" == "running" ]] || restart_rc=1
    fi
  fi
  trap - INT TERM

  if (( restart_rc != 0 )); then
    rm -f "${archive}"
    fail "backend did not recover after the repair snapshot; GoBGP was not restarted"
  fi
  if (( backup_rc != 0 )); then
    rm -f "${archive}"
    fail "fallback backup failed; backend was restored and repair was not started"
  fi
  [[ -s "${archive}" ]] || fail "fallback backup failed"
  tar -tzf "${archive}" >/dev/null || fail "fallback backup integrity check failed"
  log "Fallback backup ready: ${archive}"
  umask "${old_umask}"
}

ensure_env_defaults() {
  [[ -f "${PROJECT_DIR}/.env" ]] || fail ".env not found in existing installation"

  local product_version update_url backup_env
  product_version="$(tr -d '[:space:]' < "${PROJECT_DIR}/VERSION" 2>/dev/null || true)"
  product_version="${product_version:-0.99.1b}"
  update_url="${PRODUCT_UPDATE_MANIFEST_URL:-$(awk -F= '$1 == "PRODUCT_UPDATE_MANIFEST_URL" {print $2; exit}' "${PROJECT_DIR}/.env" | tr -d '[:space:]')}"
  update_url="${update_url:-https://api.github.com/repos/The333tech/The333-bgp/releases?per_page=20}"

  backup_env="${PROJECT_DIR}/.env.backup-before-v082b-env-migration-$(date +%Y%m%d-%H%M%S)"
  cp "${PROJECT_DIR}/.env" "${backup_env}"
  chmod 600 "${backup_env}"

  python3 "${PROJECT_DIR}/scripts/migrate-env.py" \
    --env "${PROJECT_DIR}/.env" \
    --project-dir "${PROJECT_DIR}" \
    --version "${product_version}" \
    --channel "${INSTALL_CHANNEL}" \
    --update-url "${update_url}"
  chmod 600 "${PROJECT_DIR}/.env"
  log ".env migrated for v${product_version}; previous copy: ${backup_env}"
}

wait_for_services() {
  local bind_ip="$1"
  local attempts=72

  log "Ожидание готовности backend, GoBGP и портала (до 6 минут)..."
  while (( attempts > 0 )); do
    if runtime_containers_healthy \
      && backend_health_ready "${bind_ip}" \
      && portal_http_ready "${bind_ip}"; then
      log "Все сервисы готовы."
      return 0
    fi
    attempts=$((attempts - 1))
    sleep 5
  done

  docker_compose ps || true
  fail "services did not become ready within 6 minutes; inspect container logs"
}

runtime_containers_healthy() {
  local container status
  for container in the333-gobgp-core the333-bgp-backend the333-portal; do
    status="$(docker_cli inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${container}" 2>/dev/null || true)"
    [[ "${status}" == "healthy" ]] || return 1
  done
}

portal_http_ready() {
  local bind_ip="$1"
  local tls_enabled
  tls_enabled="$(awk -F= '$1 == "PORTAL_TLS_ENABLED" {print tolower($2); exit}' "${PROJECT_DIR}/.env" 2>/dev/null | tr -d '[:space:]')"
  case "${tls_enabled}" in
    1|true|yes|on)
      curl -kfsS -o /dev/null "https://${bind_ip}:8090/" 2>/dev/null
      ;;
    *)
      curl -fsS -o /dev/null "http://${bind_ip}:8090/" 2>/dev/null
      ;;
  esac
}

backend_health_ready() {
  local bind_ip="$1"
  local tmp status rc
  tmp="$(mktemp)"
  status="$(curl -sS -o "${tmp}" -w '%{http_code}' "http://${bind_ip}:8088/health" 2>/dev/null || true)"
  if [[ "${status}" != "200" ]]; then
    rm -f "${tmp}"
    return 1
  fi
  python3 - "${tmp}" >/dev/null 2>&1 <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    raise SystemExit(1)

raise SystemExit(0 if data.get("ok") and data.get("gobgp_ready") else 1)
PY
  rc=$?
  rm -f "${tmp}"
  return "${rc}"
}

first_install() {
  local src="$1"
  delegate_older_release_installer "${src}" install
  INSTALL_SOURCE_DIR="${src}"
  local initial_disk_mode="fresh-docker-install"
  check_project_dir_safety
  check_basic_tools
  check_os
  check_memory
  if docker_stack_available; then
    initial_disk_mode="fresh-docker-ready"
    configure_docker_access
  fi
  check_disk_policy "${initial_disk_mode}"
  show_firewall_notice
  ensure_docker
  if [[ "$(runtime_image_mode)" == "prebuilt" ]]; then
    check_disk_policy fresh-docker-ready
  fi
  log "Step 2/7: Checking required ports 179, 8088 and 8090."
  check_ports

  if [[ "${DRY_RUN}" == "true" ]]; then
    log "Dry-run complete. No files were copied and no containers were changed."
    return 0
  fi

  write_env "${src}"
  log "Step 5/7: Installing isolated host updater service."
  install_host_updater_service

  cd "${PROJECT_DIR}"
  check_disk_policy "fresh-docker-ready" copied
  prepare_runtime_images
  if [[ "$(runtime_image_mode)" == "prebuilt" ]]; then
    check_disk_policy fresh-docker-ready installed
  fi
  start_runtime
  wait_for_services "$(awk -F= '$1 == "THE333_BIND_IP" {print $2; exit}' .env)"
  "${PROJECT_DIR}/scripts/the333bgp.sh" status
}

existing_install_flow() {
  log "Existing The333-BGP installation detected in ${PROJECT_DIR}"
  local control="${PROJECT_DIR}/scripts/the333bgp.sh"
  local action="${INSTALL_ACTION:-}"

  check_project_dir_safety
  check_basic_tools
  ensure_docker

  if [[ -x "${control}" ]]; then
    "${control}" status || true
  fi

  if [[ "${DRY_RUN}" == "true" ]]; then
    log "Dry-run: existing installation found. No changes were made."
    return 0
  fi

  if [[ -z "${action}" && "${NON_INTERACTIVE}" == "true" ]]; then
    "${control}" status
    return 0
  fi

  if [[ -z "${action}" ]]; then
    require_tty
    log "При обновлении возможен перерыв BGP, в том числе после смены Docker Compose."
    read -r -p "Что сделать? [u]pdate / [b]ackup / [r]epair / [s]tatus / [q]uit: " action </dev/tty
  fi

  case "${action}" in
    u|U|update|UPDATE)
      local src update_controller
      src="$(download_repo_if_needed)"
      update_controller="${src}/scripts/the333bgp.sh"
      [[ -f "${update_controller}" ]] || fail "verified release has no update controller. Use repair instead."
      local update_args=(update --manifest "${RELEASE_INDEX_URL}" --channel "${INSTALL_CHANNEL}" --non-interactive)
      if [[ -n "${INSTALL_VERSION}" ]]; then
        update_args+=(--version "${INSTALL_VERSION}")
      fi
      THE333_PROJECT_DIR="${PROJECT_DIR}" bash "${update_controller}" "${update_args[@]}"
      ;;
    b|B|backup|BACKUP)
      "${control}" backup
      ;;
    r|R|repair|REPAIR)
      local src
      check_memory
      src="$(download_repo_if_needed)"
      delegate_older_release_installer "${src}" repair
      INSTALL_SOURCE_DIR="${src}"
      check_disk_policy "repair" images
      if [[ -x "${control}" ]]; then
        "${control}" backup || fallback_backup_existing_install
      else
        fallback_backup_existing_install
      fi
      copy_project_files "${src}" "true"
      ensure_env_defaults
      install_host_updater_service
      cd "${PROJECT_DIR}"
      check_disk_policy "repair" copied
      prepare_runtime_images
      if [[ "$(runtime_image_mode)" == "prebuilt" ]]; then
        check_disk_policy repair installed
      fi
      start_runtime
      wait_for_services "$(awk -F= '$1 == "THE333_BIND_IP" {print $2; exit}' .env)"
      "${PROJECT_DIR}/scripts/the333bgp.sh" status
      ;;
    s|S|status|STATUS)
      "${control}" status
      ;;
    q|Q|quit|QUIT)
      log "Cancelled"
      ;;
    *)
      fail "unknown action: ${action}. Use update, repair, backup, status or quit"
      ;;
  esac
}

delegate_older_release_installer() {
  local src="$1" action="$2"
  if [[ "${src}" != "${SCRIPT_DIR}" && ! -f "${src}/scripts/update-storage.py" ]]; then
    [[ -f "${src}/install.sh" && ! -L "${src}/install.sh" ]] || fail "verified release has no installer"
    local -a arguments=()
    [[ "${NON_INTERACTIVE}" != "true" ]] || arguments+=(--non-interactive)
    [[ "${DRY_RUN}" != "true" ]] || arguments+=(--dry-run)
    [[ "${action}" == "install" ]] || arguments+=(--action "${action}")
    log "Using the verified release installer for compatibility with this published version."
    exec env THE333_PROJECT_DIR="${PROJECT_DIR}" THE333_CHANNEL="${INSTALL_CHANNEL}" THE333_VERSION="${INSTALL_VERSION}" \
      PRODUCT_UPDATE_MANIFEST_URL="${RELEASE_INDEX_URL}" bash "${src}/install.sh" "${arguments[@]}"
  fi
}

main() {
  parse_args "$@"
  validate_release_selection
  check_basic_tools

  if [[ -f "${PROJECT_DIR}/docker-compose.yml" && -f "${PROJECT_DIR}/.env" ]]; then
    existing_install_flow
    return 0
  fi

  local src
  src="$(download_repo_if_needed)"
  first_install "${src}"
}

main "$@"
