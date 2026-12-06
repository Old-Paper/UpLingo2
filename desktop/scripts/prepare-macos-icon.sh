#!/usr/bin/env bash
set -euo pipefail

# Prepares macOS app icon overlay config in desktop/src-tauri/target/macos-icon/ (gitignored)
# without mutating tracked icons/icon.icns or tauri.conf.json.
# - Branch A (Xcode actool available + 1024px Light/Dark PNGs): compiles Assets.car + CFBundleIconName=AppIcon.
# - Branch B (CommandLineTools-only without actool): picks static AppIcon(-Dark).icns matching host
#   appearance (override with INCHWISE_STATIC_ICON=auto|light|dark) and omits CFBundleIconName.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$DESKTOP_DIR/.." && pwd)"

ASSETS_DIR="$DESKTOP_DIR/src-tauri/icons/macos-assets"
LIGHT_PNG="$ASSETS_DIR/AppIcon-1024.png"
DARK_PNG="$ASSETS_DIR/AppIcon-Dark-1024.png"
LIGHT_ICNS="$ASSETS_DIR/AppIcon.icns"
DARK_ICNS="$ASSETS_DIR/AppIcon-Dark.icns"

OUT_DIR="$DESKTOP_DIR/src-tauri/target/macos-icon"
OVERLAY_CONF="$OUT_DIR/tauri.macos-icon.conf.json"
mkdir -p "$OUT_DIR"

write_json_overlay() {
  local mode="$1"
  python3 - "$mode" "$OUT_DIR" "$LIGHT_ICNS" "$OVERLAY_CONF" <<'PY'
import json
import os
import sys

mode, out_dir, light_icns, overlay_conf = sys.argv[1:5]

if mode == "actool":
    payload = {
        "bundle": {
            "macOS": {
                "files": {
                    "Resources/Assets.car": os.path.join(out_dir, "Assets.car"),
                    "Resources/AppIcon.icns": light_icns,
                },
                "infoPlist": os.path.join(out_dir, "Info.icon.plist"),
            }
        }
    }
else:
    static_icns = os.path.join(out_dir, "icon.icns")
    payload = {
        "bundle": {
            "icon": [
                "icons/32x32.png",
                "icons/128x128.png",
                "icons/128x128@2x.png",
                static_icns,
                "icons/icon.ico",
            ],
            "macOS": {
                "files": {
                    "Resources/AppIcon.icns": static_icns,
                }
            },
        }
    }

with open(overlay_conf, "w", encoding="utf-8") as f:
    json.dump(payload, f, indent=2)
    f.write("\n")
PY
}

if command -v xcrun >/dev/null 2>&1 \
  && xcrun --find actool >/dev/null 2>&1 \
  && [ -f "$LIGHT_PNG" ] \
  && [ -f "$DARK_PNG" ]; then
  XCASSETS="$OUT_DIR/AppIcon.xcassets"
  APPICONSET="$XCASSETS/AppIcon.appiconset"
  rm -rf "$XCASSETS" "$OUT_DIR/icon.icns" "$OUT_DIR/Assets.car" "$OUT_DIR/Info.icon.plist" "$OUT_DIR/icon-info.plist"
  mkdir -p "$APPICONSET"

  printf '{"info":{"author":"xcode","version":1}}\n' > "$XCASSETS/Contents.json"
  cp "$LIGHT_PNG" "$APPICONSET/icon_light_1024.png"
  cp "$DARK_PNG" "$APPICONSET/icon_dark_1024.png"
  cat > "$APPICONSET/Contents.json" <<'JSON'
{
  "images": [
    { "filename": "icon_light_1024.png", "idiom": "mac", "scale": "2x", "size": "512x512" },
    { "appearances": [{ "appearance": "luminosity", "value": "dark" }], "filename": "icon_dark_1024.png", "idiom": "mac", "scale": "2x", "size": "512x512" }
  ],
  "info": { "author": "xcode", "version": 1 }
}
JSON

  xcrun actool \
    --compile "$OUT_DIR" \
    --platform macosx \
    --minimum-deployment-target 13.0 \
    --app-icon AppIcon \
    --output-partial-info-plist "$OUT_DIR/icon-info.plist" \
    "$XCASSETS"

  if [ ! -s "$OUT_DIR/Assets.car" ]; then
    echo "error: actool did not produce a non-empty Assets.car in $OUT_DIR" >&2
    exit 1
  fi

  cat > "$OUT_DIR/Info.icon.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIconName</key>
  <string>AppIcon</string>
</dict>
</plist>
PLIST

  write_json_overlay "actool"
  echo "prepare-macos-icon: compiled Assets.car + Info.icon.plist -> $OVERLAY_CONF"
else
  rm -rf "$OUT_DIR/Assets.car" "$OUT_DIR/Info.icon.plist" "$OUT_DIR/icon-info.plist" "$OUT_DIR/AppIcon.xcassets"

  STATIC_ICON="$(printf '%s' "${INCHWISE_STATIC_ICON:-auto}" | tr '[:upper:]' '[:lower:]')"
  case "$STATIC_ICON" in
    auto)
      if [ "$(defaults read -g AppleInterfaceStyle 2>/dev/null || true)" = "Dark" ]; then
        STATIC_ICON="dark"
      else
        STATIC_ICON="light"
      fi
      ;;
    light|dark)
      ;;
    *)
      echo "error: invalid INCHWISE_STATIC_ICON='$STATIC_ICON' (expected auto|light|dark)" >&2
      exit 1
      ;;
  esac

  if [ "$STATIC_ICON" = "dark" ]; then
    SRC_ICNS="$DARK_ICNS"
  else
    SRC_ICNS="$LIGHT_ICNS"
  fi

  if [ ! -f "$SRC_ICNS" ]; then
    echo "error: missing macOS icon source: $SRC_ICNS" >&2
    exit 1
  fi

  cp "$SRC_ICNS" "$OUT_DIR/icon.icns"
  write_json_overlay "static"
  echo "prepare-macos-icon: selected static $STATIC_ICON icon ($SRC_ICNS) -> $OVERLAY_CONF"
fi
