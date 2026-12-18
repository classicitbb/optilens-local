// Persist the operator's meaning, not a transport code. Numeric values in
// older Capture drafts are the old control's values, not confirmed output.
const LEGACY_CHOICES = new Map([["1", "metal"], ["2", "plastic"], ["3", "legacy-rimless"]]);
const CHOICES = new Set(["plastic", "metal", "grooved", "drill-rimless", "legacy-rimless"]);

function normalizeMounting(value) {
  const choice = String(value ?? "").trim();
  return LEGACY_CHOICES.get(choice) || (CHOICES.has(choice) ? choice : null);
}

const PRODUCTION_CODES = { plastic: "1", metal: "2", grooved: "3" };

function drillRimlessCode(config) {
  const code = String(config?.rxCapture?.verifiedDrillRimlessMountingCode ?? "").trim();
  return /^[1-9][0-9]{0,2}$/.test(code) && Number(code) >= 4 && Number(code) <= 127
    ? code : null;
}

function frameMountingCode(choice, mode, config) {
  // An uncut job has no drilling/grooving operation. Preserve its existing
  // baseline numeric mounting whenever an edged-only choice is present.
  if (mode === "uncut") return "2";
  if (choice === "legacy-rimless") {
    throw inputError("Choose Grooved or Drill rimless for this older draft before submitting.");
  }
  if (choice === "drill-rimless") {
    const code = drillRimlessCode(config);
    if (!code) throw inputError("Drill rimless can be saved as a draft, but submission needs a verified Innovations drill-rimless code.");
    return code;
  }
  if (!Object.hasOwn(PRODUCTION_CODES, choice)) throw inputError("Select a supported frame mounting.");
  return PRODUCTION_CODES[choice];
}

function inputError(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

module.exports = { drillRimlessCode, frameMountingCode, normalizeMounting };
