#!/usr/bin/env bash
set -e

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
BASHRC="${HOME}/.bashrc"
BOOT_DIR="${HOME}/.termux/boot"
BOOT_SCRIPT="${BOOT_DIR}/start-stratx.sh"

echo "[StratX Setup] Repo directory: ${REPO_DIR}"

# 1. Check cloudflared
if ! command -v cloudflared >/dev/null 2>&1; then
  echo "[StratX Setup] 'cloudflared' not found. Installing..."
  if command -v pkg >/dev/null 2>&1; then
    pkg update -y && pkg install cloudflared -y
  else
    echo "[StratX Setup] Please install cloudflared manually and re-run."
    exit 1
  fi
fi

# 2. If an old $PREFIX/bin/startx or $PREFIX/bin/stratx exists, back it up so the bashrc function takes over cleanly
if [ -n "${PREFIX:-}" ] && [ -f "${PREFIX}/bin/startx" ]; then
  mv "${PREFIX}/bin/startx" "${PREFIX}/bin/startx.bak"
  echo "[StratX Setup] Backed up old ${PREFIX}/bin/startx to startx.bak"
fi
if [ -n "${PREFIX:-}" ] && [ -f "${PREFIX}/bin/stratx" ]; then
  mv "${PREFIX}/bin/stratx" "${PREFIX}/bin/stratx.bak"
  echo "[StratX Setup] Backed up old ${PREFIX}/bin/stratx to stratx.bak"
fi

# 3. Remove any previous StratX startx block or plain 'alias startx=' / 'alias stratx=' in ~/.bashrc
touch "${BASHRC}"
if grep -q "# >>> StratX startx >>>" "${BASHRC}"; then
  sed -i '/# >>> StratX startx >>>/,/# <<< StratX startx <<</d' "${BASHRC}"
fi
sed -i '/^alias startx=/d' "${BASHRC}"
sed -i '/^alias stratx=/d' "${BASHRC}"

# 4. Add fresh startx() and stratx() functions to ~/.bashrc
cat << EOF >> "${BASHRC}"

# >>> StratX startx >>>
startx() {
  command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
  cd "${REPO_DIR}" || return 1
  local stopped=0
  trap 'stopped=1' INT TERM
  while [ "\$stopped" -eq 0 ]; do
    node start-tunnel.js
    local code=\$?
    if [ "\$stopped" -eq 1 ] || [ "\$code" -eq 0 ] || [ "\$code" -eq 130 ]; then
      break
    fi
    sleep 5
  done
  trap - INT TERM
}
stratx() {
  startx "\$@"
}
# <<< StratX startx <<<
EOF
echo "[StratX Setup] Updated 'startx' and 'stratx' in ${BASHRC}"

# 5. Create Termux:Boot auto-start script
mkdir -p "${BOOT_DIR}"
cat << EOF > "${BOOT_SCRIPT}"
#!/data/data/com.termux/files/usr/bin/bash
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
[ -f "${BASHRC}" ] && source "${BASHRC}"
cd "${REPO_DIR}" || exit 1
while true; do
  npm run tunnel >> "${HOME}/stratx.log" 2>&1
  sleep 5
done
EOF
chmod +x "${BOOT_SCRIPT}"
echo "[StratX Setup] Created Termux:Boot script at ${BOOT_SCRIPT}"

echo ""
echo "[StratX Setup] Done!"
echo "Next steps:"
echo "  1. Reload shell: source ~/.bashrc"
echo "  2. Start now:    stratx   (or startx)"
echo "  3. (Optional) Install Termux:Boot & set Termux Battery to Unrestricted in Android Settings for reboot auto-start."
