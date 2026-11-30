#!/usr/bin/env bash
# Runs .maestro/biometric_unlock.yml and answers the system biometric
# prompt with a simulated fingerprint touch.
#
# Maestro YAML cannot press the fingerprint sensor, so this script
# fires `adb emu finger touch 1` repeatedly while the flow runs. A
# touch with no prompt showing is a harmless no-op on the emulator,
# and the first touch after the BiometricPrompt appears satisfies it.
# Do NOT poll with `uiautomator dump` here: concurrent UiAutomation
# clients crash the automation service ("UiAutomationService already
# registered") and kick the app to the launcher, as observed.
#
# Prerequisites: emulator-5554 running with a fingerprint enrolled
# for finger id 1 (see biometric_unlock.yml), dev server and
# Firestore emulator running. Exits with Maestro's status.
#
# Usage (from the repository root):
#   .maestro/run-biometric-test.sh
#   UDID=<device-id> .maestro/run-biometric-test.sh
set -euo pipefail

cd "$(dirname "$0")/.."
UDID="${UDID:-emulator-5554}"

maestro test --udid "$UDID" .maestro/biometric_unlock.yml &
MAESTRO_PID=$!

# The flow reaches the prompt roughly a minute in; touch every 5s
# from then on so the timing of the prompt does not matter.
sleep 45
for _ in $(seq 1 55); do
  if ! kill -0 "$MAESTRO_PID" 2>/dev/null; then
    break
  fi
  adb -s "$UDID" emu finger touch 1 || true
  sleep 5
done

wait "$MAESTRO_PID"
