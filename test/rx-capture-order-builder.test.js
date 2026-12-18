const assert = require("node:assert/strict");
const test = require("node:test");
const { buildRxCaptureOrder } = require("../lib/rx-capture/order-builder");

const lens = {
  alias: "1234567890123", mfType: "Single Vision",
  colorCode: "CLR", colorDescription: "Clear",
  materialCode: "MR", materialDescription: "MR Material",
  styleCode: "SV", styleDescription: "Single Vision"
};

function generator() {
  return {
    loadConfig: () => ({ defaults: { labNum: "1177", custSeqNum: "1", remoteOperator: "EMP" }, output: { extension: ".rx" } }),
    getCatalog: () => [lens],
    getCoatings: () => [{ sku: "COAT", source: "MISC", description: "Coating", kind: "coating" }],
    getAddons: () => [{ sku: "EDGE", source: "MISC", description: "EDGE TO FIT" }],
    LENS_BEHAVIOUR: { "Single Vision": { lensSvMf: "s", rxType: "S", requiresAdd: false, requiresSegHeight: false } },
    filenameFor: (orderId, patient, extension) => `${orderId}_${patient.replace(/[^A-Z]/g, "_")}${extension}`,
    renderRxText: (order) => `id:${order.identifiers.orderId}\npatient:${order.patient.name}\nlens:${order.lens.alias}\n`,
    nextIdentifiers: () => ({ orderId: "80000001", gkOrder: "60000001", guid: "a".repeat(40) })
  };
}

function normalizedOrder() {
  return {
    patient: { name: "DOE, JANE" },
    prescription: {
      od: { sphere: "-1.00", cylinder: "-0.50", axis: 90 },
      os: { sphere: "-1.25", cylinder: "0", axis: null }
    },
    pd: { binocular: "64" },
    frame: { a: "54", b: "36", dbl: "18" },
    lensRequest: { lensType: "Single Vision" },
    uncertainFields: [], missingFields: []
  };
}

function resolution() {
  return { customerNumber: "5000150", shipName: "Classic Visions", lensAlias: lens.alias, frameMode: "uncut", coatingSku: "COAT" };
}

test("builds a deterministic reviewed RX order only from exact source selections", () => {
  const result = buildRxCaptureOrder(normalizedOrder(), resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.order.patient.name, "DOE, JANE");
  assert.equal(result.order.lens.alias, lens.alias);
  assert.equal(result.order.prescription.od.near, "32.0");
  assert.equal(result.order.prescription.os.axis, "0");
  assert.equal(result.order.frame.source, "NO TRACE - UNCUT");
  assert.equal(result.order.items[0].sku, "COAT");
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.match(result.order.content, /lens:1234567890123/);
});

test("keeps unresolved captured values blank while still requiring an exact lens", () => {
  const incomplete = normalizedOrder();
  incomplete.uncertainFields = ["prescription.od.sphere"];
  incomplete.prescription.od.sphere = null;
  incomplete.prescription.os.axis = null;
  incomplete.pd.binocular = null;
  incomplete.frame = {};
  const result = buildRxCaptureOrder(incomplete, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.issues.hasIssues, true);
  assert.equal(result.order.prescription.od.sphere, "");
  assert.equal(result.order.prescription.os.axis, "0");
  assert.equal(result.order.prescription.od.near, "");
  assert.equal(result.order.frame.a, "");
  assert.throws(() => buildRxCaptureOrder(normalizedOrder(), { ...resolution(), lensAlias: "9999999999999" }, { generator: generator() }), /exact source-validated lens alias/);
});

test("does not add the EDGE TO FIT misc item for an edged capture", () => {
  const captured = normalizedOrder();
  captured.frame.model = "FRAME 54";
  const result = buildRxCaptureOrder(captured, { ...resolution(), frameMode: "edged", frameMounting: "1", addonSkus: ["EDGE"] }, { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.order.frame.status, "ENCLOSED");
  assert.deepEqual(result.order.items.map((item) => item.description), ["Coating"]);
});

test("adds customer lenses to instructions for a customer-supplied lens", () => {
  const ownLens = { ...lens, customerSupplied: true, styleDescription: "Custom Lens" };
  const ownGenerator = { ...generator(), getCatalog: () => [ownLens] };
  const result = buildRxCaptureOrder(normalizedOrder(), { ...resolution(), instructions: "Rush" }, { generator: ownGenerator, reserveIdentifiers: false });
  assert.equal(result.order.instructions, "Rush; customer lenses");
});

test("accepts an imperfect captured patient identifier for operator correction", () => {
  const captured = normalizedOrder();
  captured.patient.name = "PATIENT 123";
  const result = buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.order.patient.name, "123, PATIENT");
});

test("an edged capture with no detected frame model sends the follow-up placeholder", () => {
  const captured = normalizedOrder();
  captured.frame.model = null;
  captured.frame.color = null;
  const result = buildRxCaptureOrder(captured, { ...resolution(), frameMode: "edged", frameMounting: "2" }, { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.order.frame.model, "FRAME TO FOLLOW");
  assert.equal(result.order.frame.color, "1");
  assert.equal(result.order.frame.mounting, "1");
});

test("an edged capture with blank measurements sends the default box and plastic mounting", () => {
  const captured = normalizedOrder();
  captured.frame = { a: null, b: "", dbl: undefined };
  const result = buildRxCaptureOrder(captured, { ...resolution(), frameMode: "edged" }, { generator: generator(), reserveIdentifiers: false });
  assert.equal(result.order.frame.a, "55.0");
  assert.equal(result.order.frame.b, "45.0");
  assert.equal(result.order.frame.dbl, "18.0");
  assert.equal(result.order.frame.mounting, "1");
});

test("distance PDs are sent over the binocular note, which only fills a blank eye", () => {
  const captured = normalizedOrder();
  captured.pd = { binocular: "64", od: "31", os: "33.5" };
  const both = buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(both.order.prescription.od.far, "31.0");
  assert.equal(both.order.prescription.os.far, "33.5");
  captured.pd = { binocular: "64", od: "31", os: null };
  const one = buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(one.order.prescription.os.far, "32.0");
});

for (const [mode, side, excluded, code] of [["right", "od", "os", "1"], ["left", "os", "od", "2"]]) {
  test(mode + " only serializes the selected eye", () => {
    const input = normalizedOrder();
    input.prescription.eyeMode = mode;
    input.prescription[side].sphere = "+.75";
    input.prescription[excluded].sphere = "+0.37";
    const gen = generator();
    gen.renderRxText = require("../lib/rx-generator").renderRxText;
    gen.loadConfig = () => ({ defaults: { rxEye: "3" }, output: { extension: ".rx", lineEnding: "LF" } });
    const result = buildRxCaptureOrder(input, { ...resolution(), labNum: "TEST", remoteOperator: "TEST", customerSequence: "1" }, { generator: gen, reserveIdentifiers: false });
    assert.equal(result.order.rxEye, code);
    assert.equal(result.order.prescription[excluded].sphere, "");
    assert.match(result.order.content, new RegExp("rx_eye:" + code));
    assert.ok(result.order.content.includes("rx_" + side + "_sphere:+0.75"));
    assert.ok(result.order.content.includes("rx_" + excluded + "_sphere:\n"));
    assert.ok(result.order.content.includes("lens_" + excluded + "_material_code:\n"));
  });
}

test("plano and abbreviated negative cylinder generate numeric RX powers", () => {
  const captured = normalizedOrder();
  captured.prescription.od = { sphere: "PLANO", cylinder: "−.75", axis: 90 };
  const result = buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.equal(Number(result.order.prescription.od.sphere), 0);
  assert.equal(result.order.prescription.od.cylinder, "-0.75");
});

test("serializes the corrected mounting for new choices and preserves legacy draft intent", () => {
  const gen = generator();
  gen.renderRxText = require("../lib/rx-generator").renderRxText;
  for (const [choice, code] of [["plastic", "1"], ["metal", "2"], ["grooved", "3"], ["1", "2"], ["2", "1"]]) {
    const result = buildRxCaptureOrder(normalizedOrder(), { ...resolution(), frameMode: "edged", frameMounting: choice }, { generator: gen, reserveIdentifiers: false });
    assert.match(result.order.content, new RegExp("frame_mounting:" + code + "(?:\\r?\\n|$)"));
  }
  assert.throws(() => buildRxCaptureOrder(normalizedOrder(), { ...resolution(), frameMode: "edged", frameMounting: "3" }, { generator: gen, reserveIdentifiers: false }), /Choose Grooved or Drill rimless/);
});

test("keeps drill rimless distinct and refuses to send it as groove or any unverified code", () => {
  const gen = generator();
  const captured = normalizedOrder();
  const options = { ...resolution(), frameMode: "edged", frameMounting: "drill-rimless" };
  assert.equal(require("../lib/rx-capture/normalized-order").normalizeOpticalOrder({frame:{mounting:"drill-rimless"}}).frame.mounting, "drill-rimless");
  for (const configured of [undefined, "3", "00", "999", "6\nframe_edge:UNCUT"]) {
    const configuredGen = { ...gen, loadConfig: () => ({ ...gen.loadConfig(), rxCapture: { verifiedDrillRimlessMountingCode: configured } }) };
    assert.throws(() => buildRxCaptureOrder(captured, options, { generator: configuredGen, reserveIdentifiers: false }), /verified Innovations drill-rimless code/);
  }
  // Synthetic approved code only; the installed Innovations code is a release gate.
  const verifiedGen = { ...gen, loadConfig: () => ({ ...gen.loadConfig(), rxCapture: { verifiedDrillRimlessMountingCode: "17" } }) };
  assert.equal(buildRxCaptureOrder(captured, options, { generator: verifiedGen, reserveIdentifiers: false }).order.frame.mounting, "17");
});

test("rejects contradictory lens source and alias without adding downstream routing tags", () => {
  const captured = normalizedOrder();
  const legacyFlatTop = { ...lens, styleDescription: "Flat Top 28", colorDescription: "Gray Custom" };
  const own = { ...generator(), getCatalog: () => [legacyFlatTop] };
  captured.lensRequest.source = "lab";
  assert.throws(() => buildRxCaptureOrder(captured, resolution(), { generator: own, reserveIdentifiers: false }), /this alias is customer-supplied/);
  const lab = buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false });
  assert.doesNotMatch(lab.order.instructions, /customer lenses/i);
  captured.lensRequest.source = "own";
  assert.throws(() => buildRxCaptureOrder(captured, resolution(), { generator: generator(), reserveIdentifiers: false }), /this alias is a lab lens/);
  assert.match(buildRxCaptureOrder(captured, resolution(), { generator: own, reserveIdentifiers: false }).order.instructions, /customer lenses/i);
});
