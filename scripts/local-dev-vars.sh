# Shared local-only credential handling for the two configuration prompts.
# No browser, GitHub, platform, or secret-manager writes.

prepare_dev_vars() {
  set +x
  umask 077
  if [[ ! -t 0 || ! -t 1 ]]; then
    printf '请在交互式终端运行，凭据不接受管道输入。\n' >&2
    return 1
  fi
  if [[ -L .dev.vars || ( -e .dev.vars && ! -f .dev.vars ) ]]; then
    printf '.dev.vars 必须是普通文件，未修改配置。\n' >&2
    return 1
  fi
  if ! git check-ignore -q .dev.vars || git ls-files --error-unmatch .dev.vars >/dev/null 2>&1; then
    printf '.dev.vars 未被 Git 安全忽略，未修改配置。\n' >&2
    return 1
  fi
}

ask_local_secret() {
  local key="$1" prompt="$2" current='' input
  if [[ -f .dev.vars ]]; then
    current=$(grep -E "^${key}=" .dev.vars | tail -n1 || true)
    current="${current#*=}"
    if [[ "$current" == \"*\" || "$current" == \'*\' ]]; then current="${current:1:${#current}-2}"; fi
  fi
  printf '  %s' "$prompt"
  [[ -z "$current" ]] || printf '（Enter 保留已保存值）'
  printf '：'
  if ! IFS= read -rs input; then
    printf '\n输入已结束，配置取消。\n' >&2
    return 1
  fi
  printf '\n'
  [[ -n "$input" || -z "$current" ]] || input="$current"
  printf -v "$key" '%s' "$input"
}

# Atomically replace the two keys together, keeping unrelated lines.
# The ignored same-directory temporary file is private from creation.
save_local_pair() (
  local key1="$1" value1="$2" key2="$3" value2="$4" tmp
  prepare_dev_vars
  tmp=$(mktemp .dev.vars.XXXXXX)
  trap 'rm -f -- "$tmp"' EXIT
  if ! git check-ignore -q "$tmp"; then
    printf '临时配置文件未被 Git 忽略，未修改配置。\n' >&2
    return 1
  fi
  if [[ -f .dev.vars ]]; then
    awk -v k1="$key1" -v k2="$key2" '$0 !~ ("^" k1 "=") && $0 !~ ("^" k2 "=")' .dev.vars > "$tmp"
  fi
  printf '%s=%s\n%s=%s\n' "$key1" "$value1" "$key2" "$value2" >> "$tmp"
  chmod 600 "$tmp"
  mv -- "$tmp" .dev.vars
)
