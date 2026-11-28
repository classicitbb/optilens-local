"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { transition, actionsFor } = require("../lib/attendance/transitions");

test("workday and break transitions preserve a single active state", () => {
  let state = "OFF";
  for (const [action, expected] of [["CLOCK_IN", "WORKING"], ["BREAK_START", "ON_BREAK"], ["BREAK_END", "WORKING"], ["CLOCK_OUT", "OFF"]]) {
    const result = transition(state, action);
    assert.equal(result.previousState, state);
    assert.equal(result.nextState, expected);
    state = result.nextState;
  }
});

test("clock out while on break closes the workday", () => {
  assert.equal(transition("ON_BREAK", "CLOCK_OUT").nextState, "OFF");
});

test("duplicate and out-of-order punches are rejected", () => {
  for (const [state, action] of [["OFF", "CLOCK_OUT"], ["OFF", "BREAK_START"], ["WORKING", "CLOCK_IN"], ["ON_BREAK", "BREAK_START"], ["WORKING", "BREAK_END"]]) {
    assert.throws(() => transition(state, action), { code: "INVALID_ATTENDANCE_TRANSITION" });
  }
  assert.throws(() => transition("UNKNOWN", "CLOCK_IN"), TypeError);
  assert.throws(() => transition("OFF", "__proto__"), { code: "INVALID_ATTENDANCE_TRANSITION" });
  assert.deepEqual(actionsFor("ON_BREAK"), ["BREAK_END", "CLOCK_OUT"]);
});
