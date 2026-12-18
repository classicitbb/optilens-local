const crypto = require("node:crypto");
const rxGenerator = require("../rx-generator");
const { normalizeOpticalOrder, unresolvedFields } = require("./normalized-order");
const { activeSides } = require("../../public/rx-capture-validation");
const { FRAME_DEFAULTS } = require("../../public/rx-capture-validation");

const { frameMountingCode, normalizeMounting } = require("./frame-mounting");
const { isCustomerSuppliedLens } = require("./alias-resolver");

const FRAME_MODEL_PLACEHOLDER = "FRAME TO FOLLOW";

function buildRxCaptureOrder(normalizedOrder, resolution, options = {}) {
  const generator = options.generator || rxGenerator;
  const order = normalizeOpticalOrder(normalizedOrder);
  const issues = unresolvedFields(order);

  const selected = normalizeResolution(resolution);
  const config = generator.loadConfig();
  const catalog = generator.getCatalog();
  const lens = catalog.find((item) => String(item.alias) === selected.lensAlias);
  if (!lens) throw inputError("Select an exact source-validated lens alias before approval.");
  const behaviour = generator.LENS_BEHAVIOUR[lens.mfType];
  if (!behaviour) throw inputError(`RX generation for ${lens.mfType || "this lens"} is not configured from a known-good RX profile.`);

  const supplied = isCustomerSuppliedLens(lens);
  if (order.lensRequest.source === "lab" && supplied) {
    throw inputError("Lab lenses selected, but this alias is customer-supplied. Choose a lab lens before submitting.");
  }
  if (order.lensRequest.source === "own" && !supplied) {
    throw inputError("Customer-supplied lenses selected, but this alias is a lab lens. Choose a customer-supplied lens before submitting.");
  }
  const frame = buildFrame(order, selected, config);
  const prescription = buildPrescription(order, behaviour);
  const items = buildItems(selected, generator);
  const identifiers = options.reserveIdentifiers === false
    ? previewIdentifiers(order, selected)
    : generator.nextIdentifiers();
  const customer = {
    labNum: text(selected.labNum || config.defaults.labNum, "Lab number", 30, true),
    custNum: selected.customerNumber,
    custSeqNum: text(selected.customerSequence || config.defaults.custSeqNum, "Customer sequence", 30, true),
    shipName: selected.shipName,
    remoteOperator: text(selected.remoteOperator || config.defaults.remoteOperator, "Remote operator", 80, true)
  };
  const patientName = patientNameForRx(order.patient.name);
  const built = {
    identifiers,
    customer,
    patient: { name: patientName },
    lens: lensForRx(lens),
    behaviour,
    frame,
    prescription,
    rxEye: ({ right: "1", left: "2", pair: "3" })[order.prescription.eyeMode],
    items,
    instructions: instructionsForRx(selected, order, lens)
  };
  built.filename = generator.filenameFor(identifiers.orderId, patientName, config.output.extension);
  built.content = generator.renderRxText(built, config);

  return {
    order: built,
    resolution: selected,
    issues,
    sha256: crypto.createHash("sha256").update(built.content, "utf8").digest("hex")
  };
}

function normalizeResolution(value) {
  const source = value && typeof value === "object" ? value : {};
  const addonSkus = Array.isArray(source.addonSkus) ? source.addonSkus : [];
  const uniqueAddons = [...new Set(addonSkus.map((item) => text(item, "Add-on", 80, true)))];
  const frameMode = text(source.frameMode, "Frame mode", 20, true).toLowerCase();
  if (!['uncut', 'edged'].includes(frameMode)) throw inputError("Frame mode must be uncut or edged.");
  const rawMounting = text(source.frameMounting || "plastic", "Frame mounting", 20, true);
  const frameMounting = normalizeMounting(rawMounting);
  if (!frameMounting) throw inputError("Select a supported frame mounting.");
  return {
    customerNumber: text(source.customerNumber, "Customer number", 40, true),
    customerSequence: text(source.customerSequence, "Customer sequence", 30, false),
    shipName: text(source.shipName, "Ship name", 180, true),
    labNum: text(source.labNum, "Lab number", 30, false),
    remoteOperator: text(source.remoteOperator, "Remote operator", 80, false),
    lensAlias: String(source.lensAlias || "").replace(/\D/g, ""),
    coatingSku: source.coatingSku == null || source.coatingSku === "" ? null : text(source.coatingSku, "Coating", 80, true),
    addonSkus: uniqueAddons,
    frameMode,
    frameMounting,
    instructions: text(source.instructions, "Instructions", 500, false)
  };
}

function buildPrescription(order, behaviour) {
  const pd = monocularPd(order.pd);
  const eyes = {};
  for (const side of ["od", "os"]) {
    if (!activeSides(order).includes(side)) {
      eyes[side] = { sphere: "", cylinder: "", axis: "", add: "", near: "", far: "", segHeight: "" };
      continue;
    }
    const source = order.prescription[side];
    const sphere = optionalQuarter(source.sphere, `${side.toUpperCase()} sphere`, -20, 20);
    const cylinder = optionalQuarter(source.cylinder, `${side.toUpperCase()} cylinder`, -10, 10);
    const axis = cylinder === 0 ? 0 : optionalInteger(source.axis, `${side.toUpperCase()} axis`, 1, 180);
    const add = behaviour.requiresAdd
      ? optionalPositiveQuarter(source.add, `${side.toUpperCase()} ADD`, 0, 4)
      : 0;
    const segHeight = behaviour.requiresSegHeight
      ? optionalDecimal(order.frame[`segHeight${side === "od" ? "Od" : "Os"}`], 0.1, 50, `${side.toUpperCase()} segment height`)
      : 0;
    eyes[side] = {
      sphere: optionalSigned(sphere), cylinder: optionalSigned(cylinder), axis: optionalText(axis), add: optionalSigned(add),
      near: optionalOneDecimal(pd[side]), far: optionalOneDecimal(pd[side]), segHeight: optionalOneDecimal(segHeight)
    };
  }
  return eyes;
}

// The distance PDs are what is sent; a binocular PD only stands in, split
// evenly, for an eye whose distance PD is blank.
function monocularPd(pd) {
  const binocular = optionalDecimal(pd.binocular, 1, 100, "PD");
  const half = binocular === null ? null : binocular / 2;
  return {
    od: optionalDecimal(pd.od, 0.1, 100, "OD PD") ?? half,
    os: optionalDecimal(pd.os, 0.1, 100, "OS PD") ?? half
  };
}

function buildFrame(order, resolution, config) {
  const frame = order.frame || {};
  const edged = resolution.frameMode === "edged";
  // Edged jobs need a box size; blank measurements fall back to the defaults.
  const measure = (key, label) => (edged
    ? oneDecimal(decimal(blank(frame[key]) ? FRAME_DEFAULTS[key] : frame[key], label, 0.1, 100))
    : optionalOneDecimal(optionalDecimal(frame[key], 0.1, 100, label)));
  return {
    source: "NO TRACE - UNCUT",
    status: edged ? "ENCLOSED" : "UNCUT",
    tracing: "NO TRACE",
    // An undetected model stays null on the draft; the lab reads it from the frame.
    model: text(frame.model || (edged ? FRAME_MODEL_PLACEHOLDER : "UNCUT"), "Frame model", 80, true),
    color: text(frame.color || "1", "Frame color", 40, true),
    a: measure("a", "Frame A"),
    b: measure("b", "Frame B"),
    dbl: measure("dbl", "Frame DBL"),
    radAngle: "45.0",
    mounting: frameMountingCode(resolution.frameMounting, resolution.frameMode, config),
    dress: "DRESS",
    edge: edged ? "EDGED" : "UNCUT",
    edged
  };
}

function buildItems(resolution, generator) {
  const items = [];
  const coatings = generator.getCoatings();
  const addons = generator.getAddons();
  if (resolution.coatingSku) {
    const coating = coatings.find((item) => String(item.sku) === resolution.coatingSku);
    if (!coating) throw inputError("Select an exact source-validated coating.");
    items.push(toRxItem(coating));
  }
  for (const sku of resolution.addonSkus) {
    const addon = addons.find((item) => String(item.sku) === sku);
    if (!addon) throw inputError("Select exact source-validated add-ons.");
    // RX Capture communicates an edged frame through the frame fields. It must
    // not add Innovations' separate EDGE TO FIT miscellaneous item.
    if (isEdgeToFit(addon)) continue;
    items.push(toRxItem(addon));
  }
  return items;
}

function isEdgeToFit(item) {
  return String(item?.description || "").trim().toUpperCase() === "EDGE TO FIT";
}

function instructionsForRx(resolution, order, lens) {
  const instructions = text(resolution.instructions || order.instructions || "", "Instructions", 500, false) || "RX Capture";
  const customerLenses = isCustomerSuppliedLens(lens);
  if (!customerLenses || /\bcustomer\s+lenses\b/i.test(instructions)) return instructions;
  return `${instructions}; customer lenses`.slice(0, 500);
}

function lensForRx(lens) {
  return {
    alias: String(lens.alias),
    colorCode: text(lens.colorCode, "Lens color code", 80, true),
    colorDescription: text(lens.colorDescription, "Lens option", 160, true),
    materialCode: text(lens.materialCode, "Lens material code", 80, true),
    materialDescription: text(lens.materialDescription, "Lens material", 160, true),
    styleCode: text(lens.styleCode, "Lens style code", 80, true),
    styleDescription: text(lens.styleDescription, "Lens style", 160, true)
  };
}

function toRxItem(item) {
  return {
    sku: text(item.sku, "Item SKU", 80, true),
    source: text(item.source || "", "Item source", 80, false),
    description: text(item.description, "Item description", 160, true),
    quantity: String(Number(item.quantity || 1)),
    side: text(item.side || "NONE", "Item side", 30, true),
    partRx: text(item.partRx || "Y", "Item RX flag", 10, true),
    kind: text(item.kind || "", "Item kind", 30, false)
  };
}

function patientNameForRx(value) {
  const name = text(value, "Patient name", 120, true).toUpperCase();
  // Operators can correct imperfect extraction in Innovations. Require a real
  // value, but do not reject a usable captured identifier merely because it is
  // not a conventional first-and-last-name format.
  return name.replace(/,\s+/, ", ");
}

function previewIdentifiers(order, resolution) {
  const hash = crypto.createHash("sha256").update(JSON.stringify({ order, resolution })).digest("hex");
  return { orderId: `PREVIEW-${hash.slice(0, 8)}`, gkOrder: `PREVIEW-${hash.slice(8, 16)}`, guid: hash.slice(0, 40) };
}

function text(value, label, max, required) {
  const result = String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
  if (required && !result) throw inputError(`${label} is required.`);
  return result;
}

function decimal(value, label, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw inputError(`${label} must be between ${min} and ${max}.`);
  return number;
}

function blank(value) { return value === null || value === undefined || String(value).trim() === ""; }

function optionalDecimal(value, min, max, label = "PD") {
  if (blank(value)) return null;
  return decimal(value, label, min, max);
}

function optionalQuarter(value, label, min, max) {
  if (value === null || value === undefined || value === "") return null;
  return quarter(value, label, min, max);
}

function optionalPositiveQuarter(value, label, min, max) {
  if (value === null || value === undefined || value === "") return null;
  return positiveQuarter(value, label, min, max);
}

function optionalInteger(value, label, min, max) {
  if (value === null || value === undefined || value === "") return null;
  return integer(value, label, min, max);
}

function quarter(value, label, min, max) {
  const number = decimal(value, label, min, max);
  if (Math.abs(number * 4 - Math.round(number * 4)) > 0.00001) throw inputError(`${label} must be in 0.25 steps.`);
  return number;
}

function positiveQuarter(value, label, min, max) {
  const number = quarter(value, label, min, max);
  if (number <= 0) throw inputError(`${label} must be greater than 0.`);
  return number;
}

function integer(value, label, min, max) {
  const number = decimal(value, label, min, max);
  if (!Number.isInteger(number)) throw inputError(`${label} must be a whole number.`);
  return number;
}

function signed(value) { return `${value >= 0 ? "+" : ""}${Number(value).toFixed(2)}`; }
function oneDecimal(value) { return Number(value).toFixed(1); }
function optionalSigned(value) { return value === null ? "" : signed(value); }
function optionalOneDecimal(value) { return value === null ? "" : oneDecimal(value); }
function optionalText(value) { return value === null ? "" : String(value); }
function inputError(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode }); }

module.exports = { FRAME_MODEL_PLACEHOLDER, buildRxCaptureOrder, normalizeResolution };
